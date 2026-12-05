import {
  AnswerImage,
  QueryRequest,
  QueryResponse,
  QuerySource,
  SourceCapture,
  SourceClassification,
  SourceCompartment,
  SourceFreshness
} from "@/lib/types/query";
import { redirectToLogin } from "@/lib/api/controlPlane";
import { withDisplayName } from "@/lib/chat/sources";

export type StageEventName = "received" | "embedded" | "retrieved" | "generating" | string;

export interface StageEvent {
  type: "stage";
  name: StageEventName;
  ts?: number;
  count?: number;
  model?: string;
  mode?: "default" | "dashboard";
}

export interface AnswerEvent {
  type: "answer";
  answer: string;
  model: string;
  sources?: QuerySource[];
  images?: AnswerImage[];
  output_format?: string;
  dashboard_id?: string | null;
  dashboard_error?: string | null;
}

export interface DoneEvent {
  type: "done";
  ts?: number;
}

// WP1a-3: kuloko-api injects this frame ahead of the flow's frames — the
// caller's clearance plus a source-filename -> classification map for the
// retrieved set. Merged into the answer's sources below so badges render.
export interface ClassificationEvent {
  type: "classification";
  clearance?: SourceClassification;
  sources?: Record<string, SourceClassification>;
  // WPA-3: source filename -> governance freshness, same frame.
  freshness?: Record<string, SourceFreshness>;
  // WP-C5: source filename -> compartment {key,label}, same frame — present
  // ONLY for sources the viewer covers (server-gated; empty for others).
  // WP-AC4a: renamed from `compartments`; each source maps to a LIST.
  labels?: Record<string, SourceCompartment[]>;
  // CHT-09: source filename -> passage used + page, same frame, same
  // already-gated retrieved set.
  excerpts?: Record<string, { excerpt: string; page: number | null; moment?: number }>;
  // WP-V3a: source filename -> photo capture time, same gated set.
  captures?: Record<string, SourceCapture>;
  // WP-AC2: source identity -> the name people know, same gated set.
  display_names?: Record<string, string>;
}

export interface SubmitQueryStreamHandlers {
  onStage?: (event: StageEvent) => void;
  onAnswer?: (event: AnswerEvent) => void;
  /** The retrieval frame, the moment it arrives: what was found, before the
   *  answer is written, so the results can be shown while it is. */
  onRetrieval?: (event: ClassificationEvent) => void;
  onError?: (error: Error) => void;
  signal?: AbortSignal;
}

/**
 * POST /api/query/stream and consume the resulting Server-Sent Events stream.
 *
 * Stage events fire incrementally as the Node-RED pipeline progresses; the
 * promise resolves with the final QueryResponse extracted from the `answer`
 * frame. If the upstream falls back to plain JSON (older flows.json), this
 * detects and resolves the same way `submitQuery` would, just without stage
 * callbacks.
 */
export async function submitQueryStream(
  request: QueryRequest,
  handlers: SubmitQueryStreamHandlers = {}
): Promise<QueryResponse> {
  const { onStage, onAnswer, onRetrieval, onError, signal } = handlers;

  let response: Response;
  try {
    // WP6: the authenticated gateway (kuloko-api) is the query endpoint; it
    // streams Node-RED's SSE frames through unaltered when Accept asks for it.
    response = await fetch("/api/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "X-Kuloko-CSRF": "1"
      },
      body: JSON.stringify(request),
      signal
    });
  } catch (err) {
    const error = err instanceof Error ? err : new Error("Network error");
    onError?.(error);
    throw error;
  }

  // WP-UX1 (UX1-ε): a 401 here is an expired/revoked session — route it
  // through the SAME global handler the cp() wrapper uses (this file is an
  // approved raw-fetch call-site, so it must mirror the wrapper's 401
  // discipline itself; one handler, never a per-surface variant).
  if (response.status === 401) {
    redirectToLogin();
    const error = new Error("Your session expired — please sign in again.");
    onError?.(error);
    throw error;
  }

  if (!response.ok) {
    const details = await safeReadText(response);
    const error = new Error(plainQueryError(response.status, details));
    onError?.(error);
    throw error;
  }

  const contentType = response.headers.get("content-type") || "";
  const isSse = /text\/event-stream/i.test(contentType);

  if (!isSse || !response.body) {
    // Fallback: server replied with JSON (no streaming). Treat as a single
    // answer event with no stage progress.
    const text = await response.text();
    const parsed = parseJsonAnswer(text);
    if (!parsed) {
      const error = new Error("Backend returned an unexpected query response payload.");
      onError?.(error);
      throw error;
    }
    if (parsed.dashboard_error) {
      const error = new Error(parsed.dashboard_error);
      onError?.(error);
      throw error;
    }
    onAnswer?.(parsed);
    return toQueryResponse(parsed);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answer: AnswerEvent | null = null;
  let classifications: Record<string, SourceClassification> | null = null;
  let freshnessMap: Record<string, SourceFreshness> | null = null;
  let labelMap: Record<string, SourceCompartment[]> | null = null;
  let excerptMap: ClassificationEvent["excerpts"] | null = null;
  let captureMap: ClassificationEvent["captures"] | null = null;
  let displayNameMap: ClassificationEvent["display_names"] | null = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separatorIdx = buffer.indexOf("\n\n");
      while (separatorIdx >= 0) {
        const frame = buffer.slice(0, separatorIdx);
        buffer = buffer.slice(separatorIdx + 2);
        const event = parseFrame(frame);
        if (event?.type === "stage") {
          onStage?.(event);
        } else if (event?.type === "classification") {
          classifications = event.sources ?? null;
          freshnessMap = event.freshness ?? null;
          labelMap = event.labels ?? null;
          excerptMap = event.excerpts ?? null;
          captureMap = event.captures ?? null;
          displayNameMap = event.display_names ?? null;
          onRetrieval?.(event);
        } else if (event?.type === "answer") {
          // The flow's answer frame carries bare {source} entries; stamp each
          // with the classification + freshness + covered compartment
          // kuloko-api resolved at retrieval time (WP1a-3 / WPA-3 / WP-C5).
          if (
            (classifications || freshnessMap || labelMap || excerptMap || captureMap) &&
            Array.isArray(event.sources)
          ) {
            event.sources = event.sources.map((s) => {
              if (!s || !s.source) return s;
              const out = { ...s };
              if (classifications?.[s.source]) out.classification = classifications[s.source];
              if (freshnessMap?.[s.source]) out.freshness = freshnessMap[s.source];
              if (labelMap?.[s.source]?.length) out.labels = labelMap[s.source];
              const used = excerptMap?.[s.source];
              if (used && !out.excerpt) {
                out.excerpt = used.excerpt;
                out.page = used.page;
              }
              // A video's moment: the excerpt's time, where the viewer opens.
              if (used && typeof used.moment === "number") out.moment = used.moment;
              if (captureMap?.[s.source]) out.capture = captureMap[s.source];
              return out;
            });
          }
          // WP-AC2: every source carries the name people know (its own
          // display_name, else the retrieval frame's map); `source` stays
          // the identity for links.
          if (Array.isArray(event.sources)) {
            event.sources = event.sources.map((s) => withDisplayName(s, displayNameMap));
          }
          answer = event;
          onAnswer?.(event);
        }
        separatorIdx = buffer.indexOf("\n\n");
      }
    }
  } catch (err) {
    const error = err instanceof Error ? err : new Error("Stream read error");
    onError?.(error);
    throw error;
  }

  // WP-UX5 (UX5-ε). These two strings used to tell an end user to run
  // `git pull && ./auto/deploy.sh` and to go and read "node-red and ollama pod
  // logs". Three separate problems, the same defect γ fixed on the dashboard in
  // 3100f75: the instruction is stale (K3s is disabled and slated for removal,
  // and `pod` is K3s vocabulary), it is useless to a records officer who has no
  // shell on the box, and it names internal infrastructure to someone with no
  // business seeing it. The replacement names NO infrastructure at all — not
  // `docker compose` either, which would be the same mistake against a newer
  // stack. The user learns the service is unavailable and who to contact; the
  // operational detail goes to console.warn, exactly as 3100f75 does.
  if (!answer) {
    console.warn(
      "[query] stream ended before an answer frame; generation may have timed out " +
        "or the ingestion/query pipeline may need attention"
    );
    const error = new Error(
      "The assistant didn't return an answer. Please try again — if it keeps happening, contact your Kuloko administrator."
    );
    onError?.(error);
    throw error;
  }
  if (answer.model === "proxy") {
    console.warn("[query] pipeline closed without returning an answer frame");
    const error = new Error(
      answer.dashboard_error ||
        answer.answer ||
        "The assistant didn't return an answer. Please try again — if it keeps happening, contact your Kuloko administrator."
    );
    onError?.(error);
    throw error;
  }
  if (answer.dashboard_error) {
    const error = new Error(answer.dashboard_error);
    onError?.(error);
    throw error;
  }
  return toQueryResponse(answer);
}

function safeReadText(response: Response): Promise<string> {
  return response.text().catch(() => "<no body>");
}

/**
 * CHT-03 — a failed query becomes one plain sentence, never the raw response
 * body (a 422 used to land in the chat as validation JSON). The 404 wording is
 * the same for every cause, as the server's is.
 */
export function plainQueryError(status: number, body: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(body) as { detail?: unknown };
    if (typeof parsed.detail === "string") detail = parsed.detail;
  } catch {
    // not JSON — the detail stays unknown
  }
  if (status === 422) {
    return detail === "query too long"
      ? "Your question is too long. Shorten it and try again."
      : "The question couldn't be sent because one of its settings (such as Passages to search, also called Top K) is out of range.";
  }
  if (status === 403) {
    return detail === "model not permitted"
      ? "You can't use the selected model. Choose another model and try again."
      : "Your account doesn't have permission to ask questions. Ask an administrator.";
  }
  if (status === 404) return "The selected prompt isn't available.";
  if (status >= 500) return "The appliance couldn't answer right now. Try again in a moment.";
  return `The question failed (error ${status}).`;
}

function parseFrame(
  frame: string
): StageEvent | AnswerEvent | DoneEvent | ClassificationEvent | null {
  const trimmed = frame.trim();
  if (!trimmed) return null;
  const dataLines = trimmed
    .split(/\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim());
  if (dataLines.length === 0) return null;
  const payload = dataLines.join("\n");
  try {
    const parsed = JSON.parse(payload) as { type?: string };
    if (parsed && typeof parsed === "object") {
      if (parsed.type === "stage") return parsed as StageEvent;
      if (parsed.type === "answer") return parsed as AnswerEvent;
      if (parsed.type === "done") return parsed as DoneEvent;
      if (parsed.type === "classification") return parsed as ClassificationEvent;
    }
  } catch {
    // Ignore unparseable frames; the stream may include comments / heartbeats.
  }
  return null;
}

function parseJsonAnswer(text: string): AnswerEvent | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    // Accept either {answer, model, sources?} or a raw dashboard payload object.
    if ("type" in parsed && parsed.type === "dashboard") {
      return {
        type: "answer",
        answer: JSON.stringify(parsed),
        model: "dashboard",
        output_format: "dashboard"
      };
    }
    if (typeof parsed.answer === "string" && typeof parsed.model === "string") {
      return {
        type: "answer",
        answer: parsed.answer,
        model: parsed.model,
        sources: Array.isArray(parsed.sources)
          ? (parsed.sources as QuerySource[]).map((s) => withDisplayName(s))
          : undefined,
        images: Array.isArray(parsed.images) ? (parsed.images as AnswerImage[]) : undefined,
        output_format: typeof parsed.output_format === "string" ? parsed.output_format : undefined,
        dashboard_id:
          typeof parsed.dashboard_id === "string"
            ? parsed.dashboard_id
            : parsed.dashboard_id === null
              ? null
              : undefined,
        dashboard_error:
          typeof parsed.dashboard_error === "string" ? parsed.dashboard_error : null
      };
    }
  } catch {
    return null;
  }
  return null;
}

function toQueryResponse(event: AnswerEvent): QueryResponse {
  return {
    answer: event.answer,
    model: event.model,
    sources: event.sources,
    images: event.images,
    output_format: event.output_format
  };
}

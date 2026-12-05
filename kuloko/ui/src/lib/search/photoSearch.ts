/**
 * WP-F1P — the Photos lens's search: the photos themselves, no AI answer.
 *
 * Same request, same gate, same filters and same audit row as a question
 * (`POST /api/query`); only what we keep differs. It asks for
 * `generate: false` (faces contract §4.5):
 *
 *   - An appliance that implements it answers with JSON: the retrieval, no
 *     answer, no model call.
 *   - Today's appliance ignores the field and streams. Its FIRST frame is
 *     the retrieval (`classification`: every retrieved source in rank order,
 *     already clearance- and compartment-gated, with capture times and the
 *     matched passage). We take that frame and stop listening, so the user
 *     never waits for an answer the Photos lens would not show.
 *
 * The passage a photo matched on IS its AI-written description (photos are
 * found by the text the vision model wrote at ingest), and is labelled so.
 *
 * WP-S2: the documents the same search found are kept too (`sources`), for
 * the Documents tab: one search feeds every tab.
 */

import { redirectToLogin } from "@/lib/api/controlPlane";
import { plainQueryError } from "@/lib/api/queryStreamClient";
import { dedupeSources, withDisplayName } from "@/lib/chat/sources";
import { isPhotoSource, sourcesFromFrame, type RetrievalFrame } from "@/lib/search/results";
import type {
  QueryRequest,
  QuerySource,
  SourceCapture,
  SourceClassification,
  SourceCompartment
} from "@/lib/types/query";

export interface PhotoHit {
  /** WP-AC2: the identity (links, keys); displayName is what is shown. */
  source: string;
  displayName?: string;
  classification?: SourceClassification;
  /** Present only when the viewer covers it (server-gated, D4). */
  labels?: SourceCompartment[]; // WP-AC4a: a list
  capture?: SourceCapture;
  /** The AI-written description this photo was found by. */
  description?: string;
}

export interface PhotoSearchResult {
  /** Best match first. */
  photos: PhotoHit[];
  /** Other (non-photo) documents the same search retrieved. */
  otherCount: number;
  /** WP-S2: every source the search retrieved, photos and documents, best first. */
  sources: QuerySource[];
}

// Moved to lib/search/results (WP-S2); still exported from here.
export { isPhotoSource };

export type { RetrievalFrame };

export function fromFrame(frame: RetrievalFrame): PhotoSearchResult {
  const sources = sourcesFromFrame(frame);
  const photos: PhotoHit[] = sources
    .filter((s) => isPhotoSource(s.source))
    .map((s) => ({
      source: s.source,
      ...(s.displayName ? { displayName: s.displayName } : {}),
      classification: s.classification,
      ...(s.labels?.length ? { labels: s.labels } : {}),
      ...(s.capture ? { capture: s.capture } : {}),
      ...(s.excerpt ? { description: s.excerpt } : {})
    }));
  return { photos, otherCount: sources.length - photos.length, sources };
}

function fromSources(sources: QuerySource[]): PhotoSearchResult {
  const seen = new Set<string>();
  const photos: PhotoHit[] = [];
  let other = 0;
  for (const s of sources) {
    if (!s?.source || seen.has(s.source)) continue;
    seen.add(s.source);
    if (!isPhotoSource(s.source)) {
      other += 1;
      continue;
    }
    photos.push({
      source: s.source,
      ...(s.displayName ? { displayName: s.displayName } : {}),
      ...(s.classification ? { classification: s.classification } : {}),
      ...(s.labels?.length ? { labels: s.labels } : {}),
      ...(s.capture ? { capture: s.capture } : {}),
      ...(s.excerpt ? { description: s.excerpt } : {})
    });
  }
  return { photos, otherCount: other, sources: dedupeSources(sources) };
}

function frameData(frame: string): unknown {
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!data) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

export async function searchPhotos(
  request: QueryRequest,
  signal?: AbortSignal
): Promise<PhotoSearchResult> {
  // Our own controller, so we can stop listening once we have the retrieval
  // without the caller's Stop button meaning anything different.
  const own = new AbortController();
  const forward = () => own.abort();
  signal?.addEventListener("abort", forward);
  try {
    const response = await fetch("/api/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "X-Kuloko-CSRF": "1"
      },
      body: JSON.stringify({ ...request, generate: false }),
      signal: own.signal
    });
    if (response.status === 401) {
      // The one global sign-in path (UX1-ε), as queryStreamClient does.
      redirectToLogin();
      throw new Error("Your session expired — please sign in again.");
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(plainQueryError(response.status, body));
    }

    const type = response.headers.get("content-type") ?? "";
    if (!/text\/event-stream/i.test(type) || !response.body) {
      // generate:false honoured: plain JSON retrieval.
      const json = (await response.json()) as { sources?: QuerySource[] };
      return fromSources(
        Array.isArray(json.sources) ? json.sources.map((s) => withDisplayName(s)) : []
      );
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut = buffer.indexOf("\n\n");
      while (cut >= 0) {
        const event = frameData(buffer.slice(0, cut)) as { type?: string } | null;
        buffer = buffer.slice(cut + 2);
        if (event?.type === "classification") {
          own.abort(); // we have the photos; don't wait for the answer
          return fromFrame(event as RetrievalFrame);
        }
        cut = buffer.indexOf("\n\n");
      }
    }
    throw new Error(
      "The search didn't return any results. Please try again — if it keeps happening, contact your Kuloko administrator."
    );
  } finally {
    signal?.removeEventListener("abort", forward);
  }
}

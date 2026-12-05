"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOptionalAuth, useSession } from "@/components/providers/AuthSessionProvider";
import { submitQueryStream, type StageEvent } from "@/lib/api/queryStreamClient";
import { getUserPreferenceClient, patchUserPreferenceClient } from "@/lib/api/userPreferenceClient";
import {
  AnswerImage,
  ChatHistoryTurn,
  ChatModel,
  QuerySource,
  VectorStore
} from "@/lib/types/query";
import { answerForDisplay, isNotFoundAnswer, uniqueSourceCount } from "@/lib/chat/sources";
import {
  HISTORY_ASSISTANT_CHARS,
  HISTORY_MAX_MESSAGES,
  HISTORY_TOTAL_CHARS,
  HISTORY_USER_CHARS
} from "@/lib/chat/historyLimits";
import { saveDashboardPayload } from "@/lib/dashboard/storage";
import {
  appendConversationMessage,
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  renameConversation,
  setConversationArchived
} from "@/lib/api/conversationClient";
import { chatImageUrl, uploadChatImage } from "@/lib/api/chatImages";
import { EvidenceImage } from "@/components/media/EvidenceImage";
import type { QueryFiltersInput } from "@/lib/query/advancedFilters";
import { describeAnswerSettings, describeRequestFilters } from "@/lib/chat/answerSettings";
import { ConversationDto } from "@/lib/types/conversation";
import { ChatHistorySheet } from "@/components/chat/ChatHistorySheet";
import { emitConversationEvent } from "@/lib/chat/conversationEvents";
import { DashboardChatCard } from "@/components/chat/DashboardChatCard";
import { OutputFormatSelector } from "@/components/chat/OutputFormatSelector";
import { SHOW_COMPOSER_OPTIONS } from "@/lib/chat/composerOptions";
import { TopKSelector } from "@/components/chat/TopKSelector";
import {
  AdvancedQueryPanel,
  advancedFiltersToRequest,
  countActiveAdvancedFilters,
  EMPTY_ADVANCED_FILTERS,
  type AdvancedFilterState
} from "@/components/chat/AdvancedQueryPanel";
import { PromptPickerModal } from "@/components/prompts/PromptPickerModal";
import { MessageTimestamp } from "@/components/chat/MessageTimestamp";
import { DateDivider } from "@/components/chat/DateDivider";
import { MessageContent } from "@/components/chat/MessageContent";
import {
  ThinkingIndicator,
  type ThinkingStage
} from "@/components/chat/ThinkingIndicator";
import { localDayKey } from "@/lib/chat/timestamps";
import {
  buildDashboardPrompt,
  OUTPUT_FORMAT_OPTIONS,
  parseDashboardPayload,
  type OutputFormat
} from "@/types/dashboard";
import {
  CONVERSATION_LIST_LIMIT,
  type ConversationListItem
} from "@/lib/chat/conversationGroups";
import { formatChatModelDisplayLabel } from "@/lib/chat/modelConfig";
import { useChatModelDisplay } from "@/lib/chat/useChatModelDisplay";
import { useCatalogModels, type CatalogModel } from "@/lib/chat/useCatalogModels";
import { formatCaptureLocal } from "@/lib/media/captureTime";
import { TimeChip } from "@/components/search/TimeChip";
import type { PhotoBlockData } from "@/components/search/PhotoResultBlock";
import { SearchResults } from "@/components/search/SearchResults";
import { FaceResults, type FaceTabState } from "@/components/search/FaceResults";
import {
  FACE_PHOTO_TYPES,
  type FaceMatch,
  isFacePhoto,
  searchFacesByPhoto,
  searchFacesByText
} from "@/lib/search/liveFaceSearch";
import { imageFileFromClipboard } from "@/lib/faces/clipboardImage";
import { desktopPhotoDrop } from "@/lib/faces/desktopPhotoDrop";
import { ApiError } from "@/lib/api/controlPlane";
import { FacePhotoThumb } from "@/components/search/FacePhotoThumb";
import { SourceDrawer } from "@/components/chat/SourceDrawer";
import { suggestLens, type Lens } from "@/lib/search/lens";
import { sourcesFromFrame, splitResult } from "@/lib/search/results";
import { parseTimePhrase, type CaptureWindow } from "@/lib/search/timePhrase";
import { clampTopK, DEFAULT_TOP_K } from "@/lib/query/topKConfig";
import { DEFAULT_OLLAMA_CHAT_MODEL_GENERAL } from "@/lib/chat/modelConfig";
import { LANDING_DRAFT_KEY } from "@/lib/chrome/landing";
import { autoGrow, COMPOSER_KEY_HINT, handleComposerKeyDown } from "@/lib/chat/composerKeys";
import { ArrowUp, ImagePlus, Search, Square, X } from "lucide-react";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  model?: string;
  sources?: QuerySource[];
  images?: AnswerImage[];
  outputFormat?: OutputFormat;
  originalUserPrompt?: string;
  // CHT-10: the search settings this answer ran with.
  topK?: number;
  filters?: QueryFiltersInput;
  // CHT-17: set on a regenerated dashboard (appended, never replacing).
  regenerationInstructions?: string;
  // WP-F1P: a photo search's result — the photos, no AI-written answer.
  photos?: PhotoBlockData;
  // WP-S2: a photo search's answer is written only when asked for, and
  // appended later (messages are append-only). `resultId` names the result;
  // the answer carries `answerFor` = that name and is shown in its tabs.
  resultId?: string;
  answerFor?: string;
  // WP-S4: the words of a description of a person; the result opens on Faces.
  faceQuery?: string;
  // WP-F1F: a face photo search's turn (both messages carry the file name).
  // The photo itself is never saved.
  facePhoto?: string;
  // A search made with a face photo AND words: the photo's file name, on the
  // question and on its result. The result's Faces section is that photo's
  // matches. The photo itself is never saved.
  withPhoto?: string;
  // The faces this result's face search found, as references only (each
  // picture is fetched again through /api/faces/images/… under the viewer's
  // own clearance; a refused one shows nothing). Restores the Faces section
  // when the conversation is reopened.
  faces?: FaceMatch[];
  // The photo on a question (facePhoto / withPhoto), kept on the appliance:
  // its id for /api/conversations/images/… (owner-only).
  photoRef?: string;
}

/** The name an answer written later uses for its result (WP-S2). */
function resultKey(message: ChatMessage): string {
  return message.resultId ?? message.id;
}

/** WP-S2: a result shown in tabs — one with its search's sources on record. */
function hasResultTabs(message: ChatMessage): boolean {
  return message.role === "assistant" && (!!message.photos || Array.isArray(message.sources));
}


// The start's examples: put in the box to edit, never sent by a click.
const START_EXAMPLES = [
  "What does the use-of-force policy say about notification?",
  "Photos of a silver van taken yesterday evening",
  "Summarise the most recent witness statements"
];

interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt: string;
  // CHT-14: false until the conversation's messages have been fetched.
  loaded: boolean;
  messageCount?: number;
}

// CHT-15: the local marker for an answer the user stopped. Never sent as
// history and never saved (it is not an answer).
const STOPPED_MODEL = "stopped";

function isNonAnswer(message: ChatMessage) {
  return message.model === "error" || message.model === STOPPED_MODEL;
}

function buildChatHistory(messages: ChatMessage[]): ChatHistoryTurn[] {
  const eligible = messages.filter(
    // A face photo turn is not conversation: nothing in it for the model.
    (m) => m.text && !isNonAnswer(m) && m.outputFormat !== "dashboard" && !m.facePhoto
  );
  const recent = eligible.slice(-HISTORY_MAX_MESSAGES).map((m) => ({
    role: m.role,
    content: m.text
      .slice(0, m.role === "assistant" ? HISTORY_ASSISTANT_CHARS : HISTORY_USER_CHARS)
      .trim()
  }));
  // Walk backwards so the most recent turns survive the total budget.
  const kept: ChatHistoryTurn[] = [];
  let total = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    if (!recent[i].content) continue;
    if (total + recent[i].content.length > HISTORY_TOTAL_CHARS) break;
    total += recent[i].content.length;
    kept.unshift(recent[i]);
  }
  return kept;
}

const DEFAULT_VECTOR_STORE: VectorStore = "general";
const DEFAULT_CHAT_MODEL: ChatModel = DEFAULT_OLLAMA_CHAT_MODEL_GENERAL;

function uid() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function summarizeTitle(text: string) {
  const normalized = text.trim().replace(/\s+/g, " ");
  if (!normalized) return "Untitled chat";
  return normalized.length > 42 ? `${normalized.slice(0, 42)}...` : normalized;
}

function compactMessageText(text: string) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function describeStageEvent(event: StageEvent, fallbackLabel: string): string {
  switch (event.name) {
    case "received":
      return `Received your question and routed to ${fallbackLabel}`;
    case "embedded":
      return "Embedded your question for retrieval";
    case "retrieved": {
      const count = typeof event.count === "number" ? event.count : null;
      if (count === null) return "Searched the knowledge base";
      if (count === 0) return "Searched the knowledge base (no matching sources found)";
      return `Retrieved ${count} matching source${count === 1 ? "" : "s"} from the knowledge base`;
    }
    case "generating": {
      const modelText = event.model ? `${event.model}` : fallbackLabel;
      return event.mode === "dashboard"
        ? `Generating dashboard JSON with ${modelText}`
        : `Composing answer with ${modelText}`;
    }
    default:
      return event.name;
  }
}

function toChatMessage(dto: {
  id: string;
  role: string;
  content: string;
  metadata?: string | null;
  createdAt?: string;
}): ChatMessage {
  const role: ChatMessage["role"] = dto.role === "assistant" ? "assistant" : "user";
  const base: ChatMessage = {
    id: dto.id,
    role,
    text: compactMessageText(dto.content),
    createdAt: dto.createdAt ?? new Date().toISOString()
  };
  // Re-hydrate assistant sidecar (sources, images, model, output format,
  // original prompt) from the JSON-encoded metadata column so the sources
  // pill / image renders persist across reloads.
  if (!dto.metadata) return base;
  if (role !== "assistant") {
    // WP-F1F: the one thing a question's record carries: "this was a photo".
    try {
      const parsed = JSON.parse(dto.metadata) as { facePhoto?: unknown; withPhoto?: unknown; photoRef?: unknown };
      if (typeof parsed.facePhoto === "string") base.facePhoto = parsed.facePhoto;
      if (typeof parsed.withPhoto === "string") base.withPhoto = parsed.withPhoto;
      if (typeof parsed.photoRef === "string") base.photoRef = parsed.photoRef;
    } catch {
      // Malformed metadata never blocks the message from rendering.
    }
    return base;
  }
  try {
    const parsed = JSON.parse(dto.metadata) as {
      sources?: QuerySource[];
      images?: AnswerImage[];
      model?: string;
      outputFormat?: OutputFormat;
      originalUserPrompt?: string;
      topK?: number;
      filters?: QueryFiltersInput;
      regenerationInstructions?: string;
      photos?: PhotoBlockData;
      resultId?: string;
      answerFor?: string;
      faceQuery?: string;
      facePhoto?: string;
      withPhoto?: string;
      faces?: FaceMatch[];
    };
    if (Array.isArray(parsed.faces)) base.faces = parsed.faces;
    if (Array.isArray(parsed.sources)) base.sources = parsed.sources;
    if (typeof parsed.resultId === "string") base.resultId = parsed.resultId;
    if (typeof parsed.answerFor === "string") base.answerFor = parsed.answerFor;
    if (typeof parsed.faceQuery === "string") base.faceQuery = parsed.faceQuery;
    if (typeof parsed.facePhoto === "string") base.facePhoto = parsed.facePhoto;
    if (typeof parsed.withPhoto === "string") base.withPhoto = parsed.withPhoto;
    if (parsed.photos && Array.isArray(parsed.photos.photos)) base.photos = parsed.photos;
    if (Array.isArray(parsed.images)) base.images = parsed.images;
    if (typeof parsed.model === "string") base.model = parsed.model;
    if (parsed.outputFormat) base.outputFormat = parsed.outputFormat;
    if (typeof parsed.originalUserPrompt === "string") {
      base.originalUserPrompt = parsed.originalUserPrompt;
    }
    if (typeof parsed.topK === "number") base.topK = parsed.topK;
    if (parsed.filters && typeof parsed.filters === "object") base.filters = parsed.filters;
    if (typeof parsed.regenerationInstructions === "string") {
      base.regenerationInstructions = parsed.regenerationInstructions;
    }
  } catch {
    // Malformed metadata never blocks the message from rendering.
  }
  return base;
}

// Build the persistable sidecar from a fully-formed assistant ChatMessage.
// Returns undefined when there's nothing worth persisting so the column
// stays NULL for messages that don't carry sources or images.
function assistantMetadataPayload(message: ChatMessage): Record<string, unknown> | undefined {
  if (message.role !== "assistant") return undefined;
  const payload: Record<string, unknown> = {};
  // CHT-04: an empty list is saved too — it is the record that the answer
  // used no documents, as opposed to an older message where we don't know.
  if (Array.isArray(message.sources)) payload.sources = message.sources;
  if (message.images?.length) payload.images = message.images;
  if (message.model) payload.model = message.model;
  if (message.outputFormat) payload.outputFormat = message.outputFormat;
  if (message.originalUserPrompt) payload.originalUserPrompt = message.originalUserPrompt;
  // CHT-10: what the search ran with, so a narrowed search is on record.
  if (typeof message.topK === "number") payload.topK = message.topK;
  if (message.filters) payload.filters = message.filters;
  if (message.regenerationInstructions) {
    payload.regenerationInstructions = message.regenerationInstructions;
  }
  if (message.photos) payload.photos = message.photos;
  if (message.resultId) payload.resultId = message.resultId;
  if (message.answerFor) payload.answerFor = message.answerFor;
  if (message.faceQuery) payload.faceQuery = message.faceQuery;
  if (message.facePhoto) payload.facePhoto = message.facePhoto;
  if (message.withPhoto) payload.withPhoto = message.withPhoto;
  if (message.faces) payload.faces = message.faces;
  return Object.keys(payload).length > 0 ? payload : undefined;
}

function toConversation(dto: ConversationDto): Conversation {
  return {
    id: dto.id,
    title: dto.title,
    updatedAt: dto.updatedAt,
    messages: dto.messages.map((message) => toChatMessage(message)),
    loaded: dto.messagesLoaded !== false,
    messageCount: dto.messageCount ?? dto.messages.length
  };
}

function sortByRecent(chats: Conversation[]) {
  return [...chats].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

function QueryModelSelector({
  value,
  onChange,
  disabled,
  options
}: {
  value: ChatModel;
  onChange: (value: ChatModel) => void;
  disabled?: boolean;
  options: CatalogModel[];
}) {
  // WP1a-4b: options come from the role-filtered catalog (/api/models).
  // No visible models -> no picker; the query omits chat_model and the
  // flow default applies. The gateway re-validates either way.
  if (options.length === 0) return null;
  return (
    <label className="modelSelector">
      {/* CHT-21: plain words, not the jargon "LLM". */}
      <span className="modelSelectorLabel">AI model</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as ChatModel)}
        disabled={disabled}
        aria-label="AI model"
      >
        {options.map((option) => (
          <option key={option.tag} value={option.tag}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function SourcesCountPill({
  sources,
  onOpen
}: {
  sources: QuerySource[];
  onOpen: () => void;
}) {
  const count = uniqueSourceCount(sources);
  if (count === 0) return null;
  return (
    <button
      type="button"
      className="sourcesCountPill"
      // UI-02: the drawer's outside-click close leaves this to re-target it.
      data-opens-sources=""
      onClick={onOpen}
      aria-label={`Show ${count} source${count === 1 ? "" : "s"} for this response`}
    >
      <span className="sourcesCountIcon" aria-hidden="true">
        ◳
      </span>
      <span className="sourcesCountText">
        {count} source{count === 1 ? "" : "s"}
      </span>
    </button>
  );
}

// Moved to components/chat/SourceDrawer (WP-S2); still exported from here.
export { SourceDrawer };

// Moved to lib/media/captureTime (WP-F1P); still exported from here.
export { formatCaptureLocal };

// CHT-10 + CHT-21: under each answer, when it was given and which model gave
// it, plus the search settings when they were not the defaults — so a
// narrowed search can't later pass for a definitive "nothing exists".
function AnswerMeta({
  message,
  modelLabel
}: {
  message: ChatMessage;
  modelLabel: (tag: string) => string;
}) {
  const real = !isNonAnswer(message);
  const showModel =
    real && !!message.model && message.model !== "proxy" && message.model !== "dashboard";
  const settings = real ? describeAnswerSettings(message) : null;
  const filterDetail = real ? describeRequestFilters(message.filters) : "";
  return (
    <div className="gapChatAnswerMeta" data-testid="answer-meta">
      <MessageTimestamp createdAt={message.createdAt} />
      {showModel ? (
        <span className="gapChatAnswerModel">{modelLabel(message.model as string)}</span>
      ) : null}
      {settings ? (
        <span
          className="gapChatAnswerSettings"
          data-testid="answer-settings"
          title={filterDetail || undefined}
        >
          {settings}
        </span>
      ) : null}
    </div>
  );
}

function isDashboardPipelineFailure(message: ChatMessage): boolean {
  return (
    message.model === "proxy" ||
    message.model === "error" ||
    /query pipeline closed without returning an answer/i.test(message.text) ||
    /stream ended before an answer frame/i.test(message.text) ||
    /^Request failed:/i.test(message.text)
  );
}

function DashboardAssistantMessage({
  message,
  onRegenerate,
  regenerating,
  conversationId
}: {
  message: ChatMessage;
  onRegenerate: (messageId: string, originalPrompt: string, instructions: string) => Promise<void>;
  regenerating?: boolean;
  conversationId?: string | null;
}) {
  const parsed = useMemo(() => parseDashboardPayload(message.text), [message.text]);

  // WFL-02 / WFL-03 / WFL-12: the full page needs what this message carries —
  // its delivered sources (for the marking and the source list), question,
  // time, model and conversation. Taken from the message, never from the
  // model's JSON. `sources` stays undefined on older messages that never
  // recorded them, which the page reports as "not recorded".
  useEffect(() => {
    if (parsed.success) {
      saveDashboardPayload(parsed.data, {
        question: message.originalUserPrompt,
        generatedAt: message.createdAt,
        model: message.model,
        conversationId: conversationId ?? undefined,
        sources: message.sources
      });
    }
  }, [parsed, message.originalUserPrompt, message.createdAt, message.model, message.sources, conversationId]);

  // WP-UX2.1a (γ), the other half: the operational detail did not vanish, it
  // moved off the user's screen. This is the only place a browser-side
  // component can put it. Deliberately terse and infrastructure-free in what
  // it names — it is a diagnostic breadcrumb pointing an operator at the
  // container logs and the audit trail, not a runbook.
  useEffect(() => {
    if (parsed.success || message.outputFormat !== "dashboard") return;
    console.warn(
      "[kuloko] dashboard rendering failed",
      { messageId: message.id, model: message.model, reason: parsed.error }
    );
  }, [parsed, message.id, message.model, message.outputFormat]);

  if (!parsed.success) {
    if (message.outputFormat !== "dashboard") {
      return <MessageContent text={message.text} images={message.images} />;
    }

    if (isDashboardPipelineFailure(message)) {
      // WP-UX2.1a (γ). This told an end user to run
      // `git pull && ./auto/deploy.sh` and two `kubectl -n rag logs ...`
      // invocations. Stale (K3s is disabled here and slated for removal) and a
      // gratuitous disclosure of internal infrastructure to an audience —
      // confirmed in Assumptions §8.4 to be ANY account that can run a query
      // and picks Output → Dashboard, with no permission gate and no admin
      // branch — that has no box to run them on. The replacement names no
      // infrastructure at all: not the orchestrator, not the model runner, not
      // `docker compose` either. The user is told the feature is unavailable,
      // what they can still do, and who to ask. Operational detail belongs in
      // the logs and the audit trail, which is where an operator already looks.
      return (
        <div className="dashboardMalformedResponse">
          <p className="dashboardWarning">
            Dashboard output is unavailable at the moment. Your question was not lost —
            switch Output back to Text to see the answer. If dashboards keep failing,
            contact your Kuloko administrator.
          </p>
        </div>
      );
    }

    const trimmed = message.text.trim();
    const looksLikeJson = trimmed.startsWith("{") || trimmed.startsWith("[");
    if (!looksLikeJson) {
      return (
        <div className="dashboardMalformedResponse">
          <p className="dashboardWarning">
            Dashboard output is unavailable at the moment, so the answer is shown as text
            below. If dashboards keep failing, contact your Kuloko administrator.
          </p>
          <MessageContent text={message.text} images={message.images} />
        </div>
      );
    }

    return (
      <div className="dashboardMalformedResponse">
        <p className="dashboardWarning">Dashboard response could not be rendered: {parsed.error}</p>
        <MessageContent text={message.text} images={message.images} />
      </div>
    );
  }

  return (
    <DashboardChatCard
      payload={parsed.data}
      conversationId={conversationId}
      regenerating={regenerating}
      regenerateDisabled={!message.originalUserPrompt}
      onRegenerate={(instructions) =>
        message.originalUserPrompt
          ? onRegenerate(message.id, message.originalUserPrompt, instructions)
          : Promise.resolve()
      }
    />
  );
}

/**
 * `start`: WP-S1 — mounted on "/", the search's start. Nothing is selected on
 * arrival (the history is in the sidebar); /chat keeps opening the most
 * recent conversation for old links.
 */
export function KulokoChatShell({ start = false }: { start?: boolean } = {}) {
  const { data: session } = useSession();
  // CHT-02: every conversation route needs query.history.view, but asking
  // needs only query.run. Without the history slug the chat runs in memory —
  // nothing listed, created or appended server-side — instead of failing
  // every question with "forbidden". "pending" until /me has loaded, so the
  // list is not fetched (and refused) first. No provider (unit tests) = saved.
  const auth = useOptionalAuth();
  const historyMode: "pending" | "saved" | "memory" = !auth
    ? "saved"
    : auth.status === "loading"
      ? "pending"
      : auth.hasPerm("query.history.view")
        ? "saved"
        : "memory";
  const keepsHistory = historyMode === "saved";
  const searchParams = useSearchParams();
  const preferredConversationId = searchParams.get("conversationId");
  // The dock's New chat, in memory mode, cannot create a server conversation;
  // it navigates with a fresh `new` value and the shell drops the active chat.
  const newChatNonce = searchParams.get("new");
  // UI-05: the sidebar's "Chat history" link (/chat?history=1) opens the
  // History sheet. The parameter is then dropped from the URL, so the next
  // click on the link is a change the sheet sees again.
  const historyRequest = searchParams.get("history");
  const router = useRouter();
  useEffect(() => {
    if (!historyRequest) return;
    const params = new URLSearchParams(searchParams.toString());
    params.delete("history");
    const rest = params.toString();
    router.replace(rest ? `/chat?${rest}` : "/chat");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyRequest]);
  const [query, setQuery] = useState("");
  const [selectedChatModel, setSelectedChatModel] = useState<ChatModel>(DEFAULT_CHAT_MODEL);
  const { models: catalogModels, loaded: catalogLoaded, defaultTag: catalogDefaultTag } =
    useCatalogModels();
  // Adopt the catalog's role-filtered view once it loads: if the current
  // selection isn't visible to this user (or the catalog is empty), fall to
  // the catalog default / none. Prevents a picker choice the gateway would
  // 403 (e.g. a group-restricted model, or the old hardcoded list).
  useEffect(() => {
    if (!catalogLoaded) return;
    if (!catalogModels.some((m) => m.tag === selectedChatModel)) {
      setSelectedChatModel(catalogDefaultTag);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogLoaded, catalogModels, catalogDefaultTag]);
  const [selectedOutputFormat, setSelectedOutputFormat] = useState<OutputFormat>("default");
  const [topK, setTopK] = useState<number>(DEFAULT_TOP_K);
  // CHT-11: the user's SAVED default, so changing the box for one question
  // no longer rewrites it; saving is an explicit action.
  const [savedTopK, setSavedTopK] = useState<number>(DEFAULT_TOP_K);
  // CHT-13: the server returned a full page, so older chats exist beyond it.
  const [listCapped, setListCapped] = useState(false);
  // CHT-15: the in-flight query, so Stop can cancel it.
  const abortRef = useRef<AbortController | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedFilters, setAdvancedFilters] =
    useState<AdvancedFilterState>(EMPTY_ADVANCED_FILTERS);
  // WP-S2: a photo search's answer being written now (its resultKey), and
  // every result already asked for — opening a tab must never ask twice.
  const [pendingAnswerKey, setPendingAnswerKey] = useState<string | null>(null);
  const answerRequestsRef = useRef<Set<string>>(new Set());
  // WP-S3: the earlier results the user opened again (the latest is open).
  const [expandedResults, setExpandedResults] = useState<Set<string>>(() => new Set());
  // WP-S4: each result's face-description search (by resultKey). In memory
  // only: a reopened search shows a button and never searches by itself.
  const [faceResults, setFaceResults] = useState<Record<string, FaceTabState>>({});
  const faceSearchesRef = useRef<Set<string>>(new Set());
  // The search running now, shown from its retrieval frame while its answer
  // is written: the photos and documents within seconds, not after the answer.
  const [liveResult, setLiveResult] = useState<{ key: string; text: string; withPhoto: boolean; sources: QuerySource[] } | null>(
    null
  );
  // WP-F1F: face photos searched on this screen, by message id (for the
  // thumbnail and "Try again"). Memory only — gone when the screen goes.
  const facePhotosRef = useRef<Map<string, File>>(new Map());
  const [dropping, setDropping] = useState(false);
  const facePickerRef = useRef<HTMLInputElement | null>(null);
  // A face photo added to the search box (button, paste or drop). Nothing is
  // searched until Send: alone it is a face match; with words, the words'
  // whole search too, on one page. Memory only.
  const [attachedPhoto, setAttachedPhoto] = useState<File | null>(null);
  // The time chip the user removed, by its label: a new phrase brings one back.
  const [dismissedWindow, setDismissedWindow] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [regeneratingMessageId, setRegeneratingMessageId] = useState<string | null>(null);
  const [loadingChats, setLoadingChats] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSources, setDrawerSources] = useState<QuerySource[]>([]);
  const [drawerTitle, setDrawerTitle] = useState("Sources");
  // UI-07: the answer the open drawer belongs to, to mark what it names.
  const [drawerAnswerText, setDrawerAnswerText] = useState<string | undefined>(undefined);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const [promptPickerOpen, setPromptPickerOpen] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  // WP-S1: the sidebar's history follows this list. One diff, here, rather
  // than an event at every place a conversation changes. The first population
  // is skipped: the sidebar loads its own list.
  const seenConversationsRef = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    // Not until the list has loaded: the empty list before it is not "every
    // conversation was just created".
    if (!keepsHistory || loadingChats) return;
    const next = new Map(conversations.map((c) => [c.id, `${c.title}\u0000${c.updatedAt}`]));
    const seen = seenConversationsRef.current;
    seenConversationsRef.current = next;
    if (!seen) return;
    for (const c of conversations) {
      if (seen.get(c.id) === next.get(c.id)) continue;
      emitConversationEvent({
        type: "upsert",
        item: {
          id: c.id,
          title: c.title,
          updatedAt: c.updatedAt,
          ...(typeof c.messageCount === "number" ? { messageCount: c.messageCount } : {})
        }
      });
    }
    for (const id of seen.keys()) {
      if (!next.has(id)) emitConversationEvent({ type: "remove", id });
    }
  }, [conversations, keepsHistory, loadingChats]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [thinkingStartedAt, setThinkingStartedAt] = useState<number | null>(null);
  const [thinkingStages, setThinkingStages] = useState<ThinkingStage[]>([]);
  const stageSeqRef = useRef(0);
  const messageFeedRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const { stageLabel } = useChatModelDisplay(selectedChatModel);

  // Shrink the box back when it is cleared (after a send, or a prompt applied
  // and removed), and grow it when text arrives other than by typing.
  useEffect(() => {
    autoGrow(composerRef.current);
  }, [query]);

  // The composer is where the user's next action is: focus it on arrival, on
  // switching conversation, and again once an answer has landed.
  useEffect(() => {
    if (!loading) composerRef.current?.focus();
  }, [loading, activeConversationId]);

  // A question asked on Home. It is SENT, in a NEW conversation, as soon as
  // the model catalog and conversation list have loaded (see the auto-send
  // effect below) — not parked in the composer of whatever chat was most
  // recent, which made the user ask twice and filed the question under an
  // unrelated conversation. The ref is read by the list loader, which must not
  // select the most recent chat while a landing question is pending.
  const landingDraftRef = useRef<string | null>(null);
  const [landingDraft, setLandingDraft] = useState<string | null>(null);
  useEffect(() => {
    try {
      const draft = sessionStorage.getItem(LANDING_DRAFT_KEY);
      if (!draft) return;
      sessionStorage.removeItem(LANDING_DRAFT_KEY);
      landingDraftRef.current = draft;
      setLandingDraft(draft);
    } catch {
      // Private mode / blocked storage.
    }
  }, []);

  function scrollFeedToBottom(behavior: ScrollBehavior = "smooth") {
    const el = messageFeedRef.current;
    if (!el) return;
    // Defer to the next frame so layout has settled after the new message
    // has been appended to the DOM.
    requestAnimationFrame(() => {
      el.scrollTo({ top: el.scrollHeight, behavior });
    });
  }

  function pushThinkingStage(label: string) {
    stageSeqRef.current += 1;
    setThinkingStages((prev) => [
      ...prev,
      { id: `stage-${stageSeqRef.current}`, label, at: Date.now() }
    ]);
  }

  function resetThinking() {
    setThinkingStartedAt(null);
    setThinkingStages([]);
  }

  const activeConversation = useMemo(() => {
    if (!activeConversationId) return null;
    return conversations.find((chat) => chat.id === activeConversationId) ?? null;
  }, [activeConversationId, conversations]);

  // CHT-14: a listed conversation whose messages are still on their way is
  // shown as a conversation (with a loading line), not as the empty hero.
  const activePending = !!activeConversation && !activeConversation.loaded;
  const hasConversation = (activeConversation?.messages.length ?? 0) > 0 || activePending;
  const canSubmit =
    !loading && !activePending && (query.trim().length > 0 || attachedPhoto !== null);
  // An answer written later shows in its result's tabs, wherever that is in
  // the feed: it is not a new message at the bottom to scroll to (WP-S2).
  const messageCount = activeConversation?.messages.filter((m) => !m.answerFor).length ?? 0;

  // Every search runs everything: the answer, its photos and documents, and
  // the faces (Tery, 2026-10-30). The words decide one thing only: a photo
  // question ("photos of", "CCTV") reads a time window from them, shown
  // before Send (lib/search/lens.ts, deterministic).
  const lens: Lens = suggestLens(query);
  const parsedWindow = useMemo(
    () => (lens === "photos" ? parseTimePhrase(query) : null),
    [lens, query]
  );
  // Face search (the Faces tab, photo search) is part of searching: the same
  // query.run the search itself needs (the rule the old Faces screen had).
  const canFaces = !auth || auth.hasPerm("query.run");
  // A window typed into Advanced wins over one read from the words.
  const manualCapture = Boolean(advancedFilters.capturedFrom || advancedFilters.capturedTo);
  const timeWindow: CaptureWindow | null =
    parsedWindow && !manualCapture && dismissedWindow !== parsedWindow.label ? parsedWindow : null;
  const thinkingStageCount = thinkingStages.length;

  // 1) Open an existing chat: jump to the latest message instantly (no
  //    animation, so the user lands where they expect).
  useEffect(() => {
    if (!activeConversationId || !hasConversation) return;
    scrollFeedToBottom("auto");
  }, [activeConversationId, hasConversation]);

  // 2) New message appended (user send OR LLM answer): smooth-scroll so the
  //    new bubble lands just above the composer.
  useEffect(() => {
    if (messageCount === 0) return;
    scrollFeedToBottom("smooth");
  }, [messageCount]);

  // 3) Thinking indicator updates while we wait for the model: keep it in
  //    view so the user sees progress instead of scrolling to find it.
  useEffect(() => {
    if (!loading) return;
    scrollFeedToBottom("smooth");
  }, [loading, thinkingStageCount]);

  useEffect(() => {
    if (newChatNonce) setActiveConversationId(null);
  }, [newChatNonce]);

  // PRM-07: the Library's "Use →" lands here with ?prompt=<id>; open the
  // picker on that prompt. The picker loads it through the same list route
  // (and predicate) as always — an id the user cannot see just isn't found.
  const initialPromptId = searchParams.get("prompt");
  useEffect(() => {
    if (initialPromptId) setPromptPickerOpen(true);
  }, [initialPromptId]);

  useEffect(() => {
    if (historyMode === "pending") return;
    if (historyMode === "memory") {
      setLoadingChats(false);
      return;
    }
    let cancelled = false;
    async function load() {
      try {
        const data = await listConversations();
        if (cancelled) return;
        const mapped = data.map((conversation) => toConversation(conversation));
        setConversations(mapped);
        setListCapped(data.length >= CONVERSATION_LIST_LIMIT);
        setActiveConversationId((previous) => {
          if (
            preferredConversationId &&
            mapped.some((chat) => chat.id === preferredConversationId)
          ) {
            return preferredConversationId;
          }
          if (previous && mapped.some((chat) => chat.id === previous)) return previous;
          // A landing question starts its own conversation (created on send).
          // WP-S1: the start of a search selects nothing.
          if (landingDraftRef.current || start) return null;
          return mapped[0]?.id ?? null;
        });
      } catch (loadError) {
        if (cancelled) return;
        const message = loadError instanceof Error ? loadError.message : "Failed to load conversations";
        setError(message);
      } finally {
        if (!cancelled) setLoadingChats(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [preferredConversationId, historyMode]);

  // CHT-14: the list carries titles only; fetch the opened conversation's
  // messages through GET /api/conversations/{id}. Saved mode only — memory
  // mode never calls a conversation route (CHT-02).
  const pendingId = activePending && keepsHistory ? activeConversationId : null;
  useEffect(() => {
    if (!pendingId) return;
    let cancelled = false;
    getConversation(pendingId)
      .then((dto) => {
        if (cancelled) return;
        const messages = dto.messages.map((message) => toChatMessage(message));
        setConversations((prev) =>
          prev.map((chat) =>
            chat.id === pendingId
              ? { ...chat, messages, loaded: true, messageCount: messages.length }
              : chat
          )
        );
      })
      .catch((loadError) => {
        if (cancelled) return;
        setError(loadError instanceof Error ? loadError.message : "Failed to load the conversation");
      });
    return () => {
      cancelled = true;
    };
  }, [pendingId]);

  useEffect(() => {
    if (!session?.user?.id) return;
    let cancelled = false;
    getUserPreferenceClient()
      .then((preference) => {
        // CHT-03: a default saved before the 200 cap would fail every query.
        if (cancelled) return;
        const saved = clampTopK(preference.defaultTopK);
        setTopK(saved);
        setSavedTopK(saved);
      })
      .catch(() => {
        // Keep DEFAULT_TOP_K when preferences are unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [session?.user?.id]);

  // CHT-11: changing the box applies to the questions asked now. It no longer
  // silently becomes the permanent default (it used to PUT the preferences
  // on every keystroke); "Save as my default" is an explicit choice.
  function saveTopKAsDefault() {
    const value = topK;
    patchUserPreferenceClient({ defaultTopK: value })
      .then(() => setSavedTopK(value))
      .catch(() => {
        // Best-effort; the in-session value still applies.
      });
  }

  function appendMessage(conversationId: string, message: ChatMessage) {
    setConversations((prev) =>
      sortByRecent(
        prev.map((chat) => {
        if (chat.id !== conversationId) return chat;
        const nextMessages = [...chat.messages, message];
        return {
          ...chat,
          messages: nextMessages,
          updatedAt: new Date().toISOString()
        };
        })
      )
    );
  }

  function setConversationTitleLocal(conversationId: string, title: string) {
    // CHT-22: a rename is not activity — the chat keeps its place in time.
    setConversations((prev) =>
      prev.map((chat) => (chat.id === conversationId ? { ...chat, title } : chat))
    );
  }

  // CHT-13: server-side search over the caller's own titles and messages.
  async function searchConversations(q: string) {
    const rows = await listConversations({ q });
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updatedAt,
      messageCount: row.messageCount
    }));
  }

  // A search result may be older than the loaded list; add it so it opens.
  function openConversation(conversationId: string, fallback?: ConversationListItem) {
    if (fallback) {
      setConversations((prev) =>
        prev.some((chat) => chat.id === conversationId)
          ? prev
          : sortByRecent([
              ...prev,
              {
                id: fallback.id,
                title: fallback.title,
                updatedAt: fallback.updatedAt,
                messages: [],
                loaded: false,
                messageCount: fallback.messageCount
              }
            ])
      );
    }
    setActiveConversationId(conversationId);
    setError(null);
  }

  // UI-06: archive / restore / delete. Each waits for the server, then
  // updates the list; a failure leaves the list as it was (the sheet says so).
  function dropConversationLocal(conversationId: string) {
    const remaining = conversations.filter((chat) => chat.id !== conversationId);
    setConversations((prev) => prev.filter((chat) => chat.id !== conversationId));
    // Archiving or deleting the open chat moves to the most recent other one.
    if (activeConversationId === conversationId) {
      setActiveConversationId(remaining[0]?.id ?? null);
    }
  }

  async function archiveConversation(
    conversationId: string,
    archived: boolean,
    item?: ConversationListItem
  ) {
    await setConversationArchived(conversationId, archived);
    if (archived) {
      dropConversationLocal(conversationId);
      return;
    }
    if (!item) return;
    setConversations((prev) =>
      prev.some((chat) => chat.id === conversationId)
        ? prev
        : sortByRecent([
            ...prev,
            {
              id: item.id,
              title: item.title,
              updatedAt: item.updatedAt,
              messages: [],
              loaded: false,
              messageCount: item.messageCount
            }
          ])
    );
  }

  async function removeConversation(conversationId: string) {
    await deleteConversation(conversationId);
    dropConversationLocal(conversationId);
  }

  async function loadArchivedConversations(): Promise<ConversationListItem[]> {
    const rows = await listConversations({ archived: true });
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updatedAt,
      messageCount: row.messageCount
    }));
  }

  async function persistRename(conversationId: string, title: string) {
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    if (!keepsHistory) {
      setConversationTitleLocal(conversationId, cleanTitle);
      return;
    }
    try {
      const updated = await renameConversation(conversationId, cleanTitle);
      setConversationTitleLocal(conversationId, updated.title);
    } catch (renameError) {
      const message = renameError instanceof Error ? renameError.message : "Rename failed";
      setError(message);
    }
  }

  async function onSend(event?: React.FormEvent) {
    event?.preventDefault();
    if (!canSubmit) return;
    const text = query.trim();
    const sendWindow = timeWindow;
    const photo = attachedPhoto;
    setQuery("");
    setDismissedWindow(null);
    setAttachedPhoto(null);
    if (photo && !text) {
      await searchFacePhoto(photo);
      return;
    }
    await sendText(text, sendWindow, photo);
  }

  // A photo chosen, pasted or dropped: added to the search box, not searched.
  // A file face search cannot read is refused here, in plain words.
  function attachPhoto(photo: File) {
    if (!canFaces) return;
    if (!isFacePhoto(photo)) {
      setError("That file isn't a photo Face search can read. Use JPEG, PNG, WebP, GIF or BMP.");
      return;
    }
    setError(null);
    setAttachedPhoto(photo);
    composerRef.current?.focus();
  }

  // The Windows app's window takes file drops itself; its seam hands the
  // dropped photo over (lib/faces/desktopPhotoDrop.ts; null in a browser,
  // where the page's own onDrop gets the file).
  useEffect(() => {
    if (!desktopPhotoDrop || !canFaces) return;
    return desktopPhotoDrop.listen({
      onHover: setDropping,
      onPhoto: attachPhoto,
      onRefused: setError
    });
    // attachPhoto reads only canFaces and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canFaces]);

  // The landing question: sent once, after the catalog has settled the model
  // choice (so it goes with the same model the picker shows) and the
  // conversation list has loaded (so the loader cannot later re-select an
  // old chat over the new one).
  useEffect(() => {
    if (!landingDraft || !catalogLoaded || loadingChats || loading) return;
    const text = landingDraft.trim();
    landingDraftRef.current = null;
    setLandingDraft(null);
    // Home's composer shows no search type, so its question is always Ask:
    // a lens is never applied that the user didn't see before sending.
    if (text) void sendText(text, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landingDraft, catalogLoaded, loadingChats, loading]);

  // The open conversation, or a new one (local in memory mode). Null, with
  // the error shown, when it can't be created.
  async function ensureConversation(): Promise<Conversation | null> {
    if (activeConversation) return activeConversation;
    if (!keepsHistory) {
      const local: Conversation = {
        id: `local-${uid()}`,
        title: "New chat",
        updatedAt: new Date().toISOString(),
        messages: [],
        loaded: true
      };
      setConversations((prev) => [local, ...prev]);
      setActiveConversationId(local.id);
      return local;
    }
    try {
      const created = await createConversation("New chat");
      const fresh = toConversation(created);
      setConversations((prev) => [fresh, ...prev]);
      setActiveConversationId(fresh.id);
      return fresh;
    } catch (createError) {
      const message = createError instanceof Error ? createError.message : "Unable to start a conversation";
      setError(message);
      return null;
    }
  }

  // WP-F1F: a face photo dropped, pasted or chosen on the search screen. A
  // turn of its own: "Face photo: name" and the faces it matched. The photo
  // is sent for this search only and held in this screen's memory (for its
  // thumbnail and "Try again"); the conversation keeps the text record and
  // the matches (references, re-fetched under clearance), never the photo.
  async function searchFacePhoto(photo: File) {
    if (!canFaces) return;
    if (!isFacePhoto(photo)) {
      setError("That file isn't a photo Face search can read. Use JPEG, PNG, WebP, GIF or BMP.");
      return;
    }
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const conversation = await ensureConversation();
      if (!conversation) return;
      const name = photo.name || "pasted photo";
      const userMessage: ChatMessage = {
        id: uid(),
        role: "user",
        text: `Face photo: ${name}`,
        createdAt: new Date().toISOString(),
        facePhoto: name
      };
      const resultId = uid();
      const result: ChatMessage = {
        id: resultId,
        role: "assistant",
        text: "Compared the face in a photo.",
        createdAt: new Date().toISOString(),
        facePhoto: name,
        resultId
      };
      facePhotosRef.current.set(resultId, photo);
      facePhotosRef.current.set(userMessage.id, photo);
      appendMessage(conversation.id, userMessage);
      appendMessage(conversation.id, result);
      const facesFound = runFacePhotoSearch(resultId);
      if (conversation.title === "New chat") {
        const title = summarizeTitle(userMessage.text);
        setConversationTitleLocal(conversation.id, title);
        if (keepsHistory) await renameConversation(conversation.id, title);
      }
      if (keepsHistory) {
        await appendConversationMessage({
          conversationId: conversation.id,
          role: "user",
          content: userMessage.text,
          metadata: { facePhoto: name, ...(await keepPhoto(photo)) }
        });
        // The matches (references, never the photo) go on the record so a
        // reopened conversation shows them again.
        const matches = await facesFound;
        if (matches) result.faces = matches;
        await appendConversationMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: result.text,
          metadata: assistantMetadataPayload(result)
        });
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Couldn't save this search.");
    } finally {
      setLoading(false);
    }
  }

  // The question's photo, kept on the appliance for this user's history.
  // A failed save never blocks the search; the question just has no picture.
  async function keepPhoto(photo: File): Promise<{ photoRef?: string }> {
    try {
      return { photoRef: await uploadChatImage(photo) };
    } catch {
      return {};
    }
  }

  async function runFacePhotoSearch(key: string): Promise<FaceMatch[] | null> {
    const photo = facePhotosRef.current.get(key);
    if (!photo || faceSearchesRef.current.has(key)) return null;
    faceSearchesRef.current.add(key);
    setFaceResults((prev) => ({ ...prev, [key]: { status: "loading" } }));
    try {
      const matches = await searchFacesByPhoto(photo);
      setFaceResults((prev) => ({ ...prev, [key]: { status: "done", matches } }));
      return matches;
    } catch (searchError) {
      // The appliance's own reason when it gave one ("no face found",
      // "image is too large"); otherwise a plain failure.
      const detail =
        searchError instanceof ApiError && typeof searchError.detail === "string" && searchError.status !== 404
          ? `${searchError.detail.charAt(0).toUpperCase()}${searchError.detail.slice(1)}.`
          : undefined;
      setFaceResults((prev) => ({ ...prev, [key]: { status: "failed", message: detail } }));
      return null;
    } finally {
      faceSearchesRef.current.delete(key);
    }
  }

  async function sendText(
    text: string,
    captureWindow: CaptureWindow | null = null,
    photo: File | null = null
  ) {
    setError(null);
    setLoading(true);

    const conversation = await ensureConversation();
    if (!conversation) {
      setLoading(false);
      return;
    }

    const photoName = photo ? photo.name || "pasted photo" : undefined;
    const userMessage: ChatMessage = {
      id: uid(),
      role: "user",
      text: compactMessageText(text),
      createdAt: new Date().toISOString(),
      ...(photoName ? { withPhoto: photoName } : {})
    };
    if (photo) facePhotosRef.current.set(userMessage.id, photo);
    appendMessage(conversation.id, userMessage);

    setThinkingStartedAt(Date.now());
    setThinkingStages([]);
    const controller = new AbortController();
    abortRef.current = controller;
    let answered = false;

    try {
      if (keepsHistory) {
        await appendConversationMessage({
          conversationId: conversation.id,
          role: "user",
          content: userMessage.text,
          ...(photoName && photo ? { metadata: { withPhoto: photoName, ...(await keepPhoto(photo)) } } : {})
        });
      }

      if (conversation.title === "New chat") {
        const generatedTitle = summarizeTitle(userMessage.text);
        setConversationTitleLocal(conversation.id, generatedTitle);
        if (keepsHistory) await renameConversation(conversation.id, generatedTitle);
      }

      const base = advancedFiltersToRequest(advancedFilters);
      const requestFilters = captureWindow
        ? { ...(base ?? {}), captured_from: captureWindow.from, captured_to: captureWindow.to }
        : base;
      const resultId = uid();
      // Option A (Tery, 2026-10-30): every search also searches faces, at
      // once, beside the answer: the photo's face when one was added, the
      // words against the descriptions of faces otherwise. The appliance
      // audits either as a face search under the user's name.
      let facesFound: Promise<FaceMatch[] | null> = Promise.resolve(null);
      if (canFaces && photo) {
        facePhotosRef.current.set(resultId, photo);
        facesFound = runFacePhotoSearch(resultId);
      } else if (canFaces) {
        facesFound = runFaceSearch(resultId, text, { auto: true });
      }
      const assistantMessage = await streamAnswer({
        id: resultId,
        text,
        prior: conversation.messages.filter((m) => m.id !== userMessage.id),
        outputFormat: selectedOutputFormat,
        topK,
        filters: requestFilters,
        signal: controller.signal,
        onRetrieval: (frame) =>
          setLiveResult({ key: resultId, text, withPhoto: !!photo, sources: sourcesFromFrame(frame) })
      });
      if (photoName) assistantMessage.withPhoto = photoName;
      appendMessage(conversation.id, assistantMessage);
      answered = true;
      if (keepsHistory) {
        // The face search ran beside the answer; its matches (references
        // only) go on the record with it so a reopened chat shows them.
        const matches = await facesFound;
        if (matches) assistantMessage.faces = matches;
        await appendConversationMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: assistantMessage.text,
          metadata: assistantMetadataPayload(assistantMessage)
        });
      }
    } catch (sendError) {
      if (controller.signal.aborted && !answered) {
        // CHT-15: the user pressed Stop. Not an error: the question stays in
        // the transcript with a plain note (local only — nothing is saved,
        // and it is never sent back as history).
        appendMessage(conversation.id, {
          id: uid(),
          role: "assistant",
          text: "Stopped. No answer was produced.",
          createdAt: new Date().toISOString(),
          model: STOPPED_MODEL
        });
        return;
      }
      const message = sendError instanceof Error ? sendError.message : "Unknown request error";
      setError(message);
      const assistantMessage: ChatMessage = {
        id: uid(),
        role: "assistant",
        text: compactMessageText(`Request failed: ${message}`),
        createdAt: new Date().toISOString(),
        model: "error"
      };
      appendMessage(conversation.id, assistantMessage);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLiveResult(null);
      setLoading(false);
      resetThinking();
    }
  }

  // The answer stream, shared by a question and by a photo search's answer
  // written later (WP-S2). Returns the answer; the caller adds and saves it.
  async function streamAnswer(input: {
    /** The answer's id, when the caller already keys things by it. */
    id?: string;
    text: string;
    /** The turns before this question, for context. */
    prior: ChatMessage[];
    outputFormat: OutputFormat;
    topK: number;
    filters?: QueryFiltersInput | null;
    signal: AbortSignal;
    /** What the search found, as soon as it is found. */
    onRetrieval?: (frame: Parameters<typeof sourcesFromFrame>[0]) => void;
  }): Promise<ChatMessage> {
    const outgoingQuery =
      input.outputFormat === "dashboard" ? buildDashboardPrompt(input.text) : input.text;
    const fallbackLabel = stageLabel;
    // Prior turns only; the just-typed question is already msg.query.
    // Dashboard generations are one-shot, so they skip history entirely.
    const history = input.outputFormat === "dashboard" ? [] : buildChatHistory(input.prior);
    const response = await submitQueryStream(
      {
        query: outgoingQuery,
        ...(selectedChatModel ? { chat_model: selectedChatModel } : {}),
        vector_store: DEFAULT_VECTOR_STORE,
        output_format: input.outputFormat,
        top_k: input.topK,
        ...(history.length ? { history } : {}),
        ...(input.filters ? { filters: input.filters } : {})
      },
      {
        onStage: (event) => pushThinkingStage(describeStageEvent(event, fallbackLabel)),
        ...(input.onRetrieval ? { onRetrieval: input.onRetrieval } : {}),
        signal: input.signal
      }
    );
    const isDashboardAnswer =
      input.outputFormat === "dashboard" || response.output_format === "dashboard";
    const message: ChatMessage = {
      id: input.id ?? uid(),
      role: "assistant",
      text: compactMessageText(response.answer),
      createdAt: new Date().toISOString(),
      model: response.model,
      sources: response.sources ?? [],
      images: response.images,
      outputFormat: isDashboardAnswer ? "dashboard" : input.outputFormat,
      originalUserPrompt: isDashboardAnswer ? input.text : undefined,
      topK: input.topK,
      ...(input.filters ? { filters: input.filters } : {})
    };
    const parsed = parseDashboardPayload(message.text);
    if (parsed.success) {
      saveDashboardPayload(parsed.data);
    }
    return message;
  }

  // WP-S2: a photo search's answer, written when its Answer (or All) tab is
  // opened — never before. The same question with the search's own settings
  // and filters, earlier turns as context. Appended (messages are
  // append-only) and named for its result, so a reload shows it in the same
  // tabs. Each result is asked for once.
  async function writeAnswerFor(result: ChatMessage) {
    const key = resultKey(result);
    const conversation = activeConversation;
    if (!conversation || loading || answerRequestsRef.current.has(key)) return;
    let at = conversation.messages.findIndex((m) => m.id === result.id) - 1;
    while (at >= 0 && conversation.messages[at].role !== "user") at -= 1;
    if (at < 0) return;
    const question = conversation.messages[at];
    answerRequestsRef.current.add(key);
    setPendingAnswerKey(key);
    setError(null);
    setLoading(true);
    setThinkingStartedAt(Date.now());
    setThinkingStages([]);
    const controller = new AbortController();
    abortRef.current = controller;
    let answered = false;
    try {
      const answer = await streamAnswer({
        text: question.text,
        prior: conversation.messages.slice(0, at),
        outputFormat: "default",
        topK: result.topK ?? topK,
        filters: result.filters,
        signal: controller.signal
      });
      const linked: ChatMessage = { ...answer, answerFor: key };
      appendMessage(conversation.id, linked);
      answered = true;
      if (keepsHistory) {
        await appendConversationMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: linked.text,
          metadata: assistantMetadataPayload(linked)
        });
      }
    } catch (answerError) {
      const message = answerError instanceof Error ? answerError.message : "Unknown request error";
      if (answered) {
        setError(message);
        return;
      }
      const stopped = controller.signal.aborted;
      if (!stopped) setError(message);
      // Shown in the result's Answer tab, never saved (it is not an answer).
      appendMessage(conversation.id, {
        id: uid(),
        role: "assistant",
        text: stopped
          ? "Stopped. No answer was produced."
          : compactMessageText(`Request failed: ${message}`),
        createdAt: new Date().toISOString(),
        model: stopped ? STOPPED_MODEL : "error",
        answerFor: key
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setPendingAnswerKey(null);
      setLoading(false);
      resetThinking();
    }
  }

  // WP-S4: the words against the AI-written descriptions of faces, for one
  // result's Faces tab. One at a time per result; audited by the appliance.
  // `auto`: the search every question runs beside its answer (Option A). If
  // that one fails (e.g. no face service on this appliance), it fails
  // quietly: the result keeps its "Search faces for these words" button
  // instead of a failure line under every answer. A search the user asked
  // for still says it failed.
  async function runFaceSearch(key: string, words: string, opts: { auto?: boolean } = {}): Promise<FaceMatch[] | null> {
    if (!words.trim() || faceSearchesRef.current.has(key)) return null;
    faceSearchesRef.current.add(key);
    setFaceResults((prev) => ({ ...prev, [key]: { status: "loading" } }));
    try {
      const matches = await searchFacesByText(words);
      setFaceResults((prev) => ({ ...prev, [key]: { status: "done", matches } }));
      return matches;
    } catch {
      setFaceResults((prev) => {
        if (!opts.auto) return { ...prev, [key]: { status: "failed" } };
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return null;
    } finally {
      faceSearchesRef.current.delete(key);
    }
  }

  // The question a result answers: the user's message before it.
  function questionFor(result: ChatMessage): string {
    const messages = activeConversation?.messages ?? [];
    let at = messages.findIndex((m) => m.id === result.id) - 1;
    while (at >= 0 && messages[at].role !== "user") at -= 1;
    return at >= 0 ? messages[at].text : "";
  }

  function stopAnswer() {
    abortRef.current?.abort();
  }

  function openSources(sources: QuerySource[] | undefined, title: string, answerText?: string) {
    setDrawerSources(sources ?? []);
    setDrawerTitle(title);
    setDrawerAnswerText(answerText);
    setDrawerOpen(true);
  }

  async function regenerateDashboardMessage(
    messageId: string,
    originalPrompt: string,
    additionalInstructions: string
  ) {
    const conversationId = activeConversationId;
    if (!conversationId) return;

    // CHT-17: regenerate with the settings the ORIGINAL ran with (recorded
    // since CHT-10), not whatever the composer holds now. The model is
    // reused only while it is still in this user's catalog.
    const original = activeConversation?.messages.find((m) => m.id === messageId);
    // Answers saved before CHT-10 have no record; they fall back to now.
    const recorded = typeof original?.topK === "number";
    const regenTopK = recorded ? (original?.topK as number) : topK;
    const requestFilters = recorded
      ? original?.filters
      : advancedFiltersToRequest(advancedFilters);
    const regenModel =
      original?.model && catalogModels.some((m) => m.tag === original.model)
        ? original.model
        : selectedChatModel;

    setRegeneratingMessageId(messageId);
    setError(null);
    setThinkingStartedAt(Date.now());
    setThinkingStages([]);
    const fallbackLabel = stageLabel;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await submitQueryStream(
          {
            query: buildDashboardPrompt(originalPrompt, additionalInstructions),
            ...(regenModel ? { chat_model: regenModel } : {}),
            vector_store: DEFAULT_VECTOR_STORE,
            output_format: "dashboard",
            top_k: regenTopK,
            ...(requestFilters ? { filters: requestFilters } : {})
          },
          {
            onStage: (event) =>
              pushThinkingStage(describeStageEvent(event, fallbackLabel)),
            signal: controller.signal
          }
        );
      const nextMessage: ChatMessage = {
        id: uid(),
        role: "assistant",
        text: compactMessageText(response.answer),
        createdAt: new Date().toISOString(),
        model: response.model,
        sources: response.sources ?? [],
        images: response.images,
        outputFormat: "dashboard",
        originalUserPrompt: originalPrompt,
        topK: regenTopK,
        ...(requestFilters ? { filters: requestFilters } : {}),
        ...(additionalInstructions.trim()
          ? { regenerationInstructions: additionalInstructions.trim() }
          : {})
      };
      const parsed = parseDashboardPayload(nextMessage.text);
      if (parsed.success) {
        saveDashboardPayload(parsed.data);
      }
      // CHT-17: APPENDED, not replaced — the earlier version stays, and in
      // saved mode the new one is written like any answer so it survives a
      // reload. Memory mode keeps it local (no conversation route).
      appendMessage(conversationId, nextMessage);
      if (keepsHistory) {
        await appendConversationMessage({
          conversationId,
          role: "assistant",
          content: nextMessage.text,
          metadata: assistantMetadataPayload(nextMessage)
        });
      }
    } catch (regenerateError) {
      if (controller.signal.aborted) return;
      const message =
        regenerateError instanceof Error ? regenerateError.message : "Unable to regenerate dashboard";
      setError(message);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRegeneratingMessageId(null);
      resetThinking();
    }
  }

  const activeFilterCount = countActiveAdvancedFilters(advancedFilters);

  // ONE composer for both states (new chat / continuing). The question box and
  // its send button share a row, so the action is where the eyes already are;
  // the per-query settings sit in a single slim row under it, already set to
  // their defaults \u2014 they are there to change, not to fill in. Enter sends.
  function renderComposer(placeholder: string, extraClass: string) {
    return (
      <form className={`chatComposer k-composer ${extraClass}`} onSubmit={onSend}>
        {attachedPhoto ? (
          <div className="k-composer-photo" data-testid="attached-photo">
            <FacePhotoThumb photo={attachedPhoto} alt={`Face photo: ${attachedPhoto.name || "pasted photo"}`} />
            <span className="k-composer-photo-name">{attachedPhoto.name || "pasted photo"}</span>
            <span className="k-composer-photo-hint">
              {query.trim() ? "Searches for this face and your words" : "Searches for this face — add words to search them too"}
            </span>
            <button
              type="button"
              className="k-composer-photo-remove"
              aria-label="Remove the photo"
              title="Remove the photo"
              disabled={loading}
              onClick={() => setAttachedPhoto(null)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <div className="k-composer-row">
          {canFaces ? (
            <button
              type="button"
              className="k-composer-attach"
              aria-label="Add a photo of a face"
              title="Add a photo of a face (or paste or drop one)"
              disabled={loading}
              onClick={() => facePickerRef.current?.click()}
            >
              <ImagePlus size={18} aria-hidden="true" />
            </button>
          ) : null}
          <textarea
            ref={composerRef}
            value={query}
            rows={1}
            onChange={(event) => {
              setQuery(event.target.value);
              autoGrow(event.currentTarget);
            }}
            onKeyDown={(event) => handleComposerKeyDown(event, () => void onSend(), setQuery)}
            onPaste={(event) => {
              // A pasted picture is added to the search as a face photo; text
              // pastes as text.
              if (!canFaces) return;
              const photo = imageFileFromClipboard(event.clipboardData);
              if (!photo) return;
              event.preventDefault();
              attachPhoto(photo);
            }}
            placeholder={placeholder}
            aria-label="Your question"
          />
          {loading ? (
            // CHT-15: a long generation can be cancelled — it also frees the
            // shared GPU for everyone else on the box.
            <button
              type="button"
              className="k-composer-send gapChatStop"
              onClick={stopAnswer}
              aria-label="Stop"
              title="Stop this answer"
            >
              <Square size={14} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              className="k-composer-send"
              disabled={!canSubmit}
              aria-label="Send"
              title="Send (Enter)"
            >
              <ArrowUp size={18} aria-hidden="true" />
            </button>
          )}
        </div>
        {lens === "photos" && timeWindow ? (
          <TimeChip
            window={timeWindow}
            disabled={loading}
            onRemove={() => setDismissedWindow(timeWindow.label)}
            onEdit={
              SHOW_COMPOSER_OPTIONS
                ? () => {
                    // Hand the window to Advanced, where it becomes the user's own.
                    setAdvancedFilters((f) => ({
                      ...f,
                      capturedFrom: timeWindow.from,
                      capturedTo: timeWindow.to
                    }));
                    setAdvancedOpen(true);
                  }
                : undefined
            }
          />
        ) : null}
        {SHOW_COMPOSER_OPTIONS ? (
        <div className="k-composer-tools">
          <QueryModelSelector
            value={selectedChatModel}
            onChange={setSelectedChatModel}
            disabled={loading}
            options={catalogModels}
          />
          <TopKSelector
            value={topK}
            onChange={setTopK}
            disabled={loading}
            savedValue={savedTopK}
            onSaveDefault={session?.user?.id ? saveTopKAsDefault : undefined}
          />
          <OutputFormatSelector
            value={selectedOutputFormat}
            onChange={setSelectedOutputFormat}
            disabled={loading}
          />
          <button
            type="button"
            className={`k-composer-chip advancedToggleButton${advancedOpen ? " is-active advancedToggleActive" : ""}`}
            aria-expanded={advancedOpen}
            title="Show filters for filenames, contents, and dates"
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            Advanced {advancedOpen ? "\u25B4" : "\u25BE"}
            {!advancedOpen && activeFilterCount > 0 ? (
              <span className="advancedActiveBadge">{activeFilterCount}</span>
            ) : null}
          </button>
          <button
            type="button"
            className="k-composer-chip"
            onClick={() => setPromptPickerOpen(true)}
          >
            Prompts
          </button>
          <span className="k-composer-hint">{COMPOSER_KEY_HINT}</span>
        </div>
        ) : null}
        {SHOW_COMPOSER_OPTIONS && selectedOutputFormat === "dashboard" ? (
          // CHT-12: say what Dashboard does, including that it drops context.
          <p className="gapChatOutputNote" data-testid="output-format-note">
            {OUTPUT_FORMAT_OPTIONS.find((o) => o.value === "dashboard")?.description}{" "}
            Dashboards answer one question at a time and don&apos;t use earlier messages.
          </p>
        ) : null}
        {SHOW_COMPOSER_OPTIONS && advancedOpen ? (
          <AdvancedQueryPanel
            filters={advancedFilters}
            onFiltersChange={setAdvancedFilters}
            disabled={loading}
          />
        ) : null}
      </form>
    );
  }

  // WP-S2: an answer written later for a photo search is shown in that
  // search's tabs, not as a turn of its own.
  const feedMessages = activeConversation?.messages ?? [];
  const photoResultKeys = new Set(
    feedMessages.filter((m) => m.role === "assistant" && m.photos).map(resultKey)
  );
  const lateAnswers = new Map<string, ChatMessage>();
  for (const message of feedMessages) {
    if (message.answerFor && photoResultKeys.has(message.answerFor)) {
      lateAnswers.set(message.answerFor, message); // the latest wins
    }
  }
  const visibleMessages = feedMessages.filter(
    (m) => !(m.answerFor && photoResultKeys.has(m.answerFor))
  );

  // CHT-20: "answer N" numbers count assistant turns only.
  const answerNumbers = new Map<string, number>();
  for (const message of visibleMessages) {
    if (message.role === "assistant") answerNumbers.set(message.id, answerNumbers.size + 1);
  }

  // The written answer: what the Answer tab (and All's left side) shows, and
  // what an answer without its search's sources on record shows alone.
  function renderAnswer(message: ChatMessage, answerNumber: number) {
    if (message.model === STOPPED_MODEL) {
      return (
        <p className="gapChatStopped" data-testid="answer-stopped">
          {message.text}
        </p>
      );
    }
    // "Not found": the documents were searched and none answered.
    const notFound = !isNonAnswer(message) && isNotFoundAnswer(message.text);
    return (
      <>
        {message.regenerationInstructions ? (
          // CHT-17: a regenerated version says what changed.
          <p className="gapChatRegenNote">Regenerated: {message.regenerationInstructions}</p>
        ) : null}
        <DashboardAssistantMessage
          // A "not found" answer's Sources line names what was searched, not
          // what was used: shown without it.
          message={notFound ? { ...message, text: answerForDisplay(message.text) } : message}
          onRegenerate={regenerateDashboardMessage}
          regenerating={regeneratingMessageId === message.id}
          // WFL-12: only a saved conversation can be reopened.
          conversationId={keepsHistory ? activeConversationId : null}
        />
        {!isNonAnswer(message) &&
        Array.isArray(message.sources) &&
        (notFound || uniqueSourceCount(message.sources) === 0) ? (
          // CHT-04: an ungrounded answer must not look like a grounded one.
          // About the ANSWER only — never about what the viewer can or
          // cannot see.
          <p className="noSourcesNote" data-testid="no-sources-note">
            No documents were used for this answer.
          </p>
        ) : null}
        {message.sources?.length && !notFound ? (
          <SourcesCountPill
            sources={message.sources}
            onOpen={() =>
              openSources(
                message.sources,
                // CHT-20: count answers only — questions used to be counted
                // too, so answer 1 read "answer 2".
                `Sources for answer ${answerNumber}`,
                message.text
              )
            }
          />
        ) : null}
      </>
    );
  }

  // WP-S3: the results of earlier questions stack collapsed above the latest
  // question's, one line each; "Show results" opens one again (and it stays
  // open). Every result of the latest question stays open — a regenerated
  // dashboard and its original both (CHT-17).
  let lastQuestionAt = -1;
  visibleMessages.forEach((m, i) => {
    if (m.role === "user") lastQuestionAt = i;
  });
  const openResultIds = new Set(visibleMessages.slice(lastQuestionAt + 1).map((m) => m.id));

  function collapsedSummary(message: ChatMessage): string {
    const photoSearch = !!message.photos;
    const split = splitResult(message.sources);
    const photoCount = message.photos ? message.photos.photos.length : split.photos.length;
    const counts = [
      `${photoCount} photo${photoCount === 1 ? "" : "s"}`,
      `${split.documents.length} document${split.documents.length === 1 ? "" : "s"}`
    ].join(" · ");
    const answer = photoSearch ? lateAnswers.get(resultKey(message)) : message;
    if (!answer || isNonAnswer(answer)) return counts;
    if (answer.outputFormat === "dashboard") return `Dashboard · ${counts}`;
    const firstLine = answer.text
      .split("\n")
      // Markdown markers only — never characters of a file name (a_b.pdf).
      .map((line) => line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*)/, "").replace(/\*\*|`/g, "").trim())
      .find(Boolean);
    if (!firstLine) return counts;
    const clipped = firstLine.length > 140 ? `${firstLine.slice(0, 140)}…` : firstLine;
    return `${clipped} · ${counts}`;
  }

  // This screen's face search for the result, else the one on record.
  function facesFor(message: ChatMessage): FaceTabState | undefined {
    const live = faceResults[resultKey(message)];
    if (live) return live;
    return message.faces ? { status: "done", matches: message.faces } : undefined;
  }

  // WP-F1F: a face photo search's result — the faces only, no tabs (there is
  // no answer, photo or document search behind it).
  function renderFacePhotoResult(message: ChatMessage) {
    const key = resultKey(message);
    const held = facePhotosRef.current.has(key);
    return (
      <section className="k-result" aria-label="Face photo results" data-testid="face-photo-result">
        <div className="k-result-sec">Faces</div>
        <FaceResults
          state={facesFor(message)}
          matchedOn="face"
          onSearch={held ? () => void runFacePhotoSearch(key) : undefined}
          idle="The photo isn't kept after you leave this screen. Choose or paste it again to compare."
        />
      </section>
    );
  }

  // WP-S2: a result in tabs. One search feeds every tab; a photo search's
  // answer is the one written later, or none yet.
  function renderResult(message: ChatMessage, answerNumber: number) {
    if (!openResultIds.has(message.id) && !expandedResults.has(message.id)) {
      return (
        <div className="k-result-collapsed" data-testid="result-collapsed">
          <span className="k-result-collapsed-text">{collapsedSummary(message)}</span>
          <button
            type="button"
            className="photoBlockAll"
            aria-expanded={false}
            onClick={() => setExpandedResults((prev) => new Set(prev).add(message.id))}
          >
            Show results
          </button>
        </div>
      );
    }
    const photoSearch = !!message.photos;
    const key = resultKey(message);
    const late = photoSearch ? lateAnswers.get(key) : undefined;
    const answerMessage = photoSearch ? late : message;
    const split = splitResult(message.sources);
    return (
      <SearchResults
        question={message.faceQuery ?? questionFor(message)}
        photosAreMatches={photoSearch}
        photos={message.photos ? message.photos.photos : split.photos}
        documents={split.documents}
        window={message.photos?.window ?? null}
        answer={
          answerMessage ? (
            <>
              {renderAnswer(answerMessage, answerNumber)}
              {late ? <AnswerMeta message={late} modelLabel={modelLabel} /> : null}
            </>
          ) : null
        }
        answerText={answerMessage && !isNonAnswer(answerMessage) ? answerMessage.text : undefined}
        onWantAnswer={photoSearch ? () => void writeAnswerFor(message) : undefined}
        answerPending={pendingAnswerKey === key}
        answerBlocked={loading && pendingAnswerKey !== key}
        showFaces={canFaces}
        faces={facesFor(message)}
        {...(message.withPhoto
          ? {
              facesMatchedOn: "face" as const,
              onWantFaces: facePhotosRef.current.has(key) ? () => void runFacePhotoSearch(key) : undefined,
              facesIdle:
                "The photo isn't kept after you leave this screen. Add it again to compare."
            }
          : { onWantFaces: () => void runFaceSearch(key, message.faceQuery ?? questionFor(message)) })}
        unsavedDocuments={message.photos && !message.sources ? message.photos.otherCount : 0}
        onOpenSources={(sources, title) => openSources(sources, title, answerMessage?.text)}
      />
    );
  }

  // CHT-21: the catalog's display name when the tag is one this user sees.
  function modelLabel(tag: string) {
    return catalogModels.find((m) => m.tag === tag)?.name ?? formatChatModelDisplayLabel(tag);
  }

  const notSavedNote =
    historyMode === "memory" ? (
      <p className="mutedText" data-testid="chat-not-saved">
        Your conversations on this account aren&apos;t saved — they are gone when you leave or reload this page.
      </p>
    ) : null;

  // WP-F1F: a photo dropped anywhere on the search screen. (In the desktop
  // app the window takes file drops itself; the Face photo… button and paste
  // work there.)
  const carriesFiles = (event: React.DragEvent) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");

  return (
    <div
      className={dropping ? "k-os-chat is-dropping" : "k-os-chat"}
      onDragOver={(event) => {
        if (!canFaces || !carriesFiles(event)) return;
        event.preventDefault();
        if (!dropping) setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        if (!canFaces || !carriesFiles(event)) return;
        event.preventDefault();
        setDropping(false);
        const photo = imageFileFromClipboard(event.dataTransfer) ?? event.dataTransfer.files[0];
        if (photo) attachPhoto(photo);
      }}
    >
      {dropping ? (
        <div className="k-drop-veil" aria-hidden="true">
          Drop the photo to search for the face
        </div>
      ) : null}
      {canFaces ? (
        <input
          ref={facePickerRef}
          type="file"
          accept={FACE_PHOTO_TYPES.join(",")}
          hidden
          data-testid="face-photo-input"
          onChange={(event) => {
            const photo = event.target.files?.[0];
            event.target.value = "";
            if (photo) attachPhoto(photo);
          }}
        />
      ) : null}
      {historyMode === "memory" ? null : <ChatHistorySheet
        conversations={conversations.map((chat) => ({
          id: chat.id,
          title: chat.title,
          updatedAt: chat.updatedAt,
          messageCount: chat.loaded ? chat.messages.length : chat.messageCount
        }))}
        activeId={activeConversationId}
        loading={loadingChats}
        capped={listCapped}
        onSelect={openConversation}
        onSearch={searchConversations}
        onRename={persistRename}
        onArchive={keepsHistory ? archiveConversation : undefined}
        onDelete={keepsHistory ? removeConversation : undefined}
        onLoadArchived={keepsHistory ? loadArchivedConversations : undefined}
        openRequest={historyRequest}
        // WP-S1: the sidebar is the history; "All searches" opens this.
        showTrigger={false}
      />}

      {!hasConversation ? (
        // WP-S2: the start of a search. The cards say what one search covers;
        // they are not a choice to make first.
        <section className="heroStage k-start">
          <h1>What are you looking for?</h1>
          {notSavedNote}
          {renderComposer(
            canFaces
              ? "Ask a question, describe a person, or add a photo of a face"
              : "Ask a question, or describe what's in a photo",
            "heroComposer"
          )}
          <ul className="k-start-kinds" aria-label="What one search covers">
            <li className="k-start-kind">
              <b>Documents</b>
              <span>Reports, statements, policies: a written answer with sources</span>
            </li>
            <li className="k-start-kind">
              <b>Photos</b>
              <span>Describe what is in the picture, and when it was taken</span>
            </li>
            {canFaces ? (
              <li className="k-start-kind">
                <button
                  type="button"
                  className="k-start-kind-button"
                  disabled={loading}
                  onClick={() => facePickerRef.current?.click()}
                >
                  <b>Faces</b>
                  <span>
                    Describe the person, or add a photo of their face
                  </span>
                </button>
              </li>
            ) : null}
            <li className="k-start-kind">
              <b>Video</b>
              <span>What was said, shown or written on screen, and when</span>
            </li>
          </ul>
          <div className="k-start-try">
            <div className="k-start-try-label">Try</div>
            {START_EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                className="k-start-try-row"
                disabled={loading}
                onClick={() => {
                  setQuery(example);
                  composerRef.current?.focus();
                }}
              >
                <Search size={14} aria-hidden="true" />
                {example}
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section className="conversationStage">
          <div className="messageFeed" ref={messageFeedRef}>
            {activePending ? (
              <p className="mutedText smallText" data-testid="conversation-loading">
                Loading conversation…
              </p>
            ) : null}
            {visibleMessages.map((message, index) => {
              const previous = index > 0 ? visibleMessages[index - 1] : null;
              const showDivider =
                !previous || localDayKey(previous.createdAt) !== localDayKey(message.createdAt);
              const tabbed = hasResultTabs(message) && !isNonAnswer(message);
              const answerNumber = answerNumbers.get(message.id) ?? 1;
              return (
                <Fragment key={message.id}>
                  {showDivider ? <DateDivider date={message.createdAt} /> : null}
                  <article
                    className={`messageBubble ${
                      message.role === "user" ? "userMessage" : "assistantMessage"
                    }${tabbed ? " resultMessage" : ""}`}
                  >
                    {message.role === "user" ? (
                      <>
                        {(message.facePhoto || message.withPhoto) && facePhotosRef.current.get(message.id) ? (
                          <FacePhotoThumb
                            photo={facePhotosRef.current.get(message.id) as File}
                            alt={`Face photo: ${message.facePhoto ?? message.withPhoto}`}
                          />
                        ) : (message.facePhoto || message.withPhoto) && message.photoRef ? (
                          <EvidenceImage
                            className="k-face-probe"
                            src={chatImageUrl(message.photoRef)}
                            alt={`Face photo: ${message.facePhoto ?? message.withPhoto}`}
                          />
                        ) : message.withPhoto ? (
                          <p className="k-face-probe-name">Face photo: {message.withPhoto}</p>
                        ) : null}
                        <p>{message.text}</p>
                      </>
                    ) : message.facePhoto ? (
                      renderFacePhotoResult(message)
                    ) : tabbed ? (
                      renderResult(message, answerNumber)
                    ) : (
                      renderAnswer(message, answerNumber)
                    )}
                    {message.role === "user" ? (
                      <MessageTimestamp createdAt={message.createdAt} />
                    ) : (
                      <AnswerMeta message={message} modelLabel={modelLabel} />
                    )}
                  </article>
                </Fragment>
              );
            })}
            {loading &&
            liveResult &&
            !feedMessages.some((m) => resultKey(m) === liveResult.key) ? (
              <article className="messageBubble assistantMessage resultMessage">
                <SearchResults
                  question={liveResult.text}
                  photos={splitResult(liveResult.sources).photos}
                  documents={splitResult(liveResult.sources).documents}
                  answer={null}
                  answerPending
                  showFaces={canFaces}
                  faces={faceResults[liveResult.key]}
                  {...(liveResult.withPhoto
                    ? { facesMatchedOn: "face" as const, onWantFaces: () => void runFacePhotoSearch(liveResult.key) }
                    : { onWantFaces: () => void runFaceSearch(liveResult.key, liveResult.text) })}
                  onOpenSources={(sources, title) => openSources(sources, title)}
                />
              </article>
            ) : null}
            <ThinkingIndicator
              active={loading}
              startedAt={thinkingStartedAt}
              stages={thinkingStages}
            />
          </div>
          {notSavedNote}
          {renderComposer(canFaces ? "Ask a follow-up, or add a photo of a face…" : "Ask a follow-up…", "bottomComposer")}
        </section>
      )}

      {error ? <p className="errorText">{error}</p> : null}

      {drawerOpen ? (
        <SourceDrawer
          title={drawerTitle}
          sources={drawerSources}
          answerText={drawerAnswerText}
          onClose={closeDrawer}
        />
      ) : null}
      <PromptPickerModal
        open={promptPickerOpen}
        onClose={() => setPromptPickerOpen(false)}
        onApply={(promptText) => setQuery(promptText)}
        initialPromptId={initialPromptId}
        composerText={query}
      />
    </div>
  );
}

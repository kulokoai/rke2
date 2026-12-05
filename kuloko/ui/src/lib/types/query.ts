import type { OutputFormat } from "@/types/dashboard";
import type { QueryFiltersInput } from "@/lib/query/advancedFilters";

// WP1a-4b: any catalog tag — the picker's options come from /api/models
// (role-filtered) and the gateway validates the tag server-side, so a
// closed union here would just drift from the admin-curated catalog.
export type ChatModel = string;
export type VectorStore = "general";

// One prior conversation turn, sent so the model can resolve follow-up
// references ("it", "that file", ...). Content is truncated client-side;
// Node-RED re-sanitizes and caps the total budget before prompting.
export interface ChatHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface QueryRequest {
  query: string;
  top_k?: number;
  chat_model?: ChatModel;
  vector_store?: VectorStore;
  output_format?: OutputFormat;
  history?: ChatHistoryTurn[];
  filters?: QueryFiltersInput;
}

export type SourceMediaKind =
  | "document_pdf"
  | "document_office"
  | "document_text"
  | "tabular"
  | "image"
  | "video"
  | "audio"
  | "unknown";

// WP1a-3: a source's classification, from its Qdrant collection (attached by
// kuloko-api at retrieval — the JSON response enriches each source, the SSE
// stream sends one leading {"type":"classification"} frame).
export interface SourceClassification {
  code: string;
  rank: number;
  display_label: string;
}

// Phase A / WPA-3: a source's governance freshness, computed server-side by
// the same read-time function the register uses. The reason sentence IS the
// score's explanation and is shown verbatim (D2: no opaque scoring).
export interface SourceFreshness {
  colour: "red" | "amber" | "green";
  reason: string;
}

// WP-C5: a label {key, label} (formerly a compartment), attached server-side ONLY when
// the viewer covers it (the covered_compartment_labels chip gate — same
// predicate as retrieval/enumeration). Absent means untagged OR not covered;
// the UI must never distinguish the two (D4).
export interface SourceCompartment {
  key: string;
  label: string;
}

export interface QuerySource {
  /** WP-AC2: the document's identity — links and keys use it. */
  source: string;
  documentId?: string;
  /** The name shown. WP-AC2: filled from the server's `display_name`. */
  displayName?: string;
  /** WP-AC2: the name people know, as kuloko-api sends it. */
  display_name?: string;
  mediaKind?: SourceMediaKind;
  mimeType?: string;
  byteSize?: number;
  indexedAt?: string;
  downloadable?: boolean;
  versionNumber?: number;
  isLatestVersion?: boolean;
  versionGroupKey?: string;
  classification?: SourceClassification;
  freshness?: SourceFreshness;
  // WP-AC4a: the labels the viewer holds (zero or more; absent when none).
  labels?: SourceCompartment[];
  // CHT-09: the passage this source contributed (~300 chars) and its page,
  // attached by kuloko-api from the points THIS caller retrieved — never a
  // separate lookup. page is null when ingestion recorded none.
  excerpt?: string;
  page?: number | null;
  /** A video: the second its excerpt (the moment that matched) starts at. */
  moment?: number;
  // WP-V3a: when a photo was taken — the camera's local clock (no zone
  // implied), who supplied it, and the uploader's camera/location label.
  // Present only for photos with a known capture time.
  capture?: SourceCapture;
}

export interface SourceCapture {
  /** Camera wall-clock time, "YYYY-MM-DDTHH:MM:SS" (no time zone). */
  local: string;
  source: "exif" | "operator";
  camera?: string;
}

// Image asset emitted alongside an answer when the model cited it via the
// [IMG-n] token grammar. See knowledge-repo/contracts/answer-image-envelope.md.
// `token` matches the integer inside the inline `[IMG-n]` marker so the
// renderer can substitute the correct asset at the correct position.
export interface AnswerImage {
  token: number;
  assetId: string;
  source: string;
  caption?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  parentDocumentId?: string | null;
  pageNumber?: number | null;
}

export interface QueryResponse {
  answer: string;
  model: string;
  sources?: QuerySource[];
  images?: AnswerImage[];
  output_format?: string;
}

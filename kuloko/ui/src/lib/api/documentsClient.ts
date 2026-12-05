export type DocumentStateValue =
  | "landed" | "rejected" | "queued" | "extracting" | "embedding"
  | "indexed" | "failed" | "archived";

export type MediaKindValue =
  | "document_pdf" | "document_office" | "document_text" | "tabular" | "code"
  | "image" | "video" | "audio" | "unknown";

export interface DocumentAttemptDto {
  id: string;
  attemptNumber: number;
  state: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  chunkCount: number | null;
  errorStage: string | null;
  errorMessage: string | null;
  triggeredBy: string | null;
}

export interface DocumentDto {
  id: string;
  contentHash: string;
  displayName: string;
  originalFilename: string | null;
  normalizedFilename: string | null;
  versionGroupKey: string | null;
  versionNumber: number;
  isLatestVersion: boolean;
  supersededById: string | null;
  byteSize: number;
  mimeType: string;
  fileExtension: string;
  mediaKind: MediaKindValue;
  state: DocumentStateValue;
  chunkCount: number;
  vectorSourceKey: string;
  errorStage: string | null;
  errorMessage: string | null;
  retryCount: number;
  uploadedById: string | null;
  landedAt: string;
  lastTransitionAt: string;
  indexedAt: string | null;
  archivedAt: string | null;
  updatedAt: string;
  attempts: DocumentAttemptDto[];
}

export interface DocumentListResponse {
  items: DocumentDto[];
  nextCursor: string | null;
  totalCount: number;
  counts: {
    total: number;
    byState: Record<string, number>;
    byMediaKind: Record<string, number>;
  };
}

export interface ListDocumentsClientParams {
  state?: DocumentStateValue | "all";
  mediaKind?: MediaKindValue | "all";
  search?: string;
  includeArchived?: boolean;
  cursor?: string | null;
  limit?: number;
}

export async function listDocumentsClient(params: ListDocumentsClientParams = {}): Promise<DocumentListResponse> {
  const search = new URLSearchParams();
  if (params.state) search.set("state", params.state);
  if (params.mediaKind) search.set("mediaKind", params.mediaKind);
  if (params.search) search.set("search", params.search);
  if (params.includeArchived) search.set("includeArchived", "true");
  if (params.cursor) search.set("cursor", params.cursor);
  if (params.limit) search.set("limit", String(params.limit));

  const res = await fetch(`/api/documents?${search.toString()}`, { cache: "no-store" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Failed to list documents (${res.status}): ${text}`);
  }
  return (await res.json()) as DocumentListResponse;
}

export async function reindexDocumentClient(id: string): Promise<void> {
  const res = await fetch(`/api/documents/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "reindex" })
  });
  if (!res.ok) throw new Error(`Failed to reindex (${res.status})`);
}

export async function archiveDocumentClient(id: string): Promise<void> {
  const res = await fetch(`/api/documents/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "archive" })
  });
  if (!res.ok) throw new Error(`Failed to archive (${res.status})`);
}

export async function unarchiveDocumentClient(id: string): Promise<void> {
  const res = await fetch(`/api/documents/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "unarchive" })
  });
  if (!res.ok) throw new Error(`Failed to unarchive (${res.status})`);
}

export interface QdrantStatusResponse {
  ok: boolean;
  reason?: string;
  recordedChunkCount: number;
  groundTruthCount: number | null;
  drift: number | null;
  vectorSourceKey?: string;
  collection?: string;
}

export interface DuplicateDocumentInstanceDto {
  id: string;
  contentHash: string;
  displayName: string;
  originalFilename: string | null;
  normalizedFilename: string | null;
  versionGroupKey: string | null;
  versionNumber: number;
  isLatestVersion: boolean;
  supersededById: string | null;
  byteSize: number;
  mimeType: string;
  mediaKind: MediaKindValue;
  state: DocumentStateValue;
  chunkCount: number;
  vectorSourceKey: string;
  landedAt: string;
  indexedAt: string | null;
  archivedAt: string | null;
  updatedAt: string;
}

export interface DuplicateDocumentsResponse {
  filename: string;
  normalizedFilename: string;
  versionGroupKey: string;
  count: number;
  items: DuplicateDocumentInstanceDto[];
}

export function documentDownloadUrl(id: string): string {
  return `/api/documents/${encodeURIComponent(id)}/download`;
}

// WP-V3a: a photo shown in place (results thumbnails, source rows). kuloko-api
// serves `GET /api/documents/{filename}?inline=1` inside the same gate as the
// download — clearance 403, compartment 404 identical to not-found, audited —
// and only for real PNG/JPEG bytes; anything else stays an attachment. (The
// old `/{id}/download?inline=1` shape belonged to the retired Next.js route
// and never existed on kuloko-api.)
export function documentInlineUrl(filename: string): string {
  return `/api/documents/${encodeURIComponent(filename)}?inline=1`;
}

/**
 * WP-OR1: the picture a result shows — a photo's preview, or with `at`
 * (seconds) a video's still for that moment. Same gate as the download; a
 * document ingested before WP-OR1 is served from its original instead. The
 * appliance may not keep originals (setting "Keep original files"), so every
 * thumbnail goes through here rather than the original.
 */
export function documentPreviewUrl(filename: string, at?: number | null): string {
  const base = `/api/documents/${encodeURIComponent(filename)}/preview`;
  return typeof at === "number" && Number.isFinite(at) ? `${base}?at=${Math.max(0, at)}` : base;
}

/** WP-OR1: where a document's original lives (GET /api/documents/{name}/origin). */
export interface DocumentOrigin {
  name: string;
  display_name: string;
  /** False: ingested before WP-OR1, nothing was recorded. */
  recorded: boolean;
  location: string | null;
  location_kind: "local" | "network" | "typed" | "none";
  sha256: string | null;
  size_bytes: number | null;
  original_kept?: boolean;
  /** The appliance still holds the original: Download works. */
  on_appliance: boolean;
}

export function documentOriginPath(filename: string): string {
  return `/api/documents/${encodeURIComponent(filename)}/origin`;
}

/** Photos kuloko-api will serve inline (mirrors documents.py _INLINE_IMAGES). */
export function isInlinePhoto(filename: string): boolean {
  return /\.(png|jpe?g)$/i.test(filename);
}

export async function getQdrantStatusClient(id: string): Promise<QdrantStatusResponse> {
  const res = await fetch(`/api/documents/${id}/qdrant-status`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to query Qdrant status (${res.status})`);
  return (await res.json()) as QdrantStatusResponse;
}

export async function getDuplicateDocumentsClient(id: string): Promise<DuplicateDocumentsResponse> {
  const res = await fetch(`/api/documents/${id}/duplicates`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to list same-name documents (${res.status})`);
  return (await res.json()) as DuplicateDocumentsResponse;
}

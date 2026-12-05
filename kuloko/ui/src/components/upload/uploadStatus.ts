export type PipelineEvent = {
  // Per-document event number (AC1-η). The watermarks below (sinceId,
  // lastEventId) hold these numbers; every comparison is within one document.
  seq: number;
  stage: string;
  chunk_count: number | null;
};

export type PipelineUploadStatus = "processing" | "indexed" | "no-content" | "failed";

/** Follow the newest stage, including retries after an attempt failed. */
export function resolveUploadStatus(
  events: PipelineEvent[],
  sinceId: number,
  lastEventId = sinceId,
): { status: PipelineUploadStatus; message?: string; lastEventId: number } | undefined {
  const stages = ["queued", "extracting", "embedding", "indexed", "no_content", "failed"];
  const latest = events.reduce<PipelineEvent | undefined>(
    (best, event) =>
      event.seq > Math.max(sinceId, lastEventId) &&
      stages.includes(event.stage) && (!best || event.seq > best.seq) ? event : best,
    undefined,
  );
  if (!latest) return;
  const base = { lastEventId: latest.seq };
  if (latest.stage === "indexed") {
    return { ...base, status: "indexed",
      message: `Indexed — ${latest.chunk_count ?? 0} chunks, searchable` };
  }
  if (latest.stage === "no_content") {
    return { ...base, status: "no-content" };
  }
  if (latest.stage === "failed") {
    return { ...base, status: "failed",
      message: "Ingestion failed — the pipeline could not process this document. See the pipeline events below." };
  }
  return { ...base, status: "processing", message: `Processing — ${latest.stage}` };
}

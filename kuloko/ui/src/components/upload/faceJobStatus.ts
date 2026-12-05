/**
 * Face import, followed per photo from start to end.
 *
 * The appliance answers GET /api/faces/jobs?ids=… for the caller's OWN jobs:
 * waiting · retrying · processing · indexed {faces} · no-face {message} ·
 * failed {message} · unknown. "unknown" (pruned, never existed, or someone
 * else's — deliberately indistinguishable) leaves the row as it was.
 */

export type FaceJob =
  | { state: "waiting" | "retrying" | "processing" | "unknown" }
  | { state: "indexed"; faces: number }
  | { state: "no-face" | "failed"; message: string };

export type FaceRowState = {
  status: "queued" | "processing" | "indexed" | "no-content" | "failed";
  message: string;
};

export const FACE_COPYING = "Copying to the appliance…";
export const FACE_WAITING = "Waiting on the appliance";

/** The row a job state maps to, or null to leave the row unchanged. */
export function faceRowFromJob(job: FaceJob | undefined): FaceRowState | null {
  if (!job) return null;
  switch (job.state) {
    case "waiting":
      return { status: "queued", message: FACE_WAITING };
    case "retrying":
      return { status: "queued", message: "Waiting to retry on the appliance" };
    case "processing":
      return { status: "processing", message: "Finding faces and describing them…" };
    case "indexed":
      return {
        status: "indexed",
        message: `Indexed · ${job.faces} face${job.faces === 1 ? "" : "s"} · searchable in Faces`,
      };
    case "no-face":
      return { status: "no-content", message: "No face found — not added to face search" };
    case "failed":
      return { status: "failed", message: `Couldn't be indexed — ${job.message}` };
    default:
      return null;
  }
}

/** Face rows that still need following. */
export function isFaceInFlight(status: string): boolean {
  return status === "uploading" || status === "queued" || status === "processing";
}

/** "7 photos: 3 indexed · 1 no face · 2 waiting · 1 finding faces". Counts only rows on screen. */
export function faceBatchSummary(statuses: string[]): string {
  const n = (s: string) => statuses.filter((x) => x === s).length;
  const parts = [
    n("indexed") ? `${n("indexed")} indexed` : null,
    n("no-content") ? `${n("no-content")} no face` : null,
    n("failed") + n("error") ? `${n("failed") + n("error")} not indexed` : null,
    n("processing") ? `${n("processing")} finding faces` : null,
    n("queued") ? `${n("queued")} waiting` : null,
    n("uploading") ? `${n("uploading")} copying` : null,
  ].filter(Boolean);
  const total = statuses.length;
  return `${total} photo${total === 1 ? "" : "s"}: ${parts.join(" · ")}`;
}

/**
 * UI gap audit (DOC area) — the Documents screen's plain-language copy and
 * the small formatting helpers its notices share. Display only: nothing here
 * decides what a user may see or do.
 */

/** DOC-18: a refusal's detail as a sentence. FastAPI validation errors (422)
 *  arrive as an ARRAY of {loc, msg}; String() of that rendered
 *  "[object Object]". A string detail is returned verbatim — the server's
 *  refusal wording is never re-worded here. */
export function formatApiDetail(detail: unknown, fallback = ""): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    const parts = detail.map((d) => {
      if (d && typeof d === "object") {
        const item = d as { loc?: unknown; msg?: unknown };
        const loc = Array.isArray(item.loc)
          ? item.loc.filter((p) => p !== "body" && typeof p !== "number").join(".")
          : "";
        const field = loc ? FIELD_LABELS[loc] ?? loc.replace(/_/g, " ") : "";
        const msg = typeof item.msg === "string" ? item.msg.replace(/^Value error, /, "") : "invalid value";
        return field ? `${field}: ${msg}` : msg;
      }
      return String(d);
    });
    return parts.join("; ") || fallback;
  }
  if (detail && typeof detail === "object") {
    const item = detail as { msg?: unknown; message?: unknown };
    if (typeof item.msg === "string") return item.msg;
    if (typeof item.message === "string") return item.message;
    try {
      return JSON.stringify(detail);
    } catch {
      return fallback || "Request failed";
    }
  }
  if (detail == null) return fallback;
  return String(detail);
}

const FIELD_LABELS: Record<string, string> = {
  review_interval_days: "Review interval (days)",
  review_date: "Last reviewed on",
  expiry_date: "Expiry date",
  department: "Department",
  source_system: "Source system",
  tags: "Tags",
  owner_user_id: "Owner",
  reason: "Reason"
};

/** DOC-18: the server's own limits (backend governance.py / legal_holds),
 *  mirrored onto the inputs so most mistakes never reach a 422. */
export const GOV_LIMITS = {
  maxIntervalDays: 3650,
  maxText: 128,
  maxTags: 32,
  maxTagLen: 64,
  maxHoldReason: 1000
} as const;

/** DOC-23: pipeline stage names as people say them. Unknown stages show as
 *  they are rather than being guessed at. */
export function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage;
}
const STAGE_LABELS: Record<string, string> = {
  queued: "Queued",
  extracting: "Extracting text",
  embedding: "Making searchable",
  indexed: "Indexed (searchable)",
  no_content: "No extractable text",
  failed: "Failed"
};

/** DOC-03: why a document needs attention, from the kind the API reports. */
export function failureReason(kind: string | undefined): string {
  switch (kind) {
    case "extract_failed":
      return "Text could not be extracted. The file may be password-protected or damaged, or extraction timed out. Retry once; if it fails again, get an unlocked or re-saved copy.";
    case "upsert_failed":
      return "Text was extracted but could not be saved to the search index. This is usually temporary — Retry.";
    case "stalled":
      return "Processing stopped part-way and did not finish. This is usually temporary (for example during a mode switch) — Retry.";
    default:
      return "The pipeline could not finish processing this document. Retry; if it fails again, ask your administrator.";
  }
}

/** DOC-13: one line per register status. The no-content line reuses the
 *  locked wording passed in by the caller, never a paraphrase of it. */
export function statusLegend(noContentWording: string): Array<[string, string]> {
  return [
    ["indexed", "Searchable: its text is in the index and can be used in answers."],
    ["processing", "Still going through the pipeline. It is not searchable yet."],
    ["attention", "Processing failed or stopped. Not searchable; open Details for the reason, or Retry."],
    ["no content", noContentWording],
    ["no-vectors", "Known to the appliance but nothing is in the search index and no processing is recorded — usually an older file. Not searchable."]
  ];
}

/** DOC-13: what the freshness colours mean (backend governance.py rules). */
export const FRESHNESS_LEGEND: Array<[string, string]> = [
  ["green", "Current: reviewed and not yet due for its next review, or valid until an expiry date more than 30 days away."],
  ["amber", "Needs a look: never reviewed, reviewed with no review interval set, review overdue, or expiring within 30 days. New documents start Amber on purpose."],
  ["red", "Past its expiry date, or long overdue for review (more than twice its review interval since the last review)."]
];

/** Short date for table cells; the full timestamp goes in a tooltip. */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Today as YYYY-MM-DD in the viewer's time zone (date inputs' max). */
export function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

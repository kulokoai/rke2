/**
 * Advanced query filters — shared, client-safe parsing.
 *
 * The composer sends raw user input (comma-separated term strings + ISO date
 * strings). kuloko-api re-parses with the same functions, resolves date ranges
 * against document_classifications (clearance + compartment gated), and
 * forwards a normalized `filters` object on the /query-classified handoff.
 * Term matching contract (documented in the UI tooltips):
 *  - Terms are separated by commas; whitespace around each term is trimmed
 *    (spaces immediately after a comma are ignored).
 *  - A multi-word entry before a comma is ONE term and must match as an
 *    exact (contiguous) phrase.
 *  - Matching is case-insensitive substring matching.
 *  - Multiple terms are OR'd: a file/passage qualifies when it matches ANY
 *    listed term.
 */

export interface QueryFiltersInput {
  /** Raw comma-separated filename terms, e.g. "invoice, q4 report". */
  filenames?: string;
  /** Raw comma-separated content terms the passages must contain. */
  contents?: string;
  /** ISO dates (yyyy-mm-dd), inclusive. */
  created_from?: string;
  created_to?: string;
  modified_from?: string;
  modified_to?: string;
  ingested_from?: string;
  ingested_to?: string;
  /**
   * WP-V3a: photo capture time on the camera's own clock — a day
   * (yyyy-mm-dd) or a minute (yyyy-mm-ddThh:mm, the datetime-local shape).
   * Only photos with a recorded capture time can match.
   */
  captured_from?: string;
  captured_to?: string;
}

/** Normalized shape forwarded to Node-RED / applied to retrieved points. */
export interface UpstreamQueryFilters {
  filename_terms?: string[];
  content_terms?: string[];
  /** Source basenames allowed by the date-range filters (gateway-resolved). */
  allowed_sources?: string[];
}

export const MAX_FILTER_TERMS = 20;
export const MAX_TERM_LENGTH = 64;

/**
 * "invoice,  Q4 Report , ,foo" -> ["invoice", "q4 report", "foo"]
 * Lowercased, inner whitespace collapsed, deduped, capped.
 */
export function parseTermList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const piece of raw.split(",")) {
    const term = piece.trim().replace(/\s+/g, " ").toLowerCase().slice(0, MAX_TERM_LENGTH);
    if (!term || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
    if (terms.length >= MAX_FILTER_TERMS) break;
  }
  return terms;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Start-of-day for `from`, end-of-day for `to`; null for absent/invalid input. */
export function parseDateBoundary(raw: string | null | undefined, boundary: "from" | "to"): Date | null {
  const value = (raw || "").trim();
  if (!ISO_DAY.test(value)) return null;
  const date = new Date(`${value}T${boundary === "from" ? "00:00:00.000" : "23:59:59.999"}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export interface DateRange {
  from: Date | null;
  to: Date | null;
}

export function parseDateRange(
  input: QueryFiltersInput,
  prefix: "created" | "modified" | "ingested"
): DateRange | null {
  const from = parseDateBoundary(input[`${prefix}_from`], "from");
  const to = parseDateBoundary(input[`${prefix}_to`], "to");
  if (!from && !to) return null;
  return { from, to };
}

const ISO_LOCAL_MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** WP-V3a: a capture-time boundary as typed — a day or a local minute. Mirrors
 *  kuloko-api's parse_local_boundary; the server decides, this is for UI state. */
export function isCaptureBoundary(raw: string | null | undefined): boolean {
  const value = (raw || "").trim();
  return ISO_DAY.test(value) || ISO_LOCAL_MINUTE.test(value);
}

export function hasAnyFilterInput(input: QueryFiltersInput | null | undefined): boolean {
  if (!input) return false;
  return (
    parseTermList(input.filenames).length > 0 ||
    parseTermList(input.contents).length > 0 ||
    parseDateRange(input, "created") != null ||
    parseDateRange(input, "modified") != null ||
    parseDateRange(input, "ingested") != null ||
    isCaptureBoundary(input.captured_from) ||
    isCaptureBoundary(input.captured_to)
  );
}

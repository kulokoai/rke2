import type { QueryFiltersInput } from "@/lib/query/advancedFilters";
import { DEFAULT_TOP_K } from "@/lib/query/topKConfig";

/**
 * CHT-10: the search settings an answer ran with, as one muted line under it
 * ("Searched with 2 filters · 8 passages"). Shown only when something was not
 * the default, so a narrowed search can never pass for a definitive "nothing
 * exists". Describes the user's OWN request — never what was filtered out.
 */
export function countRequestFilters(filters: QueryFiltersInput | undefined): number {
  if (!filters) return 0;
  let count = 0;
  if (filters.filenames?.trim()) count += 1;
  if (filters.contents?.trim()) count += 1;
  if (filters.created_from || filters.created_to) count += 1;
  if (filters.modified_from || filters.modified_to) count += 1;
  if (filters.ingested_from || filters.ingested_to) count += 1;
  if (filters.captured_from || filters.captured_to) count += 1;
  return count;
}

/** Hover detail: exactly what was typed into each filter. */
export function describeRequestFilters(filters: QueryFiltersInput | undefined): string {
  if (!filters) return "";
  const range = (label: string, from?: string, to?: string) =>
    from || to ? `${label} ${from ?? "…"} to ${to ?? "…"}` : null;
  return [
    filters.filenames?.trim() ? `File name contains "${filters.filenames.trim()}"` : null,
    filters.contents?.trim() ? `Text contains "${filters.contents.trim()}"` : null,
    range("Created", filters.created_from, filters.created_to),
    range("Modified", filters.modified_from, filters.modified_to),
    range("Added to Kuloko", filters.ingested_from, filters.ingested_to),
    range("Photo taken", filters.captured_from?.replace("T", " "),
      filters.captured_to?.replace("T", " "))
  ]
    .filter(Boolean)
    .join("; ");
}

export function describeAnswerSettings(settings: {
  filters?: QueryFiltersInput;
  topK?: number;
}): string | null {
  const parts: string[] = [];
  const n = countRequestFilters(settings.filters);
  if (n > 0) parts.push(`Searched with ${n} filter${n === 1 ? "" : "s"}`);
  if (typeof settings.topK === "number" && settings.topK !== DEFAULT_TOP_K) {
    parts.push(`${settings.topK} passage${settings.topK === 1 ? "" : "s"}`);
  }
  return parts.length ? parts.join(" · ") : null;
}

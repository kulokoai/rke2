import type { QuerySource, SourceMediaKind } from "@/lib/types/query";

export interface SourceGroup {
  kind: SourceMediaKind | "unknown";
  label: string;
  icon: string;
  sources: QuerySource[];
}

interface KindMeta {
  label: string;
  icon: string;
  order: number;
}

const KIND_META: Record<SourceMediaKind, KindMeta> = {
  document_pdf:    { label: "PDFs",          icon: "📄", order: 1 },
  document_office: { label: "Office docs",   icon: "📑", order: 2 },
  document_text:   { label: "Text documents", icon: "📝", order: 3 },
  tabular:         { label: "Spreadsheets",  icon: "📊", order: 4 },
  image:           { label: "Images",        icon: "🖼️", order: 5 },
  video:           { label: "Videos",        icon: "🎞️", order: 6 },
  audio:           { label: "Audio",         icon: "🎧", order: 7 },
  unknown:         { label: "Other",         icon: "📦", order: 8 }
};

const UNKNOWN_META = KIND_META.unknown;

export function mediaKindLabel(kind: SourceMediaKind | string | undefined): string {
  if (!kind) return UNKNOWN_META.label;
  return (KIND_META as Record<string, KindMeta>)[kind]?.label ?? UNKNOWN_META.label;
}

export function mediaKindIcon(kind: SourceMediaKind | string | undefined): string {
  if (!kind) return UNKNOWN_META.icon;
  return (KIND_META as Record<string, KindMeta>)[kind]?.icon ?? UNKNOWN_META.icon;
}

/**
 * WP-AC2: stamp the name people know onto a source. `source` stays the
 * identity (links, keys, downloads); `displayName` is what every list shows.
 * The server's `display_name` (on the source, or the retrieval frame's
 * `display_names` map) wins over anything older on the record.
 */
export function withDisplayName<T extends QuerySource>(
  source: T,
  names?: Record<string, string> | null
): T {
  if (!source || !source.source) return source;
  const name = source.display_name || names?.[source.source];
  if (!name || name === source.displayName) return source;
  return { ...source, displayName: name };
}

/**
 * De-duplicate citations by the underlying source key. Multi-chunk hits on
 * the same source are collapsed to a single entry, preferring the richest
 * (most-enriched) record so the drawer still has all metadata.
 */
export function dedupeSources(sources: QuerySource[] | undefined): QuerySource[] {
  if (!sources?.length) return [];
  const byKey = new Map<string, QuerySource>();
  for (const source of sources) {
    const key = source.documentId ?? source.source;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, source);
      continue;
    }
    // Keep the richest record as the base, but NEVER let the winner drop
    // the classification/freshness/compartment stamps a duplicate carries —
    // those are the security and staleness trust signals (WP1a-3 / WPA-3 /
    // WP-C5); losing them to a metadata-richer duplicate silently
    // un-badges the citation.
    const winner =
      enrichmentScore(source) > enrichmentScore(existing) ? source : existing;
    const loser = winner === source ? existing : source;
    byKey.set(key, {
      ...winner,
      classification: winner.classification ?? loser.classification,
      freshness: winner.freshness ?? loser.freshness,
      labels: winner.labels ?? loser.labels,
      // CHT-09: the passage a reader checks the answer against.
      excerpt: winner.excerpt ?? loser.excerpt,
      page: winner.page ?? loser.page,
      capture: winner.capture ?? loser.capture,
      // WP-AC2: the shown name is never lost to a richer duplicate either.
      displayName: winner.displayName ?? loser.displayName
    });
  }
  return Array.from(byKey.values());
}

function enrichmentScore(source: QuerySource): number {
  let score = 0;
  if (source.documentId) score += 4;
  if (source.indexedAt) score += 2;
  if (source.byteSize) score += 1;
  if (source.displayName) score += 1;
  return score;
}

/**
 * Group de-duplicated sources by mediaKind, returning groups in a stable
 * display order. Always returns at least one group when input is non-empty.
 */
export function groupSourcesByKind(sources: QuerySource[] | undefined): SourceGroup[] {
  const unique = dedupeSources(sources);
  if (unique.length === 0) return [];

  const bucketMap = new Map<SourceMediaKind | "unknown", QuerySource[]>();
  for (const source of unique) {
    const key = (source.mediaKind ?? "unknown") as SourceMediaKind | "unknown";
    const bucket = bucketMap.get(key) ?? [];
    bucket.push(source);
    bucketMap.set(key, bucket);
  }

  return Array.from(bucketMap.entries())
    .map(([kind, bucket]) => {
      const meta = (KIND_META as Record<string, KindMeta>)[kind] ?? UNKNOWN_META;
      return {
        kind,
        label: meta.label,
        icon: meta.icon,
        sources: bucket.sort((a, b) =>
          (a.displayName ?? a.source).localeCompare(b.displayName ?? b.source)
        )
      } satisfies SourceGroup;
    })
    .sort((a, b) => {
      const orderA = (KIND_META as Record<string, KindMeta>)[a.kind]?.order ?? UNKNOWN_META.order;
      const orderB = (KIND_META as Record<string, KindMeta>)[b.kind]?.order ?? UNKNOWN_META.order;
      return orderA - orderB;
    });
}

export function uniqueSourceCount(sources: QuerySource[] | undefined): number {
  return dedupeSources(sources).length;
}

/** The identity dedupeSources collapses on — one per drawer row. */
export function sourceKey(source: QuerySource): string {
  return source.documentId ?? source.source;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NOT_FOUND_ANSWER = /^\s*(not found in (the )?provided context|no matching documents)\b/i;

/** The answer says the documents did not answer the question. */
export function isNotFoundAnswer(answerText: string | undefined): boolean {
  return !!answerText && NOT_FOUND_ANSWER.test(answerText);
}

/** A "not found" answer without its trailing "Sources:" line, which names
 *  documents that were searched, not used. Other answers are unchanged. */
export function answerForDisplay(answerText: string): string {
  if (!isNotFoundAnswer(answerText)) return answerText;
  return answerText.replace(/\n\s*Sources?:[^\n]*\s*$/i, "").trimEnd();
}

/**
 * UI-07: which sources the answer itself names (its "Sources: …" line, or a
 * file name in the prose). Matched on whole file names only, so "a.pdf" is
 * not found inside "data.pdf". An answer that names none marks none — this
 * never claims more than the text shows.
 */
export function citedSourceKeys(
  sources: QuerySource[] | undefined,
  answerText: string | undefined
): Set<string> {
  const cited = new Set<string>();
  // "Not found" still ends with a Sources line naming what was searched:
  // nothing was used, so nothing is named in the answer.
  if (!answerText || isNotFoundAnswer(answerText)) return cited;
  for (const source of dedupeSources(sources)) {
    const names = [source.source, source.displayName]
      .filter((n): n is string => typeof n === "string" && n.trim().length >= 3)
      .map((n) => n.trim().split(/[\\/]/).pop() as string);
    const named = names.some((name) =>
      new RegExp(`(?<![\\w.-])${escapeRegExp(name)}(?![\\w-])`, "i").test(answerText)
    );
    if (named) cited.add(sourceKey(source));
  }
  return cited;
}

export function formatByteSize(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const rounded = value >= 10 || unitIdx === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unitIdx]}`;
}

export function formatIndexedAt(indexedAt: string | undefined): string | null {
  if (!indexedAt) return null;
  const date = new Date(indexedAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

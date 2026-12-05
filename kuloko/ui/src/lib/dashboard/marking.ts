import { dedupeSources } from "@/lib/chat/sources";
import type { QuerySource, SourceClassification } from "@/lib/types/query";

/**
 * WFL-02: the classification marking for a generated dashboard.
 *
 * Computed ONLY from the sources already delivered to this viewer in the
 * answer that produced the dashboard — nothing is fetched or inferred. It is
 * the highest rung among them, and only when EVERY source carries one: a
 * source with no recorded classification could be the highest, so a partial
 * set would risk a marking lower than the content. In that case, or when no
 * sources were recorded at all, the caller shows the "not recorded — treat
 * as your clearance" line instead. Never a lower marking than the data.
 */
export function dashboardMarking(sources: QuerySource[] | undefined): SourceClassification | null {
  const unique = dedupeSources(sources);
  if (unique.length === 0) return null;
  let top: SourceClassification | null = null;
  for (const s of unique) {
    if (!s.classification) return null;
    if (!top || s.classification.rank > top.rank) top = s.classification;
  }
  return top;
}

export const MARKING_NOT_RECORDED = "Classification not recorded — treat as your clearance";

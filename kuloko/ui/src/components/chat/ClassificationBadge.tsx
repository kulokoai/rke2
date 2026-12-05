"use client";

import { clearanceChipClass } from "@/lib/chips";
import type { SourceClassification } from "@/lib/types/query";
import { useTerms } from "@/lib/terms";

// WP1a-3: classification badge on every citation. Phase 1b: rendered with
// the SHARED clearance chip ladder (ui/src/lib/chips.ts) so classification
// reads identically here and on the Users/Groups/Documents screens —
// same rank -> slate/blue/gold/red progression, same size and prominence
// as before, same aria/title, same rank clamping. Security-relevant
// display: the badge appears on every classified citation, always.
// (Moved out of KulokoChatShell in WP-F1P so photo results share it.)
export function ClassificationBadge({ classification }: { classification: SourceClassification }) {
  const w = useTerms();
  const clampedRank = Math.min(Math.max(classification.rank, 0), 3);
  return (
    <span
      className={clearanceChipClass(clampedRank)}
      aria-label={`${w.sens}: ${classification.display_label}`}
      title={`${w.sens}: ${classification.display_label}`}
      style={{ whiteSpace: "nowrap" }}
    >
      {classification.display_label}
    </span>
  );
}

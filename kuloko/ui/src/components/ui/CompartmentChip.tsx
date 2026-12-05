import type { SourceCompartment } from "@/lib/types/query";

/** WP-C5 — THE label chip, the ONLY renderer for label (formerly
 * compartment) names on read surfaces (citations, document register,
 * governance register).
 *
 * Coverage is decided SERVER-SIDE by the one chip gate
 * (compartments.covered_compartment_labels): the `labels` field is present
 * on a row/citation only when the viewer holds at least one of them, and it
 * lists only the labels the viewer holds. This component therefore renders
 * whatever it is given and renders NOTHING when the field is absent or
 * empty — no placeholder, no "labelled" marker, no count (D4). Do not add
 * any client-side coverage logic here; the UI never has the information to
 * leak.
 *
 * Locked chip grammar (C5-β): same .k-chip family as the clearance ladder;
 * k-chip-navy is the family colour unused by clearance (slate/blue/gold/red)
 * and freshness (red/amber). Label-driven — shows the label's current human
 * name (C3 relabel reflected live), never the slug.
 *
 * WP-AC4a: a document carries zero or more labels, so this takes a LIST and
 * renders one chip per label, in the order given. */
export function CompartmentChip({
  labels
}: {
  labels: SourceCompartment[] | null | undefined;
}) {
  if (!labels || labels.length === 0) return null;
  return (
    <span
      className="k-label-chips"
      style={{ display: "inline-flex", flexWrap: "wrap", gap: 4, verticalAlign: "middle" }}
    >
      {labels.map((l) => (
        <span
          key={l.key}
          className="k-chip k-chip-navy"
          aria-label={`Label: ${l.label}`}
          title={`Label: ${l.label}`}
          style={{ whiteSpace: "nowrap" }}
        >
          {l.label}
        </span>
      ))}
    </span>
  );
}

/** WP-AC4a: the same chips under the name the screens now use. */
export const LabelChips = CompartmentChip;

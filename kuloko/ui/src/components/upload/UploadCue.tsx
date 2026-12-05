import { CompartmentChip } from "@/components/ui/CompartmentChip";

/** WP-C5.1 (C5.1-α): the post-upload label cue — present in the upload
 * response ONLY when this actor assigned labels (an echo of their own
 * action, so never new information); `member` is the server's answer from
 * the C1 coverage resolver, never computed client-side.
 *
 * WP-UX1 (UX1-γ): the cue now also fires on INHERITED labels — a re-upload
 * that kept the document's existing labels (`inherited: true`). The server
 * names them ONLY when the actor is entitled to the names (the C2-β
 * predicate). When they are not entitled, the server sends NO decoration at
 * all — a "you can't see this" cue would itself be a filename-probe oracle
 * (Mub 2026-08-02), so that case is byte-identical to a fresh upload and
 * this component never renders anything for it.
 *
 * WP-AC4a: a document carries zero or more labels, so the cue names a LIST.
 * `member` is true only when the uploader holds EVERY label, i.e. the
 * document will appear in their own register. */
export type UploadCueData = {
  labels: { key: string; label: string }[];
  member: boolean;
  inherited?: boolean;
};

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Renders the visibility-accurate cue line for a labelled upload.
 * Names ONLY labels the actor was entitled to assign (chips = the locked
 * C5-β grammar). The not-a-member sentence is the WP-C3 finding fix:
 * managing ≠ membership, named at the moment it bites. No cue data (a fresh
 * unlabelled upload, OR non-entitled inherited labels) renders NOTHING —
 * both are the D8/D4 path, untouched and indistinguishable. */
export function UploadCue({ cue }: { cue?: UploadCueData | null }) {
  if (!cue) return null;
  if (!Array.isArray(cue.labels) || cue.labels.length === 0) return null;
  const names = joinNames(cue.labels.map((l) => l.label));
  const holders = cue.labels.length > 1 ? `people who hold all of ${names}` : `members of ${names}`;
  return (
    <span style={{ marginLeft: 6 }}>
      — {cue.inherited ? "kept its existing tag" : "tagged to"}{" "}
      <CompartmentChip labels={cue.labels} />{" "}
      <span className="mutedText">
        {cue.member
          ? `Visible only to ${holders}; it will appear in your document register.`
          : `This document is ${cue.inherited ? "still" : "now"} visible only to ${holders}. ${cue.labels.length > 1 ? "You do not hold all of them" : "You are not a member"}, so it will not appear in your own register.`}
      </span>
    </span>
  );
}

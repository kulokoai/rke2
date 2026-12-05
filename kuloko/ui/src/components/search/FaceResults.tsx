"use client";

/**
 * Face results (lib/search/liveFaceSearch.ts), in the Faces tab (WP-S4: the
 * search's words against the AI-written descriptions of faces) and under a
 * face photo dropped, pasted or chosen on the search screen (WP-F1F: that
 * face against the faces on file).
 *
 *   - It says what it matched on: descriptions written by a model, or the
 *     faces themselves (the appliance's face model). Either can be wrong.
 *   - Every result is a candidate, never an identification (proposed locked
 *     wording, wireframe addendum rev 2).
 *   - A name taken from a file name is a label, never an identity.
 *   - No score: a similarity is not a probability.
 *   - Chips below the picture, never on it. A refused picture shows nothing
 *     (D4). The viewer has no Download: the face store is not a document.
 *   - Official mugshots and unknown faces found in other uploads are shown
 *     apart, mugshots first, each under its own heading (2026-11-06).
 */

import { useState } from "react";
import { UserRound } from "lucide-react";

import { EvidenceImage } from "@/components/media/EvidenceImage";
import { EvidenceLightbox, type EvidenceItem } from "@/components/media/EvidenceLightbox";
import { isMugshot, mugshotsFirst, type FaceMatch } from "@/lib/search/liveFaceSearch";

export type FaceTabState =
  | { status: "loading" }
  | { status: "done"; matches: FaceMatch[] }
  | { status: "failed"; message?: string };

export const FACE_MATCH_NOTE =
  "Matched on AI-written descriptions of faces, not on the faces themselves.";
export const FACE_PHOTO_NOTE =
  "Matched on the face in your photo, by the appliance's face model.";
export const FACE_NAME_NOTE =
  "Matched on the name in the printed record on the photo, read by OCR. A printed name can be misread.";
export const FACE_LEAD_NOTE =
  "Candidates, not identifications. A candidate is an investigative lead only — never grounds for arrest, search or charge on its own.";
export const FACE_RECORD_NOTE = "Your face searches are recorded under your name.";

function fileName(source: string): string {
  return source.split(/[\\/]/).pop() ?? source;
}

const GROUP_TITLE = { mugshot: "Official mugshots", unknown: "Unknown faces" } as const;
const GROUP_NOTE = {
  mugshot: "Uploaded as official mugshots, with the record printed on them.",
  unknown: "Found in other uploads (photos and videos). No name is known."
} as const;

function FaceCard({
  match,
  matchedOn,
  onOpen
}: {
  match: FaceMatch;
  matchedOn: "description" | "face";
  onOpen: () => void;
}) {
  const file = match.display_name || fileName(match.source);
  return (
    <li className="k-face-card">
      <button
        type="button"
        className="k-face-photo"
        onClick={onOpen}
        aria-label={`View the photo ${file}`}
      >
        <UserRound className="photoTilePlaceholder" size={22} aria-hidden="true" />
        <EvidenceImage className="photoTileImage" src={match.image_url} alt={`Face from ${file}`} />
      </button>
      <div className="k-face-meta">
        {match.classification ? (
          <span className="k-chip k-face-class">{match.classification}</span>
        ) : null}
        {match.tombstone ? (
          <p className="k-face-description">{match.tombstone}</p>
        ) : match.name ? (
          <div className="k-face-label">
            Reference label (from file name) · unverified: {match.name}
          </div>
        ) : null}
        <p className="k-face-description" title={match.description}>
          {matchedOn === "face" ? `AI-written description: ${match.description}` : match.description}
        </p>
        <div className="k-face-file" title={match.source}>
          {isMugshot(match) ? file : `Found in ${file}`}
        </div>
      </div>
    </li>
  );
}

export function FaceResults({
  state,
  onSearch,
  matchedOn = "description",
  idle
}: {
  /** Undefined: not searched yet (a reopened search never searches by itself). */
  state?: FaceTabState;
  /** Runs (or runs again) the search; absent when it can't be run. */
  onSearch?: () => void;
  matchedOn?: "description" | "face";
  /** What to say when not searched and it can't be run from here. */
  idle?: string;
}) {
  const [viewing, setViewing] = useState<number | null>(null);
  const matches = mugshotsFirst(state?.status === "done" ? state.matches : []);
  const items: EvidenceItem[] = matches.map((match) => ({
    src: match.image_url,
    alt: `Face from ${(match.display_name || fileName(match.source))}`,
    caption: `${isMugshot(match) ? "Official mugshot" : "Unknown face"} · ${match.display_name || fileName(match.source)}`,
    meta:
      (match.classification ? `${match.classification}\n` : "") +
      `AI-written description: ${match.description}`
  }));

  return (
    <div className="k-result-faces" data-testid="face-results">
      <p className="k-result-how">
        {matchedOn === "face"
          ? FACE_PHOTO_NOTE
          : matches.length > 0 && matches.every((m) => m.matched_on === "name")
            ? FACE_NAME_NOTE
            : FACE_MATCH_NOTE}
      </p>
      <p className="k-faces-lead" role="note">
        {FACE_LEAD_NOTE}
      </p>

      {state === undefined ? (
        onSearch ? (
          <button type="button" className="k-btn k-btn-sm" onClick={onSearch}>
            {matchedOn === "face" ? "Compare this photo" : "Search faces for these words"}
          </button>
        ) : (
          <p className="k-result-empty">{idle}</p>
        )
      ) : state.status === "loading" ? (
        <p className="k-result-pending" role="status">
          Searching faces…
        </p>
      ) : state.status === "failed" ? (
        <p className="k-result-empty" role="status">
          {state.message ?? "Face search didn't answer."}{" "}
          {onSearch ? (
            <button type="button" className="photoBlockAll" onClick={onSearch}>
              Try again
            </button>
          ) : null}
        </p>
      ) : matches.length === 0 ? (
        <p className="k-result-empty">No faces matched.</p>
      ) : (
        <>
          {(["mugshot", "unknown"] as const).map((group) => {
            const inGroup = matches
              .map((match, index) => ({ match, index }))
              .filter(({ match }) => isMugshot(match) === (group === "mugshot"));
            if (inGroup.length === 0) return null;
            return (
              <section key={group} className="k-face-group" aria-label={GROUP_TITLE[group]}>
                <h4 className="k-face-group-title">{GROUP_TITLE[group]}</h4>
                <p className="k-result-how">{GROUP_NOTE[group]}</p>
                <ul className="k-face-grid">
                  {inGroup.map(({ match, index }) => (
                    <FaceCard
                      key={match.id}
                      match={match}
                      matchedOn={matchedOn}
                      onOpen={() => setViewing(index)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}

      <p className="k-result-empty">{FACE_RECORD_NOTE}</p>

      {viewing !== null && items.length > 0 ? (
        <EvidenceLightbox
          items={items}
          index={viewing}
          onClose={() => setViewing(null)}
          onStep={(delta) =>
            setViewing((at) => (at === null ? at : (at + delta + items.length) % items.length))
          }
        />
      ) : null}
    </div>
  );
}

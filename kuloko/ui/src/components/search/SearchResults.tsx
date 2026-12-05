"use client";

/**
 * One search's results: what was found, best first, and nothing about what
 * wasn't (Tery, 2026-11-02 - replaced the stacked Answer / Photos / Faces /
 * Documents sections, which a detective had to read through even when
 * every one of them was empty).
 *
 *   - The answer, when the documents answered. Then ONE list of hits -
 *     documents, video moments, photos, faces - each a card that says what
 *     it is, where in it the match is (page, "at 0:39", printed record) and
 *     its labels, and opens it in place.
 *   - Matches only. Once the answer is written, a document or photo is a hit
 *     when the answer used it; the rest were only searched (the closest
 *     ones, however poor) and stay behind "Show N other things searched".
 *   - Nothing found is one short block, the same whatever the reason: "no
 *     such thing" and "nothing you may see" must look alike (D4). Counts are
 *     only of what is shown.
 *   - Filter chips once there are hits of more than one kind; All is the
 *     default, so nothing is behind a click.
 *   - The face notices are said once: the candidate warning with the first
 *     face hit, the audit note in the footer. Their wording is unchanged.
 *   - Faces run with every new search (option A). A reopened search never
 *     searches by itself: its footer offers the face search instead.
 */

import { useMemo, useState, type ReactNode } from "react";
import { FileText, Film, Image as ImageIcon, UserRound } from "lucide-react";

import { ClassificationBadge } from "@/components/chat/ClassificationBadge";
import { EvidenceImage } from "@/components/media/EvidenceImage";
import { EvidenceLightbox, type EvidenceItem } from "@/components/media/EvidenceLightbox";
import { VideoMomentViewer } from "@/components/media/VideoMomentViewer";
import {
  FACE_LEAD_NOTE,
  FACE_MATCH_NOTE,
  FACE_NAME_NOTE,
  FACE_PHOTO_NOTE,
  FACE_RECORD_NOTE,
  type FaceTabState
} from "@/components/search/FaceResults";
import { CompartmentChip } from "@/components/ui/CompartmentChip";
import { documentPreviewUrl, isInlinePhoto } from "@/lib/api/documentsClient";
import { citedSourceKeys, isNotFoundAnswer, sourceKey } from "@/lib/chat/sources";
import { captureLine } from "@/lib/media/captureTime";
import { formatMoment } from "@/lib/media/applianceVideo";
import { isMugshot, mugshotsFirst, type FaceMatch } from "@/lib/search/liveFaceSearch";
import type { PhotoHit } from "@/lib/search/photoSearch";
import { mediaKindFromName } from "@/lib/search/results";
import type { CaptureWindow } from "@/lib/search/timePhrase";
import type { QuerySource, SourceClassification } from "@/lib/types/query";

export interface SearchResultsProps {
  /** The words searched for, for "Nothing found for …". */
  question?: string;
  photos: PhotoHit[];
  documents: QuerySource[];
  /** The capture-time window the search ran with, if any. */
  window?: CaptureWindow | null;
  /** The photos are a photo search's own matches (an older photo search). */
  photosAreMatches?: boolean;
  /** The written answer, or null when none has been written yet. */
  answer: ReactNode | null;
  /** The answer's text, to tell what it used (UI-07) and "not found". */
  answerText?: string;
  /** No answer on record (an older photo search): writes one when asked. */
  onWantAnswer?: () => void;
  /** The answer is being written now. */
  answerPending?: boolean;
  /** Another search is running; the answer waits for it. */
  answerBlocked?: boolean;
  /** The retrieval has not arrived yet. */
  searching?: boolean;
  showFaces: boolean;
  /** The face search for this search; undefined until it runs. */
  faces?: FaceTabState;
  /** Runs it (a reopened search's button, or "Try again"). */
  onWantFaces?: () => void;
  /** "face": the search was made with a face photo. */
  facesMatchedOn?: "description" | "face";
  /** What the footer says when faces have not run and cannot be run here. */
  facesIdle?: string;
  /** Documents an older photo search found but did not keep (F1P). */
  unsavedDocuments?: number;
  onOpenSources: (sources: QuerySource[], title: string) => void;
}

// Official mugshots and unknown faces are separate kinds, so each has its
// own filter chip and badge: never one "Faces" pile (2026-11-06).
type Kind = "document" | "video" | "photo" | "mugshot" | "unknownFace";

const KIND_LABEL: Record<Kind, [string, string]> = {
  document: ["Document", "Documents"],
  video: ["Video", "Videos"],
  photo: ["Photo", "Photos"],
  mugshot: ["Mugshot", "Mugshots"],
  unknownFace: ["Unknown face", "Unknown faces"]
};

type Hit =
  | { kind: "document" | "video"; key: string; source: QuerySource; used: boolean }
  | { kind: "photo"; key: string; photo: PhotoHit; used: boolean }
  | { kind: "face"; key: string; face: FaceMatch };

function kindOf(hit: Hit): Kind {
  if (hit.kind === "face") return isMugshot(hit.face) ? "mugshot" : "unknownFace";
  return hit.kind;
}

function fileName(source: string): string {
  return source.split(/[\\/]/).pop() ?? source;
}

/** WP-AC2: the photo a face is in, by the name people know. */
function faceFileName(face: FaceMatch): string {
  return face.display_name || fileName(face.source);
}

function isVideo(source: QuerySource): boolean {
  return (source.mediaKind ?? mediaKindFromName(source.source)) === "video";
}

// Official mugshots and unknown faces found in documents are never confused:
// a mugshot is titled by its printed name, an unknown face by where it was found.
function faceTitle(face: FaceMatch): string {
  if (!isMugshot(face)) return `Unknown face in ${faceFileName(face)}`;
  const printed = face.tombstone?.match(/^NAME:\s*(.+)$/im)?.[1]?.trim();
  return printed || "Official mugshot";
}

function faceWhere(face: FaceMatch, how: "description" | "face"): string {
  if (face.media_kind === "video") {
    return typeof face.offset_s === "number"
      ? `Unknown face · ${faceFileName(face)} at ${formatMoment(face.offset_s)}`
      : `Unknown face · ${faceFileName(face)}`;
  }
  const matched =
    face.matched_on === "name"
      ? "matched on the printed name"
      : how === "face"
        ? "matched on the face in your photo"
        : "matched on an AI-written description";
  return `${isMugshot(face) ? "Official mugshot" : "Unknown face"} · ${matched}`;
}

export function SearchResults({
  question,
  photos,
  documents,
  window,
  photosAreMatches = false,
  answer,
  answerText,
  onWantAnswer,
  answerPending = false,
  answerBlocked = false,
  searching = false,
  showFaces,
  faces,
  onWantFaces,
  facesMatchedOn = "description",
  facesIdle,
  unsavedDocuments = 0,
  onOpenSources
}: SearchResultsProps) {
  const [filter, setFilter] = useState<Kind | "all">("all");
  const [showSearched, setShowSearched] = useState(false);
  const [viewing, setViewing] = useState<
    | { type: "image"; items: EvidenceItem[]; index: number }
    | { type: "video"; source: string; moment: number | null; caption?: string }
    | null
  >(null);

  const notFound = isNotFoundAnswer(answerText);
  const answered = !!answerText && !answerPending;

  const cited = useMemo(
    () =>
      answerText
        ? citedSourceKeys(
            [...documents, ...photos.map((p) => ({ source: p.source, displayName: p.displayName }))],
            answerText
          )
        : new Set<string>(),
    [documents, photos, answerText]
  );

  const faceMatches = faces?.status === "done" ? faces.matches : [];

  // The hits, best first: faces named in a printed record, what the answer
  // used, then the other faces. While the answer is being written, the
  // documents and photos are only possible matches: they are counted, not
  // shown, so a card never appears and then vanishes when the answer did
  // not use it (Tery, 2026-11-02). Faces are final and show at once.
  const provisional = answerPending && !photosAreMatches;
  const { hits, searched } = useMemo(() => {
    const used = (key: string) => !answered || cited.has(key);
    const docHits: Hit[] = documents.map((source) => ({
      kind: isVideo(source) ? "video" : "document",
      key: `doc:${sourceKey(source)}`,
      source,
      used: cited.has(sourceKey(source))
    }));
    const photoHits: Hit[] = photos.map((photo) => ({
      kind: "photo",
      key: `photo:${photo.source}`,
      photo,
      used: cited.has(photo.source)
    }));
    const keep = (hit: Hit) =>
      hit.kind === "face" ||
      (hit.kind === "photo" && photosAreMatches) ||
      used(hit.kind === "photo" ? hit.photo.source : sourceKey((hit as { source: QuerySource }).source));
    const faceHits: Hit[] = mugshotsFirst(faceMatches).map((face) => ({ kind: "face", key: `face:${face.id}`, face }));
    const named = faceHits.filter((h) => h.kind === "face" && h.face.matched_on === "name");
    const otherFaces = faceHits.filter((h) => !named.includes(h));
    const shown: Hit[] = [];
    const rest: Hit[] = [];
    if (!provisional) {
      for (const hit of [...docHits, ...photoHits]) (keep(hit) ? shown : rest).push(hit);
    }
    // Within what is shown: used by the answer first, rank order otherwise.
    const usedFirst = [...shown].sort(
      (a, b) => Number("used" in b && b.used) - Number("used" in a && a.used)
    );
    return { hits: [...named, ...usedFirst, ...otherFaces], searched: rest };
  }, [documents, photos, faceMatches, cited, answered, photosAreMatches, provisional]);
  const possible = provisional ? documents.length + photos.length : 0;

  const listed = showSearched ? [...hits, ...searched] : hits;
  const counts = listed.reduce<Partial<Record<Kind, number>>>((acc, hit) => {
    acc[kindOf(hit)] = (acc[kindOf(hit)] ?? 0) + 1;
    return acc;
  }, {});
  const kinds = (Object.keys(KIND_LABEL) as Kind[]).filter((k) => counts[k]);
  const activeFilter = filter !== "all" && counts[filter] ? filter : "all";
  const visible = activeFilter === "all" ? listed : listed.filter((h) => kindOf(h) === activeFilter);

  const facesRunning = faces?.status === "loading";
  const stillLooking = searching || answerPending || facesRunning;
  const answerFound = !!answer && answered && !notFound;
  const nothingFound = !stillLooking && hits.length === 0 && !answerFound && !answerBlocked;
  const faceHow =
    facesMatchedOn === "face"
      ? FACE_PHOTO_NOTE
      : faceMatches.length > 0 && faceMatches.every((m) => m.matched_on === "name")
        ? FACE_NAME_NOTE
        : FACE_MATCH_NOTE;

  function openHit(hit: Hit) {
    if (hit.kind === "face") {
      const face = hit.face;
      if (face.media_kind === "video") {
        setViewing({
          type: "video",
          source: face.source,
          moment: typeof face.offset_s === "number" ? face.offset_s : null,
          caption: face.description ? `AI-written description: ${face.description}` : undefined
        });
        return;
      }
      setViewing({
        type: "image",
        index: 0,
        items: [
          {
            src: face.image_url,
            alt: `Face from ${faceFileName(face)}`,
            caption: faceFileName(face),
            meta:
              (face.classification ? `${face.classification}\n` : "") +
              (face.tombstone ? `${face.tombstone}\n` : "") +
              `AI-written description: ${face.description}`,
            box: face.box ?? null
          }
        ]
      });
      return;
    }
    if (hit.kind === "photo") {
      if (!isInlinePhoto(hit.photo.source)) return;
      setViewing({
        type: "image",
        index: 0,
        items: [
          {
            src: documentPreviewUrl(hit.photo.source),
            document: hit.photo.source,
            alt: (hit.photo.displayName || fileName(hit.photo.source)),
            caption: (hit.photo.displayName || fileName(hit.photo.source)),
            meta: [captureLine(hit.photo.capture), hit.photo.description].filter(Boolean).join("\n"),
            downloadHref: `/api/documents/${encodeURIComponent(hit.photo.source)}`
          }
        ]
      });
      return;
    }
    if (hit.kind === "video") {
      setViewing({
        type: "video",
        source: hit.source.source,
        moment: typeof hit.source.moment === "number" ? hit.source.moment : null,
        caption: hit.source.excerpt
      });
      return;
    }
    onOpenSources([hit.source], hit.source.displayName || fileName(hit.source.source));
  }

  // ── the head: the answer, or what happened ──────────────────────────────
  let head: ReactNode = null;
  if (searching) {
    head = (
      <p className="k-result-pending" role="status">
        Searching…
      </p>
    );
  } else if (answerPending) {
    head = (
      <p className="k-result-pending" role="status">
        {possible > 0
          ? `Writing an answer from ${possible} possible match${possible === 1 ? "" : "es"}…`
          : "Writing an answer…"}
      </p>
    );
  } else if (answerFound) {
    head = <div className="k-result-answer">{answer}</div>;
  } else if (!answer && answerBlocked) {
    head = (
      <p className="k-result-pending" role="status">
        An answer will be written when the current search finishes.
      </p>
    );
  } else if (!answer && onWantAnswer && hits.length > 0) {
    head = (
      <button type="button" className="k-btn k-btn-sm" onClick={onWantAnswer}>
        Write an answer
      </button>
    );
  } else if (notFound && hits.length > 0) {
    head = <p className="k-results-lead">No document answers this directly. This is what matched:</p>;
  }

  return (
    <div className="k-result k-results" data-testid="search-results">
      {head}

      {nothingFound ? (
        <div className="k-results-nothing" data-testid="nothing-found">
          <p className="k-results-nothing-title">
            Nothing found{question ? ` for “${question}”` : ""}.
          </p>
          {window ? <p className="k-result-empty">Photos searched: {window.label}.</p> : null}
          <p className="k-result-empty">
            Searched documents, photos, videos{showFaces ? " and faces" : ""}. Try other words
            {showFaces ? ", or add a photo of a face" : ""}.
          </p>
        </div>
      ) : null}

      {kinds.length > 1 ? (
        <div className="k-results-filters" role="group" aria-label="Show">
          <button
            type="button"
            className={`k-composer-chip${activeFilter === "all" ? " is-active" : ""}`}
            aria-pressed={activeFilter === "all"}
            onClick={() => setFilter("all")}
          >
            All {listed.length}
          </button>
          {kinds.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`k-composer-chip${activeFilter === kind ? " is-active" : ""}`}
              aria-pressed={activeFilter === kind}
              onClick={() => setFilter(kind)}
            >
              {KIND_LABEL[kind][1]} {counts[kind]}
            </button>
          ))}
        </div>
      ) : null}

      {visible.length > 0 ? (
        <ul className="k-hits" aria-label="Results">
          {visible.map((hit, index) => {
            const firstFace = hit.kind === "face" && visible.findIndex((h) => h.kind === "face") === index;
            return (
              <li key={hit.key} className="k-hit-row">
                {firstFace ? (
                  <p className="k-faces-lead" role="note">
                    {faceHow} {FACE_LEAD_NOTE}
                  </p>
                ) : null}
                <HitCard hit={hit} how={facesMatchedOn} onOpen={() => openHit(hit)} />
              </li>
            );
          })}
        </ul>
      ) : null}

      <footer className="k-results-foot">
        {searched.length > 0 && !stillLooking ? (
          <button
            type="button"
            className="photoBlockAll"
            aria-expanded={showSearched}
            onClick={() => setShowSearched((open) => !open)}
          >
            {showSearched
              ? "Show only what matched"
              : `Show ${searched.length} other thing${searched.length === 1 ? "" : "s"} searched`}
          </button>
        ) : null}
        {unsavedDocuments > 0 ? (
          <span className="k-result-empty">
            {unsavedDocuments} other document{unsavedDocuments === 1 ? "" : "s"} matched, but this
            older photo search didn&apos;t keep them. Ask again to see them.
          </span>
        ) : null}
        {showFaces ? (
          facesRunning ? (
            <span className="k-result-pending" role="status">
              Searching faces…
            </span>
          ) : faces?.status === "failed" ? (
            <span className="k-result-empty" role="status">
              {faces.message ?? "Face search didn't answer."}{" "}
              {onWantFaces ? (
                <button type="button" className="photoBlockAll" onClick={onWantFaces}>
                  Try again
                </button>
              ) : null}
            </span>
          ) : faces === undefined ? (
            onWantFaces ? (
              <button type="button" className="photoBlockAll" onClick={onWantFaces}>
                {facesMatchedOn === "face" ? "Compare this photo" : "Search faces for these words"}
              </button>
            ) : facesIdle ? (
              <span className="k-result-empty">{facesIdle}</span>
            ) : null
          ) : (
            <span className="k-results-note">{FACE_RECORD_NOTE}</span>
          )
        ) : null}
      </footer>

      {viewing?.type === "image" ? (
        <EvidenceLightbox items={viewing.items} index={viewing.index} onClose={() => setViewing(null)} />
      ) : viewing?.type === "video" ? (
        <VideoMomentViewer
          source={viewing.source}
          moment={viewing.moment}
          caption={viewing.caption}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </div>
  );
}

function HitCard({
  hit,
  how,
  onOpen
}: {
  hit: Hit;
  how: "description" | "face";
  onOpen: () => void;
}) {
  let thumb: ReactNode;
  let title: string;
  let where: string | null = null;
  let text: string | null | undefined;
  let classification: SourceClassification | null | undefined;
  // A face's label arrives as text only.
  let classLabel: string | null = null;
  let labels: QuerySource["labels"];
  let used = false;
  let download: string | null = null;
  // A name from an older file name: a label, never an identity.
  let reference: string | null = null;

  if (hit.kind === "face") {
    const face = hit.face;
    thumb = (
      <>
        <UserRound className="k-hit-icon" size={20} aria-hidden="true" />
        <EvidenceImage className="k-hit-img" src={face.image_url} alt={`Face from ${faceFileName(face)}`} />
      </>
    );
    title = faceTitle(face);
    where = faceWhere(face, how);
    text = face.tombstone
      ? face.tombstone.split("\n").filter((l) => !/^NAME:/i.test(l)).join(" · ")
      : `AI-written description: ${face.description}`;
    classLabel = face.classification || null;
    if (!face.tombstone && face.name) reference = face.name;
  } else if (hit.kind === "photo") {
    const photo = hit.photo;
    thumb = (
      <>
        <ImageIcon className="k-hit-icon" size={20} aria-hidden="true" />
        {isInlinePhoto(photo.source) ? (
          <EvidenceImage className="k-hit-img" src={documentPreviewUrl(photo.source)} alt={(photo.displayName || fileName(photo.source))} />
        ) : null}
      </>
    );
    title = (photo.displayName || fileName(photo.source));
    where = photo.capture ? captureLine(photo.capture) : "Photo";
    text = photo.description ? `AI-written description: ${photo.description}` : null;
    classification = photo.classification;
    labels = photo.labels;
    used = hit.used;
    download = `/api/documents/${encodeURIComponent(photo.source)}`;
  } else {
    const source = hit.source;
    const video = hit.kind === "video";
    thumb = video ? (
      <>
        <Film className="k-hit-icon" size={22} aria-hidden="true" />
        {/* WP-OR1: the frame this moment's description was written from. */}
        {typeof source.moment === "number" ? (
          <EvidenceImage
            className="k-hit-img"
            src={documentPreviewUrl(source.source, source.moment)}
            alt={`${source.displayName ?? fileName(source.source)} at ${formatMoment(source.moment)}`}
          />
        ) : null}
        {typeof source.moment === "number" ? (
          <span className="k-hit-time">{formatMoment(source.moment)}</span>
        ) : null}
      </>
    ) : (
      <FileText className="k-hit-icon" size={22} aria-hidden="true" />
    );
    title = source.displayName ?? fileName(source.source);
    where = video
      ? typeof source.moment === "number"
        ? `Video at ${formatMoment(source.moment)}`
        : "Video"
      : typeof source.page === "number"
        ? `Page ${source.page}`
        : "Document";
    text = source.excerpt;
    classification = source.classification;
    labels = source.labels;
    used = hit.used;
    download = `/api/documents/${encodeURIComponent(source.source)}`;
  }

  return (
    <article className={`k-hit k-hit--${hit.kind}`} data-testid="hit">
      <button type="button" className="k-hit-thumb" onClick={onOpen} aria-label={`Open ${title}`}>
        {thumb}
      </button>
      <div className="k-hit-body">
        <div className="k-hit-top">
          <button type="button" className="k-hit-title" onClick={onOpen}>
            {title}
          </button>
          <span className="k-hit-kind">{KIND_LABEL[kindOf(hit)][0]}</span>
          {classification ? <ClassificationBadge classification={classification} /> : null}
          {classLabel ? <span className="k-chip k-face-class">{classLabel}</span> : null}
          <CompartmentChip labels={labels} />
        </div>
        <div className="k-hit-where">
          {where}
          {used ? <span className="sourceRowCited"> · Used in the answer</span> : null}
          {download ? (
            <a className="k-hit-download" href={download} download title={`Download ${title}`}>
              Download
            </a>
          ) : null}
        </div>
        {reference ? (
          <div className="k-face-label">Reference label (from file name) · unverified: {reference}</div>
        ) : null}
        {text ? (
          <p className="k-hit-text" data-testid="hit-text">
            {text}
          </p>
        ) : null}
      </div>
    </article>
  );
}

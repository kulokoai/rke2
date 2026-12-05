"use client";

/**
 * WP-F1P — a Photos-lens result: the photos themselves, best match first,
 * with when they were taken. No AI-written answer (UX plan §3).
 *
 *   - Thumbnails load through the shared evidence loader (desktop-safe,
 *     audited, swept on sign-out). Clicking one opens the in-app viewer,
 *     whose arrows step through every photo here; Download is the one way out.
 *   - Classification and compartment sit in a strip BELOW each picture, never
 *     over it: a photo could itself contain a fake "Unclassified" label.
 *   - The block says how it matched ("AI-written photo descriptions"), so
 *     nobody mistakes a text match for the search having looked at the pixels.
 *   - Counts are only of what is shown (D4).
 *
 * WP-S2: the Photos tab shows it in full; the All tab's evidence column shows
 * it `compact` (the first few tiles, no timeline or table). The documents the
 * same search found are the Documents tab's, so this no longer counts them.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Image as ImageIcon } from "lucide-react";

import { ClassificationBadge } from "@/components/chat/ClassificationBadge";
import { EvidenceImage } from "@/components/media/EvidenceImage";
import { EvidenceLightbox, type EvidenceItem } from "@/components/media/EvidenceLightbox";
import { CompartmentChip } from "@/components/ui/CompartmentChip";
import { documentPreviewUrl, isInlinePhoto } from "@/lib/api/documentsClient";
import { captureLine, formatCaptureLocal, formatLocalMoment } from "@/lib/media/captureTime";
import type { PhotoHit } from "@/lib/search/photoSearch";
import type { CaptureWindow } from "@/lib/search/timePhrase";
import { useTerms } from "@/lib/terms";

export interface PhotoBlockData {
  photos: PhotoHit[];
  otherCount: number;
  window?: CaptureWindow | null;
}

export const PHOTO_MATCH_NOTE = "Matched on AI-written photo descriptions";

export function photoSummaryText(block: PhotoBlockData): string {
  const n = block.photos.length;
  return n === 0 ? "No photos matched." : `${n} photo${n === 1 ? "" : "s"} matched.`;
}

function displayName(source: string): string {
  return source.split(/[\\/]/).pop() ?? source;
}

/** WP-AC2: a photo by the name people know; `source` stays its identity. */
function hitName(hit: PhotoHit): string {
  return hit.displayName || displayName(hit.source);
}

function timeOf(hit: PhotoHit): number | null {
  if (!hit.capture?.local) return null;
  const t = new Date(hit.capture.local).getTime();
  return Number.isNaN(t) ? null : t;
}

function TimeStrip({
  photos,
  window,
  onPick
}: {
  photos: PhotoHit[];
  window?: CaptureWindow | null;
  onPick: (index: number) => void;
}) {
  const timed = photos
    .map((hit, index) => ({ hit, index, t: timeOf(hit) }))
    .filter((p): p is { hit: PhotoHit; index: number; t: number } => p.t !== null);
  if (timed.length === 0) return null;
  let lo = window ? new Date(window.from).getTime() : Math.min(...timed.map((p) => p.t));
  let hi = window ? new Date(window.to).getTime() + 59_999 : Math.max(...timed.map((p) => p.t));
  if (hi - lo < 60 * 60 * 1000) {
    const mid = (lo + hi) / 2;
    lo = mid - 30 * 60 * 1000;
    hi = mid + 30 * 60 * 1000;
  }
  const at = (t: number) => Math.min(100, Math.max(0, ((t - lo) / (hi - lo)) * 100));
  return (
    <div className="photoStrip" data-testid="photo-time-strip">
      <span className="photoStripEnd">{formatLocalMoment(new Date(lo))}</span>
      <div className="photoStripTrack" role="group" aria-label="When each photo was taken">
        {timed.map(({ hit, index, t }) => (
          <button
            key={hit.source}
            type="button"
            className="photoStripDot"
            style={{ left: `${at(t)}%` }}
            onClick={() => onPick(index)}
            aria-label={`${hitName(hit)}, taken ${formatCaptureLocal(hit.capture!.local)}`}
            title={`${hitName(hit)} · ${formatCaptureLocal(hit.capture!.local)}`}
          />
        ))}
      </div>
      <span className="photoStripEnd">{formatLocalMoment(new Date(hi))}</span>
    </div>
  );
}

/**
 * WP-S2: a tile's photo is fetched only once the tile is on (or near) the
 * screen, so a long result costs nothing until it is scrolled to. Without
 * IntersectionObserver it loads at once.
 */
function PhotoTileImage({ source, name }: { source: string; name: string }) {
  const slotRef = useRef<HTMLSpanElement | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !slotRef.current) return;
    const observer = new IntersectionObserver(
      (seen) => {
        if (seen.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" }
    );
    observer.observe(slotRef.current);
    return () => observer.disconnect();
  }, [near]);
  return (
    <span ref={slotRef} className="photoTileImageSlot">
      {/* Under the picture: what shows while it loads, or if it can't be
          shown. One look for every reason (D4). */}
      <ImageIcon className="photoTilePlaceholder" size={22} aria-hidden="true" />
      <EvidenceImage
        className="photoTileImage"
        src={near ? documentPreviewUrl(source) : null}
        alt={`Photo: ${name}`}
      />
    </span>
  );
}

export function PhotoResultBlock({
  block,
  onOpenDetails,
  compact = false,
  limit = 6,
  onShowAll
}: {
  block: PhotoBlockData;
  /** Opens the source drawer on these photos (provenance, excerpt, download). */
  onOpenDetails?: (photos: PhotoHit[]) => void;
  /** WP-S2: the evidence column's form — the first `limit` tiles only. */
  compact?: boolean;
  limit?: number;
  /** Compact only: open every photo (the Photos tab). */
  onShowAll?: () => void;
}) {
  const w = useTerms();
  const [view, setView] = useState<"grid" | "table">("grid");
  const [viewing, setViewing] = useState<number | null>(null);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const { photos } = block;

  // The viewer steps through the photos it can show (served inline).
  const viewable = useMemo(
    () => photos.map((hit, index) => ({ hit, index })).filter(({ hit }) => isInlinePhoto(hit.source)),
    [photos]
  );
  const items: EvidenceItem[] = viewable.map(({ hit }) => ({
    src: documentPreviewUrl(hit.source),
    document: hit.source,
    alt: `Photo: ${hitName(hit)}`,
    caption: hitName(hit),
    meta:
      captureLine(hit.capture) +
      (hit.classification ? ` • ${hit.classification.display_label}` : "") +
      (hit.description ? `\nAI-written description: ${hit.description}` : ""),
    downloadHref: `/api/documents/${encodeURIComponent(hit.source)}`
  }));

  function open(index: number) {
    const at = viewable.findIndex((v) => v.index === index);
    if (at >= 0) setViewing(at);
    else onOpenDetails?.([photos[index]]);
  }

  function pick(index: number) {
    const tile = tileRefs.current[index];
    tile?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    tile?.focus();
  }

  const untimed = photos.filter((hit) => timeOf(hit) === null).length;
  // The viewer still steps through every photo, shown here or not.
  const tiles = compact ? photos.slice(0, limit) : photos;
  const shownView = compact ? "grid" : view;

  return (
    <section
      className={compact ? "photoBlock photoBlock--compact" : "photoBlock"}
      aria-label="Photo results"
      data-testid={compact ? "photo-block-compact" : "photo-block"}
    >
      <header className="photoBlockHeader">
        <span className="photoBlockCount">
          {photos.length === 0 ? "No photos" : `${photos.length} photo${photos.length === 1 ? "" : "s"}`}
        </span>
        <span className="photoBlockHow">{PHOTO_MATCH_NOTE}</span>
        {block.window ? <span className="photoBlockWindow">{block.window.label}</span> : null}
        {photos.length > 0 && !compact ? (
          <span className="photoBlockTools">
            <span role="group" aria-label="View">
              <button type="button" aria-pressed={view === "grid"} onClick={() => setView("grid")}>
                Grid
              </button>
              <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>
                Table
              </button>
            </span>
            {onOpenDetails ? (
              <button type="button" onClick={() => onOpenDetails(photos)}>
                Details
              </button>
            ) : null}
          </span>
        ) : null}
      </header>

      {photos.length === 0 ? (
        <p className="photoBlockEmpty">
          {block.window ? "No photos matched in this time window." : "No photos matched."}
        </p>
      ) : (
        <>
          {compact ? null : <TimeStrip photos={photos} window={block.window} onPick={pick} />}
          {untimed > 0 && !compact ? (
            <p className="photoBlockUntimed">
              {untimed === photos.length
                ? "No capture time is recorded for these photos."
                : `${untimed} of these photos ha${untimed === 1 ? "s" : "ve"} no recorded capture time.`}
            </p>
          ) : null}

          {shownView === "grid" ? (
            <ul className="photoGrid">
              {tiles.map((hit, index) => (
                <li className="photoTile" key={hit.source}>
                  <button
                    type="button"
                    className="photoTileButton"
                    ref={(el) => {
                      tileRefs.current[index] = el;
                    }}
                    onClick={() => open(index)}
                    aria-label={`View ${hitName(hit)}`}
                    title={hit.description ? `AI-written description: ${hit.description}` : hitName(hit)}
                  >
                    {isInlinePhoto(hit.source) ? (
                      <PhotoTileImage source={hit.source} name={hitName(hit)} />
                    ) : (
                      <span className="photoTileNoPreview">No preview</span>
                    )}
                  </button>
                  <div className="photoTileStrip">
                    {hit.classification ? <ClassificationBadge classification={hit.classification} /> : null}
                    <CompartmentChip labels={hit.labels} />
                  </div>
                  <div className="photoTileName" title={hit.source}>
                    {hitName(hit)}
                  </div>
                  <div className="photoTileTime">
                    {hit.capture ? formatCaptureLocal(hit.capture.local) : "Time not recorded"}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <table className="photoTable">
              <thead>
                <tr>
                  <th scope="col">Photo</th>
                  <th scope="col">Taken (camera clock)</th>
                  <th scope="col">{w.sens}</th>
                  <th scope="col">AI-written description</th>
                </tr>
              </thead>
              <tbody>
                {photos.map((hit, index) => (
                  <tr key={hit.source}>
                    <td>
                      <button type="button" className="photoTableOpen" onClick={() => open(index)}>
                        {hitName(hit)}
                      </button>
                    </td>
                    <td>{hit.capture ? formatCaptureLocal(hit.capture.local) : "Not recorded"}</td>
                    <td>
                      {hit.classification ? <ClassificationBadge classification={hit.classification} /> : null}{" "}
                      <CompartmentChip labels={hit.labels} />
                    </td>
                    <td className="photoTableDescription">{hit.description ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {compact && onShowAll && photos.length > tiles.length ? (
        <button type="button" className="photoBlockAll" onClick={onShowAll}>
          All {photos.length} photos
        </button>
      ) : null}

      {viewing !== null ? (
        <EvidenceLightbox
          items={items}
          index={viewing}
          onClose={() => setViewing(null)}
          onStep={(delta) =>
            setViewing((at) => (at === null ? at : (at + delta + items.length) % items.length))
          }
        />
      ) : null}
    </section>
  );
}

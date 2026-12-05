"use client";

/**
 * The sources drawer, and the list inside it (moved out of KulokoChatShell in
 * WP-S2 so the Documents tab lists sources the same way). Still exported from
 * KulokoChatShell for the tests that import it from there.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { ClassificationBadge } from "@/components/chat/ClassificationBadge";
import { evidenceImageGuards } from "@/components/media/EvidenceImage";
import { EvidenceLightbox } from "@/components/media/EvidenceLightbox";
import { OriginActions } from "@/components/media/OriginActions";
import { CompartmentChip } from "@/components/ui/CompartmentChip";
import { documentPreviewUrl, isInlinePhoto } from "@/lib/api/documentsClient";
import {
  citedSourceKeys,
  formatByteSize,
  formatIndexedAt,
  groupSourcesByKind,
  sourceKey,
  uniqueSourceCount
} from "@/lib/chat/sources";
import { useApplianceImage } from "@/lib/media/applianceImage";
import { captureLine } from "@/lib/media/captureTime";
import type { QuerySource, SourceCapture } from "@/lib/types/query";

// WPA-3: governance freshness beside the classification badge. The chip
// text is the colour; the hover text is the server's one-sentence
// explanation, shown VERBATIM (D2: the sentence is the score's audit
// trail — never re-worded client-side). Green chips are omitted to keep
// citations calm; Red/Amber are the actionable states.
function FreshnessBadge({
  freshness
}: {
  freshness: NonNullable<QuerySource["freshness"]>;
}) {
  if (freshness.colour === "green") return null;
  return (
    <span
      className={freshness.colour === "red" ? "k-chip k-chip-red" : "k-chip k-chip-amber"}
      aria-label={freshness.reason}
      title={freshness.reason}
      style={{ whiteSpace: "nowrap" }}
    >
      {freshness.colour === "red" ? "expired/stale" : "review due"}
    </span>
  );
}

// Exported for the WPA-3 citation-chip regression test (the drawer is the
// citation trust surface; a silent render regression here defeats D3(a)).
export function SourceDrawer({
  title,
  sources,
  onClose,
  answerText
}: {
  title: string;
  sources: QuerySource[];
  onClose: () => void;
  /** UI-07: the answer these sources belong to — to mark the ones it names. */
  answerText?: string;
}) {
  const cited = useMemo(() => citedSourceKeys(sources, answerText), [sources, answerText]);
  const total = useMemo(() => uniqueSourceCount(sources), [sources]);
  const drawerRef = useRef<HTMLElement | null>(null);

  // UI-02: Escape and a click outside close the drawer — unless another
  // dialog (the photo viewer) is open on top of it, which handles its own.
  useEffect(() => {
    const otherDialogOpen = () => document.querySelector('[aria-modal="true"]') !== null;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !otherDialogOpen()) onClose();
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Element | null;
      if (!target || drawerRef.current?.contains(target)) return;
      // A sources pill re-targets the drawer itself; a dialog owns its clicks.
      if (target.closest("[data-opens-sources], [aria-modal='true']")) return;
      onClose();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [onClose]);

  return (
    <aside className="sourceDrawer" ref={drawerRef} aria-label={title}>
      <div className="sourceDrawerHeader">
        <div>
          <h3>{title}</h3>
          {total > 0 ? (
            <span className="sourceDrawerSubtitle">
              {total} unique source{total === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
        <button type="button" onClick={onClose} aria-label="Close sources panel">
          ✕
        </button>
      </div>
      {cited.size > 0 ? (
        <p className="sourceDrawerCitedNote" data-testid="source-cited-note">
          {cited.size === total
            ? "The answer names every source below."
            : `The answer names ${cited.size} of these ${total} sources; they are listed first in each group.`}
        </p>
      ) : null}
      <SourceGroupList sources={sources} cited={cited} />
    </aside>
  );
}

/**
 * The sources grouped by kind, with what the answer names marked and listed
 * first (UI-07). The drawer's list, and the Documents tab's (WP-S2).
 */
export function SourceGroupList({
  sources,
  cited
}: {
  sources: QuerySource[];
  /** sourceKey()s the answer names (citedSourceKeys); empty when no answer. */
  cited: Set<string>;
}) {
  const groups = useMemo(() => {
    const grouped = groupSourcesByKind(sources);
    if (cited.size === 0) return grouped;
    // UI-07: within each group, the sources the answer names come first.
    return grouped.map((group) => ({
      ...group,
      sources: [...group.sources].sort(
        (a, b) => Number(cited.has(sourceKey(b))) - Number(cited.has(sourceKey(a)))
      )
    }));
  }, [sources, cited]);

  if (groups.length === 0) {
    return <p className="mutedText">No source entries were returned for this response.</p>;
  }
  return (
    <div className="sourceGroupList">
      {groups.map((group) => (
        <section className="sourceGroup" key={group.kind}>
          <header className="sourceGroupHeader">
            <span className="sourceGroupIcon" aria-hidden="true">
              {group.icon}
            </span>
            <span className="sourceGroupLabel">{group.label}</span>
            <span className="sourceGroupCount">{group.sources.length}</span>
          </header>
          <ul className="sourceGroupItems">
            {group.sources.map((source) => (
              <li
                className={cited.has(sourceKey(source)) ? "sourceRow sourceRow--cited" : "sourceRow"}
                key={source.documentId ?? source.source}
              >
                <div className="sourceRowMain">
                  {/* WP6: downloads go through the authenticated control
                      plane by source filename (permission-checked +
                      audited); files.rag.local is closed. */}
                  <a
                    className="sourceRowLink"
                    href={`/api/documents/${encodeURIComponent(source.source)}`}
                    download
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Download ${source.displayName ?? source.source}`}
                  >
                    <span className="sourceRowLinkText">
                      {source.displayName ?? source.source}
                    </span>
                    <span className="sourceRowDownloadIcon" aria-hidden="true">
                      ↓
                    </span>
                  </a>
                  {source.classification ? (
                    <ClassificationBadge classification={source.classification} />
                  ) : null}
                  {/* WP-C5: compartment chip beside the clearance badge —
                      server-gated (field present only for coverers);
                      renders nothing when absent (D4). */}
                  <CompartmentChip labels={source.labels} />
                  {source.freshness ? (
                    <FreshnessBadge freshness={source.freshness} />
                  ) : null}
                  {source.byteSize ? (
                    <span className="sourceRowBadge" aria-label="File size">
                      {formatByteSize(source.byteSize)}
                    </span>
                  ) : null}
                </div>
                <div className="sourceRowMeta">
                  {cited.has(sourceKey(source)) ? (
                    <span className="sourceRowCited" data-testid="source-cited">
                      Named in the answer
                    </span>
                  ) : null}
                  {typeof source.page === "number" ? (
                    <span className="sourceRowPage">Page {source.page}</span>
                  ) : null}
                  {source.indexedAt ? (
                    <span>Indexed {formatIndexedAt(source.indexedAt)}</span>
                  ) : (
                    // CHT-20: the two muted states, explained on hover.
                    // The visible wording is pinned by the WPA-3 drawer
                    // test, so the explanation rides in the title.
                    <span
                      className="sourceRowMetaMuted"
                      title={
                        source.documentId
                          ? "This document is still being processed, so its index date isn't known yet."
                          : "Kuloko has no index date on record for this source."
                      }
                    >
                      {source.documentId ? "Pending indexing" : "Source not tracked"}
                    </span>
                  )}
                </div>
                {/* WP-OR1: where the original lives, asked for on a click
                    (each read is audited). */}
                <OriginActions document={source.source} />
                {isInlinePhoto(source.source) ? (
                  <PhotoSourcePreview
                    filename={source.source}
                    label={source.displayName ?? source.source}
                    capture={source.capture}
                  />
                ) : null}
                {source.excerpt ? (
                  // CHT-09: the passage this answer drew on, so it can be
                  // checked without downloading the whole file. Plain
                  // text node — never rendered as markup.
                  <blockquote className="sourceRowExcerpt" data-testid="source-excerpt">
                    {source.excerpt}
                  </blockquote>
                ) : isInlinePhoto(source.source) ? null : (
                  // UI-07: say so, rather than leave the reader to wonder
                  // whether the passage failed to load. Answers saved
                  // before passages were recorded have none.
                  <p className="sourceRowNoExcerpt" data-testid="source-no-excerpt">
                    No passage was recorded for this source. Download it to check.
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// WP-V3a: a photo source shows the photo itself (served inline through the
// same permission-checked, audited route as the download) and, when known,
// when it was taken and who said so. The capture line describes the camera's
// clock — it never claims a time zone the appliance doesn't know.
function PhotoSourcePreview({
  filename,
  label,
  capture
}: {
  filename: string;
  label: string;
  capture?: SourceCapture;
}) {
  const url = documentPreviewUrl(filename);
  // Fetched, not <img src>: in the desktop app only fetch() reaches the
  // appliance (shell/apiFetch.ts routes /api/* through the Rust chokepoint).
  // WP-F0D: through the shared loader, which the viewer reuses (one request)
  // and sign-out sweeps. Nothing shows if the fetch is refused (D4).
  const blobUrl = useApplianceImage(url);
  const [viewing, setViewing] = useState(false);
  const takenLine = captureLine(capture);
  return (
    <div className="sourceRowPhoto">
      {blobUrl ? (
        // WP-F0D: opens in the app, never via an /api/ link — in the desktop
        // app that link SAVED the photo to Downloads on one click. Download
        // is the explicit action in the viewer (and the row's ↓ link).
        <button
          type="button"
          className="sourceRowThumbButton"
          onClick={() => setViewing(true)}
          title={`View ${label}`}
          aria-label={`View ${label}`}
        >
          <img
            className="sourceRowThumb"
            src={blobUrl}
            alt={`Photo: ${label}`}
            {...evidenceImageGuards}
          />
        </button>
      ) : null}
      <span className="sourceRowCapture" data-testid="source-capture">
        {takenLine}
      </span>
      {viewing ? (
        <EvidenceLightbox
          items={[
            {
              src: url,
              document: filename,
              alt: `Photo: ${label}`,
              caption: label,
              meta: takenLine,
              downloadHref: `/api/documents/${encodeURIComponent(filename)}`
            }
          ]}
          index={0}
          onClose={() => setViewing(false)}
        />
      ) : null}
    </div>
  );
}

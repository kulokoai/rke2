"use client";

/**
 * A video result opened in place, at the moment the search found
 * (lib/media/applianceVideo.ts). Same dialog shape as the image viewer:
 * Escape or the backdrop closes it, focus goes back to what opened it.
 * Download stays the explicit, audited way out.
 *
 * WP-OR1: when the appliance doesn't keep the video ("Keep original files"
 * off), it can't play from here. The viewer shows the still for that moment
 * and where the original lives; in the Windows app, "Open original" plays
 * the file itself from that moment.
 */

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { EvidenceImage } from "@/components/media/EvidenceImage";
import { OriginActions } from "@/components/media/OriginActions";
import { documentPreviewUrl } from "@/lib/api/documentsClient";
import { formatMoment, useApplianceVideo } from "@/lib/media/applianceVideo";

export function VideoMomentViewer({
  source,
  moment,
  caption,
  onClose
}: {
  source: string;
  /** Seconds into the video to start at. */
  moment: number | null;
  caption?: string;
  onClose: () => void;
}) {
  const video = useApplianceVideo(source);
  const player = useRef<HTMLVideoElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => opener?.focus();
  }, []);

  if (typeof document === "undefined") return null;
  const name = source.split(/[\\/]/).pop() ?? source;
  const at = moment !== null ? formatMoment(moment) : null;

  return createPortal(
    <div
      className="imageLightboxBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label={at ? `${name} at ${at}` : name}
      onClick={onClose}
    >
      <div className="imageLightbox k-video-viewer" onClick={(event) => event.stopPropagation()}>
        <button
          ref={closeRef}
          type="button"
          className="lightboxClose"
          onClick={onClose}
          aria-label="Close video viewer"
        >
          ×
        </button>
        {video.state === "ready" ? (
          <video
            ref={player}
            className="k-video-player"
            src={video.url}
            controls
            autoPlay
            controlsList="nodownload"
            disablePictureInPicture
            onContextMenu={(event) => event.preventDefault()}
            onLoadedMetadata={() => {
              if (player.current && moment !== null) player.current.currentTime = moment;
            }}
          />
        ) : video.state === "loading" ? (
          <p className="k-result-pending" role="status">
            Loading the video…
          </p>
        ) : (
          <>
            <EvidenceImage
              className="lightboxImage"
              src={documentPreviewUrl(source, moment ?? 0)}
              alt={at ? `${name} at ${at}` : name}
            />
            <p className="k-result-empty" role="status">
              The appliance doesn&apos;t keep this video. Its original is where it was uploaded from.
            </p>
          </>
        )}
        <div className="lightboxCaption">
          <div>{at ? `${name} at ${at}` : name}</div>
          {caption ? <div className="messageImageMeta">{caption}</div> : null}
          {video.state === "ready" ? (
            <a className="lightboxDownload" href={`/api/documents/${encodeURIComponent(source)}`} download>
              Download
            </a>
          ) : null}
          {video.state === "unavailable" ? <OriginActions document={source} at={moment} eager /> : null}
        </div>
      </div>
    </div>,
    document.body
  );
}

"use client";

/**
 * WP-F0D — the in-app image viewer, shared by answer images and photo
 * sources. It replaces "open the /api/ URL", which in the desktop app SAVED
 * the photo to Downloads on a single click (shell/downloads.ts catches every
 * /api/ link).
 *
 * Downloading is still allowed, but only as the explicit Download action,
 * which goes through the audited download route in both the browser and the
 * app. The image comes from the same shared entry as its thumbnail, so
 * opening the viewer is not a second request.
 */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { EvidenceImage } from "@/components/media/EvidenceImage";
import { OriginActions } from "@/components/media/OriginActions";

export type EvidenceItem = {
  /** Appliance URL of the image itself (inline route). */
  src: string;
  alt: string;
  caption?: string | null;
  /** One muted line under the caption: source, page, capture time… */
  meta?: string;
  /** The audited download route. Omitted = no Download action. */
  downloadHref?: string;
  /** WP-OR1: the document this picture is of, to say where its original lives. */
  document?: string;
  /** A face in this photo, in its pixels: outlined, so which face matched is plain. */
  box?: { x_min: number; y_min: number; x_max: number; y_max: number } | null;
};

/** The image, with the face's box drawn over it once its size is known. */
function OutlinedImage({ item }: { item: EvidenceItem }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const box = item.box;
  return (
    <div className="lightboxFrame">
      <EvidenceImage
        className="lightboxImage"
        src={item.src}
        alt={item.alt}
        onLoad={(event) => {
          const img = event.currentTarget;
          setSize({ w: img.naturalWidth, h: img.naturalHeight });
        }}
      />
      {box && size && size.w > 0 && size.h > 0 ? (
        <div
          className="lightboxFaceBox"
          data-testid="face-outline"
          aria-hidden="true"
          style={{
            left: `${(box.x_min / size.w) * 100}%`,
            top: `${(box.y_min / size.h) * 100}%`,
            width: `${((box.x_max - box.x_min) / size.w) * 100}%`,
            height: `${((box.y_max - box.y_min) / size.h) * 100}%`
          }}
        />
      ) : null}
    </div>
  );
}

export function EvidenceLightbox({
  items,
  index,
  onClose,
  onStep
}: {
  items: EvidenceItem[];
  index: number;
  onClose: () => void;
  onStep?: (delta: number) => void;
}) {
  const current = items[index];
  const hasMany = items.length > 1 && Boolean(onStep);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
      else if (hasMany && event.key === "ArrowRight") onStep?.(1);
      else if (hasMany && event.key === "ArrowLeft") onStep?.(-1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasMany, onClose, onStep]);

  // Focus moves into the dialog and back to whatever opened it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => opener?.focus();
  }, []);

  if (!current || typeof document === "undefined") return null;

  return createPortal(
    <div className="imageLightboxBackdrop" role="dialog" aria-modal="true" aria-label={current.alt} onClick={onClose}>
      <div className="imageLightbox" onClick={(event) => event.stopPropagation()}>
        <button
          ref={closeRef}
          type="button"
          className="lightboxClose"
          onClick={onClose}
          aria-label="Close image viewer"
        >
          ×
        </button>
        {hasMany ? (
          <button
            type="button"
            className="lightboxNav lightboxPrev"
            onClick={() => onStep?.(-1)}
            aria-label="Previous image"
          >
            ‹
          </button>
        ) : null}
        {current.box ? (
          <OutlinedImage key={current.src} item={current} />
        ) : (
          <EvidenceImage className="lightboxImage" src={current.src} alt={current.alt} />
        )}
        {hasMany ? (
          <button
            type="button"
            className="lightboxNav lightboxNext"
            onClick={() => onStep?.(1)}
            aria-label="Next image"
          >
            ›
          </button>
        ) : null}
        <div className="lightboxCaption">
          {current.caption ? <div>{current.caption}</div> : null}
          {current.meta || hasMany ? (
            <div className="messageImageMeta">
              {current.meta ?? ""}
              {hasMany ? `${current.meta ? " • " : ""}${index + 1} of ${items.length}` : ""}
            </div>
          ) : null}
          {current.downloadHref ? (
            <a className="lightboxDownload" href={current.downloadHref} download>
              Download
            </a>
          ) : null}
          {current.document ? <OriginActions key={current.document} document={current.document} /> : null}
        </div>
      </div>
    </div>,
    document.body
  );
}

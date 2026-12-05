"use client";

/**
 * WP-F0D — the only way evidence pixels are put on screen.
 *
 * Evidence leaves the appliance through ONE audited route: the explicit
 * Download action (`document.download`). The browser's own exits are closed
 * on the image itself, so they can't become a second, unaudited one:
 *   - no "Save image as…" / "Copy image" (context menu)
 *   - no dragging the picture out to Explorer or the desktop
 * In the desktop app these would write the photo to the workstation with no
 * audit row. Printing and screenshots are deliberately left alone.
 */

import type { ImgHTMLAttributes, SyntheticEvent } from "react";

import { useApplianceImage } from "@/lib/media/applianceImage";

const block = (event: SyntheticEvent) => event.preventDefault();

/** Spread onto any <img> that shows evidence from a blob: URL. */
export const evidenceImageGuards = {
  draggable: false,
  onDragStart: block,
  onContextMenu: block
} as const;

type EvidenceImageProps = Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  "src" | "alt" | "draggable" | "onDragStart" | "onContextMenu"
> & {
  /** The appliance URL (e.g. `/api/documents/x.jpg?inline=1`); null shows nothing. */
  src: string | null;
  alt: string;
  maxBytes?: number;
};

/** Renders nothing until the image has loaded, and nothing if it was refused. */
export function EvidenceImage({ src, alt, maxBytes, ...rest }: EvidenceImageProps) {
  const blobUrl = useApplianceImage(src, maxBytes);
  if (!blobUrl) return null;
  return <img {...rest} alt={alt} src={blobUrl} {...evidenceImageGuards} />;
}

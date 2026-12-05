/** Magnification for the left dock. Slot size is FIXED — only the icon
 *  transforms — so pointer math never chases a growing tray. */

export const DOCK_SLOT_PX = 56;
export const DOCK_GAP_PX = 8;
export const DOCK_PAD_PX = 8;
export const DOCK_MAGNIFY_RADIUS = 1.7;
export const DOCK_MAGNIFY_PEAK = 0.64;

export function dockMagnify(index: number, hoverIndex: number | null): number {
  if (hoverIndex == null) return 1;
  const dist = Math.abs(index - hoverIndex);
  if (dist >= DOCK_MAGNIFY_RADIUS) return 1;
  const t = (Math.cos((dist / DOCK_MAGNIFY_RADIUS) * Math.PI) + 1) / 2;
  return 1 + DOCK_MAGNIFY_PEAK * t;
}

export function dockNamedIndex(hoverIndex: number | null): number | null {
  if (hoverIndex == null) return null;
  return Math.round(hoverIndex);
}

export function dockHoverIndexFromY(
  clientY: number,
  dockTop: number,
  count: number,
  slotPx = DOCK_SLOT_PX,
  gapPx = DOCK_GAP_PX,
  padPx = DOCK_PAD_PX
): number {
  if (count < 1) return 0;
  const stride = slotPx + gapPx;
  if (stride <= 0) return 0;
  const y = clientY - dockTop - padPx;
  return Math.min(count - 1, Math.max(0, (y - slotPx / 2) / stride));
}

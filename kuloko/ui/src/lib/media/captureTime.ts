import type { SourceCapture } from "@/lib/types/query";

/** "18 Oct 2026, 7:42 PM" from a camera wall-clock string, with no time-zone
 *  conversion: the string is parsed and printed in the same local frame.
 *  (Moved out of KulokoChatShell in WP-F1P; re-exported there.) */
export function formatCaptureLocal(local: string): string {
  const d = new Date(local);
  if (Number.isNaN(d.getTime())) return local;
  return formatLocalMoment(d);
}

/** The same format for a moment already parsed in the local frame. */
export function formatLocalMoment(d: Date): string {
  return d.toLocaleString(undefined, {
    day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit"
  });
}

/** The WP-V3a capture line: when, by whose clock, and who said so. */
export function captureLine(capture?: SourceCapture): string {
  return capture
    ? `Taken ${formatCaptureLocal(capture.local)} by the camera's clock` +
        (capture.source === "operator" ? " (entered by the uploader)" : "") +
        (capture.camera ? ` · ${capture.camera}` : "")
    : "Time taken not recorded";
}

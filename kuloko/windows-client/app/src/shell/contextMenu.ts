/**
 * WP-F0D — WebView2's own right-click menu.
 *
 * Left alone, it offers "Save image as…", "Copy image", "Save as" and
 * "Inspect" over anything in the window: unaudited ways for a photo the
 * appliance showed to end up on the workstation. Evidence leaves through the
 * explicit Download action (audited, shell/downloads.ts) and nowhere else.
 *
 * The native menu therefore appears only where it does an editing job: in a
 * text field (cut / copy / paste / spelling), or over selected text (copy).
 * Never over an image or video. Printing (Ctrl+P) is allowed and is not
 * touched here (decision 2026-10-26).
 *
 * No Tauri import, so ui/'s test suite can load this module directly.
 */

const MEDIA = "img, video, canvas, picture, svg";
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export function allowsNativeContextMenu(target: EventTarget | null, selectedText: string): boolean {
  if (target instanceof Element) {
    if (target.closest(MEDIA)) return false;
    if (target.closest(EDITABLE)) return true;
  }
  return selectedText.trim().length > 0;
}

export function installContextMenuPolicy() {
  document.addEventListener(
    "contextmenu",
    (event) => {
      const selected = window.getSelection()?.toString() ?? "";
      if (!allowsNativeContextMenu(event.target, selected)) event.preventDefault();
    },
    true,
  );
}

import type { KeyboardEvent } from "react";

/**
 * One keyboard rule for every query box (Home's Ask, the chat composer):
 *
 *   Enter               -> send
 *   Ctrl/Cmd + Enter    -> new line
 *   Shift + Enter       -> new line (the browser's own behaviour)
 *
 * IME composition (e.g. Japanese input) is left alone: Enter there confirms a
 * candidate, and sending mid-composition would submit half a word.
 *
 * Ctrl+Enter inserts nothing by default in a textarea, so the newline is
 * written explicitly — through `setValue`, because the boxes are controlled
 * React inputs and a DOM-only edit would be overwritten on the next render.
 */
export function handleComposerKeyDown(
  event: KeyboardEvent<HTMLTextAreaElement>,
  send: () => void,
  setValue: (next: string) => void
): void {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;

  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    const el = event.currentTarget;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    setValue(el.value.slice(0, start) + "\n" + el.value.slice(end));
    // Restore the caret after React re-renders with the new value.
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + 1;
    });
    return;
  }

  if (event.shiftKey || event.altKey) return;

  event.preventDefault();
  send();
}

/** Grow a textarea with its content, up to `max` px, then scroll inside it. */
export function autoGrow(el: HTMLTextAreaElement | null, max = 220): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
}

export const COMPOSER_KEY_HINT = "Enter to send · Ctrl+Enter for a new line";

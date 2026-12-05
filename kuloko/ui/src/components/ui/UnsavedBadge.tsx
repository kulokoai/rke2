"use client";

/**
 * WP-UX2.1a (UX2.1a-β) — the visible half of the one dirty-state mechanism.
 * Every site that uses `useDirtyState` shows THIS, so "you have unsaved work"
 * looks the same everywhere. β asks for an indicator plus a confirm on
 * destructive navigation; this is the indicator.
 *
 * Renders nothing when clean — the badge appearing IS the signal.
 */

export function UnsavedBadge({ dirty }: { dirty: boolean }) {
  if (!dirty) return null;
  return (
    <span
      className="k-chip k-chip-amber"
      data-testid="unsaved-badge"
      title="These changes have not been saved yet."
    >
      Unsaved changes
    </span>
  );
}

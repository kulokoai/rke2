"use client";

/**
 * WP-F1P — the capture-time window read from the question, shown before
 * Send. Clicking it hands the window to the Advanced filters to edit; ✕
 * drops it for this question.
 */

import type { CaptureWindow } from "@/lib/search/timePhrase";

export function TimeChip({
  window,
  onEdit,
  onRemove,
  disabled
}: {
  window: CaptureWindow;
  /** Absent while Advanced is hidden: the window is shown, not edited. */
  onEdit?: () => void;
  onRemove: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="timeChip" data-testid="time-chip">
      {onEdit ? (
        <button
          type="button"
          className="timeChipLabel"
          onClick={onEdit}
          disabled={disabled}
          title="Edit this time window in Advanced"
        >
          {window.label}
        </button>
      ) : (
        <span className="timeChipLabel">{window.label}</span>
      )}
      <button
        type="button"
        className="timeChipRemove"
        onClick={onRemove}
        disabled={disabled}
        aria-label="Remove the time window"
        title="Search any time instead"
      >
        ✕
      </button>
    </div>
  );
}

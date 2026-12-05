"use client";

import { useEffect, useState } from "react";
import { clampTopK, TOP_K_MAX, TOP_K_MIN } from "@/lib/query/topKConfig";

// CHT-11: "Top K" and "chunks" mean nothing to a records clerk.
const HELP =
  "How many matching passages Kuloko reads before answering. More can find more, but is slower; the default suits most questions.";

export function TopKSelector({
  value,
  onChange,
  disabled,
  savedValue,
  onSaveDefault
}: {
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  /** The user's saved default; when the box differs, offer Save / Reset. */
  savedValue?: number;
  onSaveDefault?: () => void;
}) {
  // CHT-11: the box may hold an empty or partial value while typing; it is
  // clamped on blur, so a backspace no longer snaps straight back to 30.
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  function commit() {
    const parsed = Number.parseInt(draft, 10);
    const next = Number.isFinite(parsed) ? clampTopK(parsed) : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  }

  const differs = typeof savedValue === "number" && value !== savedValue;

  return (
    <span className="topKSelectorWrap">
      <label className="topKSelector">
        <span className="topKSelectorLabel">Passages to search</span>
        <input
          type="number"
          min={TOP_K_MIN}
          max={TOP_K_MAX}
          step={1}
          value={draft}
          disabled={disabled}
          aria-label="Passages to search (Top K)"
          title={HELP}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
        />
      </label>
      {differs ? (
        <span className="gapChatTopKActions">
          {onSaveDefault ? (
            <button
              type="button"
              className="gapChatLinkButton"
              disabled={disabled}
              onClick={onSaveDefault}
            >
              Save as my default
            </button>
          ) : null}
          <button
            type="button"
            className="gapChatLinkButton"
            disabled={disabled}
            onClick={() => onChange(savedValue as number)}
          >
            Reset to default
          </button>
        </span>
      ) : null}
    </span>
  );
}

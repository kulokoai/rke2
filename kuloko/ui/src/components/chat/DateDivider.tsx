"use client";

import { formatDateDividerLabel, type TimestampInput } from "@/lib/chat/timestamps";

interface DateDividerProps {
  date: TimestampInput;
}

/**
 * Sticky-ish date heading inserted between consecutive messages from
 * different local-calendar days. "Today", "Yesterday", weekday, or full date.
 */
export function DateDivider({ date }: DateDividerProps) {
  const label = formatDateDividerLabel(date);
  if (!label) return null;
  return (
    <div className="dateDivider" role="separator" aria-label={label}>
      <span className="dateDividerLabel">{label}</span>
    </div>
  );
}

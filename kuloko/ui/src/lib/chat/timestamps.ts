export type TimestampInput = string | number | Date;

const MESSAGE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit"
});

const MESSAGE_DATE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit"
});

const MESSAGE_FULL_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit"
});

const DIVIDER_SAME_YEAR_FORMAT = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric"
});

const DIVIDER_FULL_FORMAT = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric"
});

function toDate(input: TimestampInput): Date | null {
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

function startOfLocalDay(date: Date): number {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

function dayDelta(reference: Date, target: Date): number {
  const referenceMs = startOfLocalDay(reference);
  const targetMs = startOfLocalDay(target);
  return Math.round((referenceMs - targetMs) / 86_400_000);
}

/**
 * Stable per-local-day key used to group consecutive messages so date dividers
 * can be inserted between groups. Format: YYYY-MM-DD in the viewer's local zone.
 */
export function localDayKey(input: TimestampInput): string {
  const date = toDate(input);
  if (!date) return "";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Tight subtext shown below a chat bubble. Today => "3:42 PM"; same year =>
 * "May 15, 3:42 PM"; otherwise "May 15, 2024, 3:42 PM".
 */
export function formatMessageTime(
  input: TimestampInput,
  now: TimestampInput = new Date()
): string {
  const date = toDate(input);
  if (!date) return "";
  const reference = toDate(now) ?? new Date();

  if (dayDelta(reference, date) === 0) {
    return MESSAGE_TIME_FORMAT.format(date);
  }
  if (date.getFullYear() === reference.getFullYear()) {
    return MESSAGE_DATE_TIME_FORMAT.format(date);
  }
  return MESSAGE_FULL_FORMAT.format(date);
}

/**
 * Heading label for the divider that separates messages from different days.
 * "Today" / "Yesterday" / "Friday, May 15" / "Friday, May 15, 2024".
 */
export function formatDateDividerLabel(
  input: TimestampInput,
  now: TimestampInput = new Date()
): string {
  const date = toDate(input);
  if (!date) return "";
  const reference = toDate(now) ?? new Date();
  const delta = dayDelta(reference, date);

  if (delta === 0) return "Today";
  if (delta === 1) return "Yesterday";
  if (date.getFullYear() === reference.getFullYear()) {
    return DIVIDER_SAME_YEAR_FORMAT.format(date);
  }
  return DIVIDER_FULL_FORMAT.format(date);
}

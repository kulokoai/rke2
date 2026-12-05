/**
 * WP-F1P — "Oct 18 evening" → a capture-time window, deterministically.
 *
 * The result becomes an editable chip in the composer ("Taken 18 Oct 2026 ·
 * 17:00–21:00 · camera clock") and, on Send, the existing `captured_from` /
 * `captured_to` filters (WP-V3a). It is always shown before it is used, and
 * the user can remove or edit it. No model is involved.
 *
 * Times are the CAMERA's wall clock, the same frame the filter uses: no time
 * zone is implied. Boundaries are local minutes ("YYYY-MM-DDTHH:MM"); a `to`
 * minute is inclusive on the appliance (query_filters.parse_local_boundary).
 *
 * Only phrases anchored to a day are read. A time with no day ("after 6pm")
 * gives no chip: guessing the day would search the wrong one silently.
 */

export interface CaptureWindow {
  from: string;
  to: string;
  label: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";

const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/;
const MONTH_DAY = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, "i");
const DAY_MONTH = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4}))?\\b`, "i");

const PARTS: Record<string, [string, string]> = {
  morning: ["06:00", "11:59"],
  afternoon: ["12:00", "16:59"],
  evening: ["17:00", "20:59"],
  night: ["21:00", "23:59"],
  tonight: ["17:00", "23:59"]
};

type Day = { y: number; m: number; d: number };

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function iso(day: Day): string {
  return `${day.y}-${pad(day.m + 1)}-${pad(day.d)}`;
}

function valid(y: number, m: number, d: number): boolean {
  const date = new Date(y, m, d);
  return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d;
}

function monthIndex(word: string): number {
  return MONTHS.indexOf(word.slice(0, 3).toLowerCase());
}

function addDays(now: Date, delta: number): Day {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta);
  return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
}

/** No year given: this year, unless that lands more than a day in the future. */
function inferYear(m: number, d: number, now: Date): number {
  const y = now.getFullYear();
  const candidate = new Date(y, m, d);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return candidate > tomorrow ? y - 1 : y;
}

function findDay(text: string, now: Date): { day: Day; matched: string } | null {
  const lower = text.toLowerCase();
  if (/\blast night\b/.test(lower)) return { day: addDays(now, -1), matched: "last night" };
  if (/\byesterday\b/.test(lower)) return { day: addDays(now, -1), matched: "yesterday" };
  if (/\b(today|tonight|this (morning|afternoon|evening))\b/.test(lower)) {
    return { day: addDays(now, 0), matched: "today" };
  }
  let m = ISO_DATE.exec(text);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    if (valid(y, mo, d)) return { day: { y, m: mo, d }, matched: m[0] };
  }
  m = MONTH_DAY.exec(text);
  if (m) {
    const mo = monthIndex(m[1]);
    const d = Number(m[2]);
    const y = m[3] ? Number(m[3]) : inferYear(mo, d, now);
    if (valid(y, mo, d)) return { day: { y, m: mo, d }, matched: m[0] };
  }
  m = DAY_MONTH.exec(text);
  if (m) {
    const d = Number(m[1]);
    const mo = monthIndex(m[2]);
    const y = m[3] ? Number(m[3]) : inferYear(mo, d, now);
    if (valid(y, mo, d)) return { day: { y, m: mo, d }, matched: m[0] };
  }
  return null;
}

function to24(hour: number, minute: number, meridiem: string | undefined): [number, number] | null {
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.toLowerCase() === "pm";
    return [hour % 12 + (pm ? 12 : 0), minute];
  }
  return hour <= 23 ? [hour, minute] : null;
}

function hhmm([h, m]: [number, number]): string {
  return `${pad(h)}:${pad(m)}`;
}

const RANGE =
  /\b(?:between|from)?\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|—|to|and|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
const AFTER = /\b(?:after|since)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
const BEFORE = /\b(?:before|until)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
const AROUND = /\b(?:around|about|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;

function findTime(rest: string): [string, string] | null {
  let m = RANGE.exec(rest);
  if (m) {
    const explicit = Boolean(m[3] || m[6] || m[2] || m[5] || /between|from/i.test(m[0]));
    // "5 and 9" alone is too ambiguous (am? pm? a count?) — needs am/pm, a
    // colon, or "between/from".
    if (explicit) {
      const endMer = m[6];
      const startMer = m[3] ?? (endMer && Number(m[1]) <= Number(m[4]) ? endMer : undefined);
      const start = to24(Number(m[1]), Number(m[2] ?? 0), startMer);
      const end = to24(Number(m[4]), Number(m[5] ?? 0), endMer);
      if (start && end && start[0] * 60 + start[1] <= end[0] * 60 + end[1]) {
        return [hhmm(start), hhmm(end)];
      }
    }
  }
  m = AROUND.exec(rest);
  if (m) {
    const t = to24(Number(m[1]), Number(m[2] ?? 0), m[3]);
    if (t) {
      const lo = Math.max(0, t[0] * 60 + t[1] - 60);
      const hi = Math.min(23 * 60 + 59, t[0] * 60 + t[1] + 60);
      return [hhmm([Math.floor(lo / 60), lo % 60]), hhmm([Math.floor(hi / 60), hi % 60])];
    }
  }
  m = AFTER.exec(rest);
  if (m) {
    const t = to24(Number(m[1]), Number(m[2] ?? 0), m[3]);
    if (t) return [hhmm(t), "23:59"];
  }
  m = BEFORE.exec(rest);
  if (m) {
    const t = to24(Number(m[1]), Number(m[2] ?? 0), m[3]);
    if (t && t[0] * 60 + t[1] > 0) {
      const last = t[0] * 60 + t[1] - 1;
      return ["00:00", hhmm([Math.floor(last / 60), last % 60])];
    }
  }
  const lower = rest.toLowerCase();
  if (/\blast night\b/.test(lower)) return PARTS.night;
  for (const part of ["morning", "afternoon", "evening", "tonight", "night"]) {
    if (new RegExp(`\\b${part}\\b`).test(lower)) return PARTS[part];
  }
  return null;
}

/** Read a capture window from a question, or null when it names no day. */
export function parseTimePhrase(text: string, now: Date = new Date()): CaptureWindow | null {
  const found = findDay(text, now);
  if (!found) return null;
  const { day } = found;
  // Times are read from the text WITHOUT the date, so "2026-10-18" or
  // "18 Oct" never read as an hour range.
  const rest = found.matched === "last night" ? text : text.replace(found.matched, " ");
  const time = findTime(rest);
  const date = iso(day);
  const dayLabel = `${day.d} ${MONTH_LABELS[day.m]} ${day.y}`;
  if (!time) {
    return {
      from: `${date}T00:00`,
      to: `${date}T23:59`,
      label: `Taken ${dayLabel} · all day · camera clock`
    };
  }
  return {
    from: `${date}T${time[0]}`,
    to: `${date}T${time[1]}`,
    label: `Taken ${dayLabel} · ${time[0]}–${time[1]} · camera clock`
  };
}

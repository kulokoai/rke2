/** Home landing (Phase 2). The question is handed to /chat via sessionStorage;
 * /chat starts a NEW conversation and sends it immediately. The conversation
 * is created by that send, alongside its first message, so it is never an
 * empty orphan. */

export const LANDING_DRAFT_KEY = "kuloko.chatDraft";
export const LANDING_RECENT_LIMIT = 6;

export function greetingForHour(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

export function formatRecentWhen(iso: string, now = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const deltaMs = now.getTime() - then.getTime();
  const deltaMin = Math.floor(deltaMs / 60000);
  if (deltaMin < 1) return "Just now";
  if (deltaMin < 60) return `${deltaMin}m ago`;
  const deltaHr = Math.floor(deltaMin / 60);
  if (deltaHr < 24) return `${deltaHr}h ago`;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startThen = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const dayDiff = Math.round((startToday - startThen) / 86400000);
  if (dayDiff === 1) return "Yesterday";
  return then.toLocaleDateString("en-CA", { month: "short", day: "numeric" });
}

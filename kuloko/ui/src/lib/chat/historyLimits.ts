/** Chat history limits baked at UI build time from auto/custom.conf via deploy.sh. */

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const HISTORY_MAX_MESSAGES = envInt("NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES", 6);
export const HISTORY_USER_CHARS = envInt("NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS", 500);
export const HISTORY_ASSISTANT_CHARS = envInt("NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS", 700);
export const HISTORY_TOTAL_CHARS = envInt("NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS", 2400);

export const DEFAULT_TOP_K = 30;
export const TOP_K_MIN = 1;
// Must match the gateway's `top_k` bound (backend routers/gateway.py, le=200).
export const TOP_K_MAX = 200;

export function clampTopK(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TOP_K;
  return Math.max(TOP_K_MIN, Math.min(TOP_K_MAX, Math.round(value)));
}

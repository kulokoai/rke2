/**
 * Phase 1 screens whose old BFF backends are retired. Middleware bounces
 * these home instead of rendering a broken page.
 *
 * `/dashboard/[id]` is the generated chat-dashboard view (sessionStorage) and
 * is NOT parked. The usage/system metric dashboards stay parked.
 */
export const PARKED_PREFIXES = ["/dev", "/settings", "/admin/developer-keys"] as const;

const PARKED_DASHBOARD_EXACT = new Set(["/dashboard"]);
const PARKED_DASHBOARD_PREFIXES = ["/dashboard/usage", "/dashboard/system"];

export function isParkedPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (PARKED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) {
    return true;
  }
  if (PARKED_DASHBOARD_EXACT.has(path)) return true;
  return PARKED_DASHBOARD_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

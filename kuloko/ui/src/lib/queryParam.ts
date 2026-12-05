/**
 * UI gap audit SYS-05 — read one filter value from the page's query string,
 * so a dashboard tile can deep-link into a filtered screen. Read once, at
 * mount, from window.location (no useSearchParams, which would force a
 * Suspense boundary onto every page that uses it). `allowed` bounds what a
 * hand-typed URL can set; anything else is ignored.
 */
export function initialQueryParam(name: string, allowed?: readonly string[]): string {
  if (typeof window === "undefined") return "";
  try {
    const value = new URLSearchParams(window.location.search).get(name) ?? "";
    if (allowed && !allowed.includes(value)) return "";
    return value;
  } catch {
    return "";
  }
}

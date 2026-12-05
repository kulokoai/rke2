/**
 * Which `/api/` path a click on a link asks to download, if any.
 *
 * Split out of downloads.ts (WP-F0D) so the rule can be tested without the
 * Tauri runtime: ui/'s test suite loads this module directly.
 */

/** Left click (`click`) or middle click (`auxclick`); never right click. */
const DOWNLOAD_BUTTONS = new Set([0, 1]);

export function apiDownloadPath(event: MouseEvent, pageUrl: string): string | null {
  if (event.defaultPrevented || !DOWNLOAD_BUTTONS.has(event.button)) return null;
  const target = event.target;
  if (!(target instanceof Element)) return null;
  const anchor = target.closest("a[href]");
  if (!(anchor instanceof HTMLAnchorElement)) return null;
  const url = new URL(anchor.href, pageUrl);
  if (url.origin !== new URL(pageUrl).origin || !url.pathname.startsWith("/api/")) return null;
  return url.pathname + url.search;
}

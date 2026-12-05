/**
 * Which appliance this interface is talking to — the seam between the About
 * box and the Windows app.
 *
 * In the browser the appliance serves this page, so its address is the page's
 * own origin. The Windows app replaces this module at build time (a Vite alias
 * in windows-client/app/vite.config.ts) with one that asks the app for the
 * address its installer configured; there the page's origin is the app.
 */
export async function applianceAddress(): Promise<string | null> {
  return typeof window === "undefined" ? null : window.location.origin;
}

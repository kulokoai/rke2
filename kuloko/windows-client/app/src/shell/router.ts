/**
 * The app's router: the browser History API and nothing else.
 *
 * Next.js's App Router did three things for the web UI's client components —
 * a current location, `push`/`replace`, and `<Link>`. That is all this is.
 * Real paths (`/chat`, `/admin/users`) rather than hash routes, so every ui
 * module that reads `window.location.pathname` keeps working unchanged, and
 * a full reload (the UI does `window.location.assign` after sign-in) lands
 * back on the same screen because the app serves index.html for every path.
 */

import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const CHANGE = "kuloko:navigate";

function notify() {
  for (const l of listeners) l();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", notify);
  window.addEventListener(CHANGE, notify);
}

export function navigate(href: string, opts: { replace?: boolean } = {}) {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin) {
    // The app has no business navigating anywhere else.
    return;
  }
  const target = url.pathname + url.search + url.hash;
  if (opts.replace) window.history.replaceState(null, "", target);
  else window.history.pushState(null, "", target);
  window.dispatchEvent(new Event(CHANGE));
  if (!opts.replace) window.scrollTo(0, 0);
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const snapshot = () => window.location.pathname + window.location.search;

/** `pathname + search`, re-rendering on every navigation. */
export function useLocation(): string {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

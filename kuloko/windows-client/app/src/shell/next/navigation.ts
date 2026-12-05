/**
 * Stand-in for `next/navigation` — the subset the web UI uses:
 * `useRouter().push/replace`, `usePathname`, `useSearchParams`.
 */

import { useMemo } from "react";
import { navigate, useLocation } from "../router";

export function useRouter() {
  return useMemo(
    () => ({
      push: (href: string) => navigate(href),
      replace: (href: string) => navigate(href, { replace: true }),
      back: () => window.history.back(),
      forward: () => window.history.forward(),
      refresh: () => window.location.reload(),
      prefetch: () => {},
    }),
    [],
  );
}

export function usePathname(): string {
  const loc = useLocation();
  return loc.split("?")[0];
}

export function useSearchParams(): URLSearchParams {
  const loc = useLocation();
  const search = loc.includes("?") ? loc.slice(loc.indexOf("?")) : "";
  return useMemo(() => new URLSearchParams(search), [search]);
}

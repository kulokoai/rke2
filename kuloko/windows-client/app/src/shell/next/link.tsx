/**
 * Stand-in for `next/link`: a real `<a href>` (so the navigation guard's
 * capture-phase listener and every accessibility affordance see an ordinary
 * link) that routes in-app on a plain left click.
 *
 * The guard (`ui/src/lib/navigationGuard.tsx`) cancels a click with
 * preventDefault when a screen has unsaved changes; that is honoured here by
 * doing nothing when the event arrives already prevented.
 */

import { forwardRef, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { navigate } from "../router";

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string | { pathname?: string; query?: Record<string, string> };
  prefetch?: boolean | null;
  replace?: boolean;
  scroll?: boolean;
};

function toHref(href: Props["href"]): string {
  if (typeof href === "string") return href;
  const qs = href.query ? `?${new URLSearchParams(href.query)}` : "";
  return `${href.pathname ?? ""}${qs}`;
}

const Link = forwardRef<HTMLAnchorElement, Props>(function Link(
  { href, prefetch: _prefetch, replace, scroll: _scroll, onClick, ...rest },
  ref,
) {
  const target = toHref(href);
  function handle(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (rest.target && rest.target !== "_self") return;
    event.preventDefault();
    navigate(target, { replace });
  }
  return <a ref={ref} href={target} onClick={handle} {...rest} />;
});

export default Link;

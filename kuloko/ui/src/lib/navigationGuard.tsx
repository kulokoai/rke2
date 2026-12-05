"use client";

/**
 * WP-UX2.1a-1 (β′) — ONE navigation interception point for the whole app.
 *
 * WHY THIS EXISTS
 * WP-UX2.1a built `useDirtyState` and wired its confirm into in-component
 * handlers — `← Library`, the group switch, the picker's close. 38 vitest specs
 * passed. Then the hand check clicked the **left nav** and lost an
 * administrator's ticked permissions with no warning at all
 * (`WP-UX2.1a_HandCheck_Findings.md` F2). The mechanism was real; nothing
 * invoked it on the way people actually leave a screen.
 *
 * The nav is `next/link` end to end (`AppSidebar.tsx` — 10 destinations plus
 * per-conversation history links), so a route change never touches any of the
 * component handlers. See `WP-UX2.1a-1_Assumptions_Confirmed.md` §8.3.
 *
 * THE SHAPE, and why it is not a wrapper component
 * A `<GuardedLink>` would mean editing every call site and would be forgotten at
 * the eleventh. Instead this installs a SINGLE capture-phase click listener and
 * keeps a registry of blockers. `useDirtyState` registers itself, so every
 * screen already using the hook inherits route-change protection with no
 * per-screen code — the same discipline as UX1-ε's single 401 interceptor.
 *
 * Still NO `beforeunload`, per UX2.1a-β: unstyleable, fires on legitimate
 * navigation, and users learn to dismiss it.
 *
 * KNOWN LIMITATION, deliberately not half-built: the browser BACK button is not
 * intercepted. Without `beforeunload` that means reacting to `popstate` after
 * history has already moved and pushing a compensating entry, which leaves a
 * visibly broken history stack. Logged in the findings rather than faked.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  type ReactNode
} from "react";

/** Returns true if it is safe to navigate away; false cancels the navigation. */
export type NavigationBlocker = () => boolean;

interface NavigationGuardApi {
  /** Register a blocker; returns the unregister function. */
  register: (blocker: NavigationBlocker) => () => void;
  /**
   * Ask every registered blocker. True = safe to proceed. Call this before any
   * PROGRAMMATIC navigation (`router.push`), which no click listener can see.
   */
  confirmNavigation: () => boolean;
}

/**
 * Default is a permissive no-op so a screen rendered OUTSIDE the provider — a
 * unit test mounting `GroupsScreen` on its own, for instance — behaves exactly
 * as before instead of throwing. The provider is what adds enforcement.
 */
const NavigationGuardContext = createContext<NavigationGuardApi>({
  register: () => () => {},
  confirmNavigation: () => true
});

export function useNavigationGuard(): NavigationGuardApi {
  return useContext(NavigationGuardContext);
}

/**
 * True for a click that should NOT be treated as in-app navigation: modified
 * clicks (open-in-new-tab), non-primary buttons, downloads, new-tab targets,
 * external origins, and pure in-page anchors.
 */
function isPlainInAppNavigation(event: MouseEvent, anchor: HTMLAnchorElement): boolean {
  if (event.defaultPrevented) return false;
  if (event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download")) return false;

  const href = anchor.getAttribute("href");
  if (!href || href.startsWith("#")) return false;

  // Resolve against the current document so relative hrefs work.
  let url: URL;
  try {
    url = new URL(anchor.href, window.location.href);
  } catch {
    return false;
  }
  if (url.origin !== window.location.origin) return false;

  // Navigating to where you already are loses nothing.
  if (url.pathname === window.location.pathname && url.search === window.location.search) {
    return false;
  }
  return true;
}

export function NavigationGuardProvider({ children }: { children: ReactNode }) {
  // A Set in a ref: registration must not re-render, and the listener must
  // always see the current membership without being re-subscribed.
  const blockersRef = useRef<Set<NavigationBlocker>>(new Set());

  const register = useCallback((blocker: NavigationBlocker) => {
    blockersRef.current.add(blocker);
    return () => {
      blockersRef.current.delete(blocker);
    };
  }, []);

  const confirmNavigation = useCallback(() => {
    // Every blocker gets asked, but the FIRST refusal stops the walk — two
    // confirm dialogs for one click would be worse than none.
    for (const blocker of blockersRef.current) {
      if (!blocker()) return false;
    }
    return true;
  }, []);

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (blockersRef.current.size === 0) return; // nothing dirty: zero cost
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (!isPlainInAppNavigation(event, anchor)) return;

      if (!confirmNavigation()) {
        // All three are needed: preventDefault stops the browser, and the two
        // stops keep Next's own capture-phase Link handler from routing anyway.
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }
    }

    // CAPTURE phase, so this runs before next/link's handler rather than after
    // the route change has already been committed.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [confirmNavigation]);

  return (
    <NavigationGuardContext.Provider value={{ register, confirmNavigation }}>
      {children}
    </NavigationGuardContext.Provider>
  );
}

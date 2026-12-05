"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, type ReactNode } from "react";
import { useApplianceProfile } from "@/lib/applianceProfile";
import { useAuth, useSession } from "@/components/providers/AuthSessionProvider";
import { ApplianceStatusLight } from "@/components/chrome/ApplianceStatusLight";
import { ConnectionBadge } from "@/components/chrome/ConnectionBadge";
import { OsAccountMenu } from "@/components/chrome/OsAccountMenu";
import { OsNotifications } from "@/components/chrome/OsNotifications";
import { SidebarChrome } from "@/components/chrome/SidebarChrome";
import { SidebarHistory } from "@/components/chrome/SidebarHistory";
import { AdminFloorBanner } from "@/components/ui/StandingBanner";
import {
  NavigationGuardProvider,
  useNavigationGuard
} from "@/lib/navigationGuard";

/**
 * WP-UX2.1a-1 (β′): the guard is mounted HERE because this shell wraps
 * `{children}` on all nav-reachable routes — it is the only component every
 * screen the sidebar can navigate from has in common. One interception point,
 * not one per screen. `useDirtyState` registers itself with it, so no screen
 * needs to know it exists.
 *
 * WP-S1: the shell of the one search screen. The sidebar holds the search
 * history (for callers who keep one) and the tools; the top bar the appliance
 * status, notifications and account. New search stays a BUTTON that asks the
 * guard before router.push; sidebar entries are plain anchors, which the
 * guard's click listener already intercepts.
 */
export function AppSidebarShell({ children }: { children: ReactNode }) {
  return (
    <NavigationGuardProvider>
      <AppSidebarShellInner>{children}</AppSidebarShellInner>
    </NavigationGuardProvider>
  );
}

/** useSearchParams needs a Suspense boundary of its own in the app router. */
function HistoryForRoute() {
  const params = useSearchParams();
  return <SidebarHistory activeId={params.get("conversationId")} />;
}

function AppSidebarShellInner({ children }: { children: ReactNode }) {
  const router = useRouter();
  // New search is a BUTTON calling router.push, so the click listener cannot
  // see it. Programmatic navigation has to ask explicitly.
  const { confirmNavigation } = useNavigationGuard();
  const pathname = usePathname();
  const { data: session } = useSession();
  // WP-UX5 (UX5-γ): `me` carries admin_count for entitled callers.
  const { me, hasPerm } = useAuth();

  // WP-AC5F-1: on a fresh appliance the administrator is taken to the first
  // run until it is done or skipped (never on an appliance that has data:
  // migration 0036 marks those 'skipped').
  const profile = useApplianceProfile();
  const firstRunPending = profile?.first_run === "pending" && hasPerm("policies.manage");
  useEffect(() => {
    if (firstRunPending && pathname !== "/setup") router.replace("/setup");
  }, [firstRunPending, pathname, router]);

  function onNewSearch() {
    // WP-UX2.1a-1 (β′): asked first — declining keeps the user where they are.
    if (!confirmNavigation()) return;
    // WP-S1: nothing is created until the first question is sent (the chat
    // screen creates the conversation then), so declining or leaving leaves
    // no empty "New chat" behind. The nonce makes a repeat click a change.
    router.push(`/?new=${Date.now()}`);
  }

  return (
    <SidebarChrome
      pathname={pathname}
      hasPerm={hasPerm}
      extraAction={{ label: "New search", onClick: onNewSearch }}
      history={
        // CHT-02: without query.history.view nothing is saved, so no list.
        hasPerm("query.history.view") ? (
          <Suspense fallback={null}>
            <HistoryForRoute />
          </Suspense>
        ) : null
      }
      account={
        <>
          {/* Desktop only: which appliance and versions, on every screen. */}
          <ConnectionBadge />
          <ApplianceStatusLight hasPerm={hasPerm} />
          {/* The notification area: long-running work started on any screen
              (uploads, workstation prep, agent runs) reports here, so it is
              visible from every screen this shell wraps. */}
          <OsNotifications />
          <OsAccountMenu username={session?.user?.username} showIdentity />
        </>
      }
    >
      {/* WP-UX5 (UX5-γ): mounted HERE for the same reason the navigation guard
          is — this shell wraps {children} on all nav-reachable routes, so
          one mount makes the banner app-wide instead of per-screen. It renders
          nothing unless the appliance is below the administrator floor, and
          nothing at all for callers without groups.manage (the API omits the
          count for them). */}
      <main className={pathname === "/" ? "chatMain chatMain--landing" : "chatMain"}>
        <AdminFloorBanner adminCount={me?.admin_count} />
        {children}
      </main>
    </SidebarChrome>
  );
}

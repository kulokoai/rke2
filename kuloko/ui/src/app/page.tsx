"use client";

/**
 * WP-S1: Kuloko opens on the search. There is no separate Home page: a caller
 * who can search (query.run) lands on the start of the one search screen,
 * with their history in the sidebar. A caller who can't still lands somewhere
 * useful (SYS-20): OsHomeLanding's list of the apps they hold. The appliance
 * dashboard stays at /appliance.
 */
import { Suspense } from "react";
import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { KulokoChatShell } from "@/components/chat/KulokoChatShell";
import { OsHomeLanding } from "@/components/chrome/OsHomeLanding";
import { useAuth } from "@/components/providers/AuthSessionProvider";

function StartScreen() {
  const { status, hasPerm } = useAuth();
  // Nothing until the appliance has said who this is: never flash the apps
  // list at someone who can search, or the search at someone who can't.
  if (status === "loading") return null;
  return hasPerm("query.run") ? (
    <Suspense>
      <KulokoChatShell start />
    </Suspense>
  ) : (
    <OsHomeLanding />
  );
}

export default function HomePage() {
  return (
    <AppSidebarShell>
      <StartScreen />
    </AppSidebarShell>
  );
}

"use client";

/**
 * Which appliance, which versions — always on screen in the Windows app, for
 * QA and support ("which box is this, running what?"). The desktop's page
 * origin is the app itself, so nothing else on screen says where it is
 * connected. The browser build shows nothing here: the address bar already
 * names the appliance, and About carries the versions.
 *
 * The appliance's version comes from GET /api/version (RELEASING.md §2), which
 * needs no session, so the sign-in screen can show it too.
 */

import { useEffect, useState } from "react";

import { applianceAddress } from "@/lib/applianceAddress";
import { desktopVersion, uiBuild } from "@/lib/version";

export interface ApplianceIdentity {
  /** Full URL, e.g. https://query.rag.local; null when none is configured. */
  address: string | null;
  /** null until answered, or when the appliance doesn't report one. */
  version: string | null;
  apiLevel: number | null;
}

export function useApplianceIdentity(): ApplianceIdentity {
  const [identity, setIdentity] = useState<ApplianceIdentity>({
    address: null,
    version: null,
    apiLevel: null
  });
  useEffect(() => {
    let alive = true;
    void applianceAddress().then((address) => {
      if (alive) setIdentity((prev) => ({ ...prev, address }));
    });
    fetch("/api/version")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { version?: unknown; api_level?: unknown } | null) => {
        if (!alive || !body) return;
        setIdentity((prev) => ({
          ...prev,
          version: typeof body.version === "string" ? body.version : null,
          apiLevel: typeof body.api_level === "number" ? body.api_level : null
        }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return identity;
}

/** "https://query.rag.local:8443/" → "query.rag.local:8443" */
export function hostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

/** One line: "query.rag.local · Appliance v0.1.0 (API 3) · Desktop v0.1.0". */
export function describeConnection({ address, version, apiLevel }: ApplianceIdentity): string {
  const parts = [address ? hostOf(address) : "No appliance configured"];
  if (version) parts.push(`Appliance v${version}${apiLevel !== null ? ` (API ${apiLevel})` : ""}`);
  // The build id, not just the version: every desktop build is v0.1.0, so
  // only the id tells QA whether a workstation runs the newest one.
  if (desktopVersion) parts.push(`Desktop v${desktopVersion}${uiBuild.id ? ` (build ${uiBuild.id})` : ""}`);
  return parts.join(" · ");
}

export function ConnectionBadge() {
  // desktopVersion is fixed at build time, so the browser build never mounts
  // the inner badge and never asks /api/version.
  return desktopVersion ? <DesktopConnectionBadge /> : null;
}

function DesktopConnectionBadge() {
  const identity = useApplianceIdentity();
  return (
    <span
      className="k-side-status"
      data-testid="connection-badge"
      title={identity.address ?? undefined}
    >
      {describeConnection(identity)}
    </span>
  );
}

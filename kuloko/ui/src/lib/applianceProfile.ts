/**
 * WP-AC5F-1 — the organisation profile on the client (GET /api/appliance/profile).
 *
 * Screens read it to show only what this organisation uses: with restricted
 * cases switched off, every case screen, nav entry, "Restrict to…" picker and
 * case permission disappears. It NEVER decides access — the appliance does,
 * on every request. Until the profile has loaded (or if it can't be read),
 * every feature counts as ON: today's behaviour, never a silent hide.
 */

import { useEffect, useSyncExternalStore } from "react";
import { cp } from "@/lib/api/controlPlane";

export type ApplianceFeature = "restricted_cases";

export type ApplianceProfile = {
  organisation_name: string | null;
  industry: string;
  features: Record<ApplianceFeature, boolean>;
  first_run: "pending" | "done" | "skipped";
};

let profile: ApplianceProfile | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function setApplianceProfile(next: ApplianceProfile | null): void {
  profile = next;
  emit();
}

export function getApplianceProfile(): ApplianceProfile | null {
  return profile;
}

/** On unless the loaded profile says off. */
export function featureOn(name: ApplianceFeature): boolean {
  return profile?.features?.[name] ?? true;
}

export function loadApplianceProfile(force = false): Promise<void> {
  if (loading && !force) return loading;
  // Promise.resolve().then: a cp that throws synchronously (or a test double
  // that returns no promise) still lands in the catch below.
  loading = Promise.resolve()
    .then(() => cp<ApplianceProfile>("/api/appliance/profile"))
    .then((p) => {
      if (p && typeof p === "object" && p.features) setApplianceProfile(p);
    })
    .catch(() => {
      // Unreadable: keep every feature on (today's behaviour).
    });
  return loading;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useApplianceProfile(): ApplianceProfile | null {
  const p = useSyncExternalStore(subscribe, getApplianceProfile, getApplianceProfile);
  useEffect(() => {
    void loadApplianceProfile();
  }, []);
  return p;
}

/** Test seam. */
export function resetApplianceProfileForTest(next: ApplianceProfile | null = null): void {
  profile = next;
  loading = next ? Promise.resolve() : null;
  emit();
}

"use client";

/**
 * WP-S1 — the appliance's health as one light in the top bar, replacing the
 * Appliance menu entry. Shown only to the admin-bank callers the health route
 * answers (HEALTH_SLUGS, as the dashboard): nobody else is shown a status
 * they couldn't check. Green when every service answers; amber with a count
 * otherwise; grey if the check itself failed. Each links to /appliance.
 *
 * An appliance without the health route (404: built from a line that never
 * had it, e.g. Mike's infra/opencv) shows no light at all, and is not asked
 * again: "Status unknown" forever would be a claim about a check that does
 * not exist there.
 */

import Link from "next/link";
import { useEffect, useState } from "react";

import { ApiError } from "@/lib/api/controlPlane";
import { HEALTH_SLUGS, getServiceHealth } from "@/lib/api/systemStatus";

const REFRESH_MS = 60_000;

type Light = { state: "ok" | "attention" | "unknown"; text: string } | { state: "absent" };

export function ApplianceStatusLight({ hasPerm }: { hasPerm: (slug: string) => boolean }) {
  const allowed = HEALTH_SLUGS.some((slug) => hasPerm(slug));
  const [light, setLight] = useState<Light | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    let timer: number | undefined;
    async function check() {
      try {
        const health = await getServiceHealth();
        if (cancelled) return;
        const down = Object.values(health.services).filter((up) => !up).length;
        setLight(
          down === 0
            ? { state: "ok", text: "Appliance OK" }
            : { state: "attention", text: `${down} service${down === 1 ? "" : "s"} down` }
        );
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 404) {
          setLight({ state: "absent" });
          window.clearInterval(timer);
          return;
        }
        setLight({ state: "unknown", text: "Status unknown" });
      }
    }
    void check();
    timer = window.setInterval(() => void check(), REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [allowed]);

  if (!allowed || !light || light.state === "absent") return null;
  return (
    <Link
      href="/appliance"
      className="k-side-status"
      data-state={light.state}
      aria-label={`Appliance status: ${light.text}`}
    >
      <span className="k-side-status-dot" aria-hidden="true" />
      <span className="k-side-status-text">{light.text}</span>
    </Link>
  );
}

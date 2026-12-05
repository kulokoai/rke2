"use client";

/**
 * WP-AC5F-1 — the organisation's name on the sign-in page, from the one
 * public profile endpoint (name only). Renders nothing until it has a name.
 * Plain fetch, not cp(): there is no session here, and a 401 must not bounce.
 */

import { useEffect, useState } from "react";

export function OrganisationLine() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/appliance/public", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && d && typeof d.organisation_name === "string") setName(d.organisation_name);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!name) return null;
  return <div className="k-login-org">{name}</div>;
}

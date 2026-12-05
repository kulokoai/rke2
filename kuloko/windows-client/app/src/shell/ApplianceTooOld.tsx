/**
 * Shown instead of the whole app when the appliance offers a lower API level
 * than the built-in UI needs (RELEASING.md §2) — a clear refusal rather than
 * screens that fail one by one. Carries the exact pairing so the user can
 * read it to their administrator, and QA can see which box answered.
 */

import { useEffect, useState } from "react";

import { applianceAddress } from "@/lib/applianceAddress";
import { REQUIRED_API_LEVEL } from "@/lib/apiCompat";
import { desktopVersion } from "@/lib/version";

export function ApplianceTooOld({
  version,
  apiLevel,
}: {
  version: string | null;
  apiLevel: number | null;
}) {
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    void applianceAddress().then(setAddress);
  }, []);
  return (
    <div className="k-login-screen">
      <div className="k-login-card" role="alert">
        <div className="k-login-title">This appliance needs an update</div>
        <div className="k-login-sub">
          This appliance needs an update to work with this version of Kuloko Desktop. Contact your
          administrator.
        </div>
        <div className="k-login-footer" style={{ textAlign: "left", lineHeight: 1.7 }}>
          <div>Appliance: {address ?? "not configured"}</div>
          <div>
            Appliance version:{" "}
            {version ? `${version} · API level ${apiLevel}` : "older than 0.2 (doesn't report one)"}
          </div>
          <div>
            Kuloko Desktop{desktopVersion ? ` v${desktopVersion}` : ""} needs API level{" "}
            {REQUIRED_API_LEVEL} or later
          </div>
        </div>
        <button
          type="button"
          className="k-login-btn"
          style={{ marginTop: 20 }}
          onClick={() => window.location.reload()}
        >
          Try again
        </button>
      </div>
    </div>
  );
}

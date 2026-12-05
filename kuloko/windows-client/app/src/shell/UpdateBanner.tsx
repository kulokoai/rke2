/**
 * The notice that a newer Kuloko, or newer document tools, are ready
 * (shell/updates.ts). Stays at the bottom of the window until acted on or
 * put off with "Later" (an hour; the bell keeps the entry).
 *
 * Restarting or installing would cut off documents being prepared, so both
 * wait until no batch is running, and say so.
 */

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { usePrep } from "../prep/store";
import { useUpdates } from "./updates";

export function UpdateBanner() {
  const { installer, restartForRuntime, hiddenUntil, later } = useUpdates();
  const busy = usePrep((s) => s.batches.some((b) => b.finishedAt === null));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Re-render when "Later" runs out.
  const [, setTick] = useState(0);
  const hidden = Date.now() < hiddenUntil;
  useEffect(() => {
    if (!hidden) return;
    const t = window.setTimeout(() => setTick((n) => n + 1), hiddenUntil - Date.now() + 50);
    return () => window.clearTimeout(t);
  }, [hidden, hiddenUntil]);

  if ((!installer && !restartForRuntime) || hidden) return null;

  // A new installer replaces the app, and the new app fetches its runtime on
  // start: one notice, not two.
  const isInstaller = Boolean(installer);
  const title = isInstaller ? "A new version of Kuloko is available" : "Updated document tools are ready";
  const detail = isInstaller
    ? "Your administrator put a newer Kuloko on the appliance. Installing it closes Kuloko; open it again when the installer finishes."
    : "Restart Kuloko to use them. Until then, documents are prepared with the previous tools.";
  const action = isInstaller ? "Install now" : "Restart now";

  async function act() {
    setWorking(true);
    setError(null);
    try {
      await invoke(isInstaller ? "install_update" : "restart_app");
    } catch (e) {
      setError(String(e));
      setWorking(false);
    }
  }

  return (
    <div className="kp-update" role="status" data-testid="update-banner">
      <div className="kp-update-title">{title}</div>
      <div className="kp-update-detail">{detail}</div>
      {busy ? (
        <div className="kp-update-detail" data-testid="update-banner-busy">
          Available once the documents being prepared have finished.
        </div>
      ) : null}
      {error ? (
        <div className="kp-update-detail" role="alert">
          {error}
        </div>
      ) : null}
      <div className="kp-update-actions">
        <button type="button" className="k-btn" onClick={later} disabled={working}>
          Later
        </button>
        <button type="button" className="k-btn k-btn-primary" onClick={act} disabled={busy || working}>
          {working ? (isInstaller ? "Downloading…" : "Restarting…") : action}
        </button>
      </div>
    </div>
  );
}

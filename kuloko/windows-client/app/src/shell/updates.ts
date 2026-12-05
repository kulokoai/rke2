/**
 * Updates while the app runs. Before this, the app looked for a new
 * workstation runtime only when it started, and never for a new installer: a
 * workstation left open for days kept its old tools after the administrator
 * published new ones, and nobody was told.
 *
 * Now, every CHECK_EVERY_MS and whenever the window comes to the front (at
 * most once per FOCUS_MIN_GAP_MS):
 *
 *   * the installer the appliance offers is compared with this build
 *     (updateDecision.ts). A newer one: the banner offers "Install now".
 *   * Rust asks the appliance for its runtime again (`check_runtime_update`,
 *     runtime.rs `Check::Recheck`). A new one downloads in the background;
 *     once it is in place, prep/bridge.ts calls `runtimeArrived()` and the
 *     banner asks the user to restart, because the session they are in keeps
 *     the tools it started with.
 *
 * In memory only, like everything else in the shell.
 */

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

import { notify } from "@/lib/notifications/store";
import { uiBuild } from "@/lib/version";

import { newerInstaller, type InstallerInfo } from "./updateDecision";

export const CHECK_EVERY_MS = 10 * 60 * 1000;
export const FOCUS_MIN_GAP_MS = 2 * 60 * 1000;
/** "Later" hides the banner this long; the bell keeps the entry. */
export const LATER_MS = 60 * 60 * 1000;

interface UpdateState {
  /** The appliance's installer, when it is newer than this app. */
  installer: InstallerInfo | null;
  /** A runtime arrived while the app ran: restart to use it. */
  restartForRuntime: boolean;
  hiddenUntil: number;
  setInstaller: (i: InstallerInfo | null) => void;
  later: () => void;
}

export const useUpdates = create<UpdateState>((set) => ({
  installer: null,
  restartForRuntime: false,
  hiddenUntil: 0,
  setInstaller: (installer) => set({ installer }),
  later: () => set({ hiddenUntil: Date.now() + LATER_MS }),
}));

const NOTIFICATION = "kuloko-update";

/** A new runtime is in place, but this session started with the old one. */
export function runtimeArrived() {
  if (useUpdates.getState().restartForRuntime) return;
  useUpdates.setState({ restartForRuntime: true, hiddenUntil: 0 });
  notify({
    id: NOTIFICATION,
    source: "system",
    tone: "info",
    title: "Updated document tools are ready",
    detail: "Restart Kuloko to use them. Until then, documents are prepared with the previous tools.",
  });
}

let lastCheck = 0;

export async function checkForUpdates(): Promise<void> {
  lastCheck = Date.now();
  void invoke("check_runtime_update").catch(() => {});
  let info: InstallerInfo | null = null;
  try {
    info = await invoke<InstallerInfo | null>("appliance_installer");
  } catch {
    return;
  }
  if (!newerInstaller(info, uiBuild)) return;
  const before = useUpdates.getState().installer;
  useUpdates.getState().setInstaller(info);
  if (before?.build !== info?.build) {
    useUpdates.setState({ hiddenUntil: 0 });
    notify({
      id: NOTIFICATION,
      source: "system",
      tone: "info",
      title: "A new version of Kuloko is available",
      detail: "Your administrator put a newer Kuloko on the appliance. Install it from the notice at the bottom of the window.",
    });
  }
}

let installed = false;

export function installUpdateWatcher() {
  if (installed) return;
  installed = true;
  // The runtime's own first check runs at start (lib.rs); the installer's
  // runs here, a few seconds in, out of the way of the first screen.
  window.setTimeout(() => void checkForUpdates(), 5000);
  window.setInterval(() => void checkForUpdates(), CHECK_EVERY_MS);
  window.addEventListener("focus", () => {
    if (Date.now() - lastCheck >= FOCUS_MIN_GAP_MS) void checkForUpdates();
  });
}

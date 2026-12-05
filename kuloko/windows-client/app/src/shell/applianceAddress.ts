/**
 * The Windows app's replacement for ui/src/lib/applianceAddress.ts (swapped in
 * by the Vite alias in vite.config.ts). The page's origin is the app itself,
 * so the appliance's address comes from the Rust side, which read it from the
 * installer's configuration. Null when no appliance is configured.
 */

import { invoke } from "@tauri-apps/api/core";

export async function applianceAddress(): Promise<string | null> {
  try {
    return await invoke<string | null>("appliance_url");
  } catch {
    return null;
  }
}

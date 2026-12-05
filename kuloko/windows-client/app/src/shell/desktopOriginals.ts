/**
 * The Windows app's replacement for ui/src/lib/originals/desktopOriginals.ts
 * (swapped in by the Vite alias in vite.config.ts). WP-OR1.
 *
 * Picking: the Rust side opens the Windows dialog, records where each file
 * lives, and hands the page each file's bytes once, by a token it issued.
 * Opening: the page names a document; the Rust side asks the appliance where
 * that document's original lives and reads it from there (originals.rs).
 * This module never sends a path to the Rust side.
 */

import { invoke } from "@tauri-apps/api/core";

import type {
  DesktopOriginals,
  LocationKind,
  OpenedOriginal,
  PickedFile
} from "@/lib/originals/desktopOriginals";

interface Picked {
  token: string;
  name: string;
  size: number;
  media_type: string;
  location: string;
  location_kind: LocationKind;
}

type Opened =
  | { state: "ready"; kind: "video" | "image"; media_type: string; token: string; changed: boolean }
  | { state: "external"; changed: boolean }
  | { state: "missing" }
  | { state: "refused"; message: string };

function toBuffer(raw: ArrayBuffer | number[]): ArrayBuffer {
  return raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer;
}

export const desktopOriginals: DesktopOriginals | null = {
  async pick({ photosOnly }) {
    const picked = await invoke<Picked[]>("pick_originals", { photosOnly: Boolean(photosOnly) });
    const files: PickedFile[] = [];
    for (const p of picked) {
      const bytes = await invoke<ArrayBuffer | number[]>("picked_original", { token: p.token });
      files.push({
        file: new File([toBuffer(bytes)], p.name, { type: p.media_type }),
        location: p.location,
        locationKind: p.location_kind
      });
    }
    return files;
  },

  async open(document): Promise<OpenedOriginal> {
    let opened: Opened;
    try {
      opened = await invoke<Opened>("open_original", { document });
    } catch (error) {
      return { state: "refused", message: String(error) };
    }
    if (opened.state !== "ready") return opened;
    const bytes = await invoke<ArrayBuffer | number[]>("opened_original_bytes", { token: opened.token });
    const url = URL.createObjectURL(new Blob([toBuffer(bytes)], { type: opened.media_type }));
    return { state: "ready", kind: opened.kind, url, changed: opened.changed };
  }
};

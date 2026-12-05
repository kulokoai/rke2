/**
 * The Windows app's replacement for ui/src/lib/faces/desktopPhotoDrop.ts
 * (swapped in by the Vite alias in vite.config.ts): a photo dropped on the
 * search screen becomes a File, as it would in a browser.
 *
 * The window reports the drop; the Rust side reads the file it remembered
 * from the window's own event (photo_drop.rs) — this never sends a path.
 */

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import type { DesktopPhotoDrop } from "@/lib/faces/desktopPhotoDrop";

interface DroppedPhoto {
  name: string;
  media_type: string;
  data_base64: string;
}

function toFile(photo: DroppedPhoto): File {
  const binary = atob(photo.data_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], photo.name, { type: photo.media_type });
}

export const desktopPhotoDrop: DesktopPhotoDrop | null = {
  listen({ onHover, onPhoto, onRefused }) {
    const off = getCurrentWebview().onDragDropEvent((event) => {
      const kind = event.payload.type;
      if (kind === "enter" || kind === "over") {
        onHover(true);
      } else if (kind === "drop") {
        onHover(false);
        invoke<DroppedPhoto>("dropped_photo").then(
          (photo) => onPhoto(toFile(photo)),
          (error) => onRefused(String(error))
        );
      } else {
        onHover(false);
      }
    });
    return () => {
      void off.then((stop) => stop());
    };
  }
};

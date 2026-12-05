/**
 * Document downloads.
 *
 * Two places in the web UI offer a document as `<a href="/api/documents/...">`
 * (chat sources, the Documents list). In a browser that is a navigation the
 * browser saves. Here the appliance is only reachable through the Rust
 * chokepoint, so a click on ANY `/api/` link is caught and Rust fetches the
 * bytes — permission-checked and audited on the appliance exactly as the web
 * download is.
 *
 * WHERE it lands is not the page's decision, and there is no save dialog:
 * Rust always writes into the user's Downloads folder, as a NEW file
 * ("name (1).pdf" on a clash). A download can therefore never overwrite an
 * existing file — in particular, never an original case file that was
 * ingested from a case folder. This module sends only WHICH document.
 *
 * Capture phase, registered after the navigation guard, so a dirty-screen
 * confirmation still gets its say first.
 *
 * WP-F0D: a middle click fires `auxclick`, not `click`. It used to slip past
 * and open a window onto the app's own origin; it is now the same download.
 */

import { invoke } from "@tauri-apps/api/core";

import { apiDownloadPath } from "./downloadTarget";

type Saved = { file_name: string };

export function installDownloadInterceptor(
  onSaved: (message: string) => void,
  onError: (message: string) => void,
) {
  const onActivate = async (event: MouseEvent) => {
    const path = apiDownloadPath(event, window.location.href);
    if (!path) return;

    event.preventDefault();
    event.stopPropagation();

    try {
      const saved = await invoke<Saved>("api_download", { path });
      onSaved(`Saved to Downloads as ${saved.file_name}`);
    } catch (e) {
      onError(String(e));
    }
  };
  document.addEventListener("click", onActivate, true);
  document.addEventListener("auxclick", onActivate, true);
}

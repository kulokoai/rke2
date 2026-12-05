/**
 * WP-OR1 — the original file, where it lives. The seam.
 *
 * In a browser this is `null`: a web page can neither learn where a chosen
 * file lives nor open a file from a path, so the browser shows the preview,
 * the recorded location and "Copy path". The Windows app replaces this
 * module at build time (a Vite alias in windows-client/app/vite.config.ts,
 * as desktopPhotoDrop does) with one backed by the Rust side, which:
 *
 *   - picks files with the Windows dialog and records each one's real path
 *     (a mapped drive as its network path), handing the page the file and
 *     its location, never a way to read some other file;
 *   - opens a document's original from the location the APPLIANCE recorded
 *     for it. The page names the document, never a path, so a page cannot
 *     make the app read an arbitrary file. The app checks the file's SHA-256
 *     against the one recorded at upload while it reads.
 */

export type LocationKind = "local" | "network" | "typed";

export interface PickedFile {
  file: File;
  location: string;
  locationKind: LocationKind;
}

export type OpenedOriginal =
  /** Shown in place: a blob: URL the caller revokes when done. */
  | { state: "ready"; kind: "video" | "image"; url: string; changed: boolean }
  /** Handed to its Windows program (any other type, or too large to show). */
  | { state: "external"; changed: boolean }
  | { state: "missing" }
  | { state: "refused"; message: string };

export interface DesktopOriginals {
  /** The Windows file dialog. Empty when the person cancels. */
  pick: (opts: { photosOnly?: boolean }) => Promise<PickedFile[]>;
  /** Open `document`'s original from its recorded location. */
  open: (document: string) => Promise<OpenedOriginal>;
}

export const desktopOriginals: DesktopOriginals | null = null;

/**
 * A photo dropped on the search screen, in the Windows app — the seam.
 *
 * In a browser the page receives a dropped file itself (KulokoChatShell's
 * onDrop), so this is `null`. The Windows app's window takes file drops
 * first and hands the page only paths; it replaces this module at build time
 * (a Vite alias in windows-client/app/vite.config.ts) with one that turns the
 * drop into a File, so a dropped photo attaches there exactly as it does here.
 */

export interface DesktopPhotoDropHandlers {
  /** A file is being dragged over the window (true) or left (false). */
  onHover: (over: boolean) => void;
  onPhoto: (photo: File) => void;
  /** The dropped file was refused, in words for the user. */
  onRefused: (message: string) => void;
}

export interface DesktopPhotoDrop {
  /** Listen while the search screen is showing; returns the way to stop. */
  listen: (handlers: DesktopPhotoDropHandlers) => () => void;
}

export const desktopPhotoDrop: DesktopPhotoDrop | null = null;

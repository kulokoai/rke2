/**
 * Workstation preparation (Kuloko Prep) — the seam between the Documents
 * screen and the Windows app.
 *
 * In the web UI this is `null` and the Documents screen is exactly what it
 * always was. The Windows app replaces this module at build time (a Vite
 * alias in windows-client/app/vite.config.ts) with one that supplies the
 * Prep panel, and the Documents screen then offers "Prepare on this
 * workstation" beside "Send directly". Nothing browser-side can reach the
 * local Docling sidecar, so the browser build has nothing to offer here.
 */

import type { ComponentType } from "react";

export interface WorkstationPrepPanelProps {
  /** Called when a batch has been handed to the appliance, so the screen can
   *  refresh its register and pipeline events. */
  onSent: () => void;
}

export interface WorkstationPrep {
  Panel: ComponentType<WorkstationPrepPanelProps>;
}

export const workstationPrep: WorkstationPrep | null = null;

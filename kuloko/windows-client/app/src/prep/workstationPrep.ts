/**
 * The Windows app's replacement for ui/src/components/upload/workstationPrep.ts
 * (swapped in by the Vite alias in vite.config.ts). Supplying the panel here
 * is what makes the Documents screen offer "Prepare on this workstation".
 */

import type { WorkstationPrep } from "@/components/upload/workstationPrep";
import { PrepPanel } from "./PrepPanel";

export const workstationPrep: WorkstationPrep | null = { Panel: PrepPanel };

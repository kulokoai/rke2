/**
 * Prep's state on the Documents screen — in memory, for the life of the app.
 *
 * Nothing here is persisted: no localStorage, sessionStorage, IndexedDB or
 * cookie. The session itself lives in the Rust cookie jar and never reaches
 * this layer (G-7); the compartments in the snapshot are classified in
 * themselves (SR-4, D4) and must not outlive the session in a profile.
 *
 * Module-level (zustand), not component state, because batches keep running
 * when the user leaves the Documents screen and must still be there — with
 * their progress — when they come back.
 *
 * SHAPE: one SELECTION being built, plus any number of BATCHES already
 * handed to the pipeline. A detective can send case 1's documents and start
 * selecting case 2's while case 1 is still processing; each batch carries
 * its own classification and compartment. The Rust side enforces the
 * separation (`Queue::take_all`); this mirrors it for display.
 */

import { create } from "zustand";
import type { DocumentProgress, FileRow, SessionSnapshot } from "../types/contract";

export interface Batch {
  id: string;
  number: number;
  rows: FileRow[];
  classificationLabel: string;
  /** What the user chose, shown on THEIR screen only — never in a
   *  notification. Empty = no compartment change (WP-AC4a: many labels). */
  labelNames: string[];
  startedAt: number;
  finishedAt: number | null;
  /** The command's own error (e.g. the session ended), if it ended in one. */
  error: string | null;
}

/** `runtime::Status` (src-tauri/src/runtime.rs). Sizes are bytes. */
/** What transcription runs on here, from the warm sidecar (sidecar/compute.py). */
export interface ComputeReport {
  torch?: string | null;
  torch_cuda?: string | null;
  gpu_capable_build?: boolean;
  cuda_available?: boolean;
  gpu?: string;
  gpu_memory_mb?: number;
}

export type RuntimeStatus =
  | { state: "idle" | "checking" }
  | { state: "ready"; docling_version: string; updated: boolean; runtime_id?: string }
  | { state: "downloading"; docling_version: string; done: number; total: number }
  | { state: "installing"; docling_version: string }
  | { state: "unavailable"; reason: string; installed: boolean }
  | { state: "failed"; error: string; installed: boolean };

/**
 * A row's progress, plus why THIS computer couldn't prepare it, if it
 * couldn't. The pipeline reports `parse-failed` once and moves straight on to
 * `sending`, so the reason would otherwise be gone a frame later, and a
 * fallback would read like a normal send (a video said "the appliance is
 * describing the frames" while its local preparation had failed).
 */
export type RowProgress = DocumentProgress & {
  local_failure?: string;
  /** The video went through the `describing` step: its frames were
   *  described on this computer, so the appliance need not (profile v3). */
  described_here?: boolean;
};

interface PrepState {
  snapshot: SessionSnapshot | null;
  /** The workstation runtime's download/update, as last reported. */
  runtime: RuntimeStatus | null;
  attaching: boolean;
  attachError: string | null;
  selection: FileRow[];
  batches: Batch[];
  /** Keyed by row id. Ids are unique across batches (minted per row). */
  progress: Record<string, RowProgress>;

  setRuntime: (runtime: RuntimeStatus) => void;
  setAttaching: (attaching: boolean) => void;
  setSnapshot: (snapshot: SessionSnapshot | null, error?: string | null) => void;
  setSelection: (rows: FileRow[]) => void;
  startBatch: (batch: Batch) => void;
  finishBatch: (id: string, error: string | null) => void;
  dismissBatch: (id: string) => void;
  recordProgress: (update: DocumentProgress) => void;
  clear: () => void;
}

/**
 * Progress waiting for the next frame. Module-level rather than state: a
 * buffer that rendered on every write would be the problem it exists to
 * solve (a 2,619-member mailbox emits ~13,000 stage changes).
 */
const pending = new Map<string, RowProgress>();
let flushing: number | null = null;

function discardPending() {
  pending.clear();
  if (flushing !== null) {
    cancelAnimationFrame(flushing);
    flushing = null;
  }
}

export const usePrep = create<PrepState>((set, get) => ({
  snapshot: null,
  runtime: null,
  attaching: false,
  attachError: null,
  selection: [],
  batches: [],
  progress: {},

  setRuntime: (runtime) => set({ runtime }),
  setAttaching: (attaching) => set({ attaching }),
  setSnapshot: (snapshot, error = null) => set({ snapshot, attachError: error, attaching: false }),
  setSelection: (selection) => set({ selection }),
  startBatch: (batch) =>
    set((s) => ({ batches: [batch, ...s.batches], selection: [] })),
  finishBatch: (id, error) =>
    set((s) => ({
      batches: s.batches.map((b) =>
        b.id === id ? { ...b, finishedAt: b.finishedAt ?? Date.now(), error } : b
      ),
    })),
  // Explicit, never automatic: a finished batch's list is the only record the
  // user has of what went to the appliance.
  dismissBatch: (id) =>
    set((s) => {
      const gone = s.batches.find((b) => b.id === id);
      const progress = { ...s.progress };
      for (const r of gone?.rows ?? []) delete progress[r.id];
      return { batches: s.batches.filter((b) => b.id !== id), progress };
    }),

  recordProgress: (update) => {
    // Carried forward before coalescing: `parse-failed` and `sending` often
    // land in the same frame, and only the last of them survives the buffer.
    const prev = pending.get(update.id) ?? get().progress[update.id];
    const local_failure =
      update.stage.state === "parse-failed" ? update.stage.reason : prev?.local_failure;
    const described_here =
      (update.stage.state === "parsing" && update.stage.phase === "describing") ||
      prev?.described_here === true;
    const row: RowProgress = { ...update };
    if (local_failure) row.local_failure = local_failure;
    if (described_here) row.described_here = true;
    pending.set(update.id, row);
    if (flushing !== null) return;
    flushing = requestAnimationFrame(() => {
      flushing = null;
      const batch = new Map(pending);
      pending.clear();
      set((state) => {
        const progress = { ...state.progress };
        for (const [id, value] of batch) progress[id] = value;
        return { progress };
      });
    });
  },

  // Everything, compartments included: a new session means freshly fetched
  // permissions.
  clear: () => {
    discardPending();
    // `runtime` stays: it is the workstation's, not the session's.
    set({ snapshot: null, attaching: false, attachError: null, selection: [], batches: [], progress: {} });
  },
}));

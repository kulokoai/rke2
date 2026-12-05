/**
 * Prep's link to the Rust pipeline and to the notification area.
 *
 * Installed ONCE, at app start, not by the Documents screen: a batch keeps
 * running when the user leaves that screen, and its progress must keep
 * landing — in the store (for when they come back) and in the bell (so they
 * know without going back).
 *
 * One notification per batch. It says what the bell may say and no more
 * (ui/src/lib/notifications/store.ts): counts and outcomes, never the
 * compartment, never a filename for a multi-document batch.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { notify, updateNotification } from "@/lib/notifications/store";
import type { DocumentProgress, FileRow, MediaContext, SessionSnapshot } from "../types/contract";
import { runtimeArrived } from "../shell/updates";
import { tally } from "./model";
import { usePrep, type Batch, type ComputeReport, type RuntimeStatus } from "./store";

let installed = false;

export function installPrepBridge() {
  if (installed) return;
  installed = true;

  void listen<DocumentProgress>("prep://progress", (event) => {
    usePrep.getState().recordProgress(event.payload);
  });

  // A 401 inside a batch: the session is gone, and with it everything
  // session-scoped (compartments included). The main window's own 401
  // handling takes the user to sign-in.
  void listen("prep://session-ended", () => {
    usePrep.getState().clear();
  });

  // WP-RT1: the workstation runtime downloading from the appliance.
  void listen<RuntimeStatus>("prep://runtime", (event) => reportRuntime(event.payload));
  void invoke<RuntimeStatus>("prep_runtime_status").then(reportRuntime, () => {});

  // Keep each running batch's notification in step with its rows.
  let scheduled = false;
  usePrep.subscribe((state, prev) => {
    if (state.progress === prev.progress && state.batches === prev.batches) return;
    if (scheduled) return;
    scheduled = true;
    window.setTimeout(() => {
      scheduled = false;
      for (const b of usePrep.getState().batches) reportBatch(b);
    }, 250);
  });
}

const RUNTIME_NOTIFICATION = "prep-runtime";
const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
let runtimeShown = false;

/** One notification for the runtime, and only when there is something to
 *  say: a download, its outcome, or no runtime at all. A routine start
 *  that finds everything current posts nothing. Every report also lands in
 *  the store, so the Documents screen can say the tools are still being set
 *  up rather than show a sidecar error (PrepPanel). */
function reportRuntime(s: RuntimeStatus) {
  usePrep.getState().setRuntime(s);
  const show = (n: Omit<Parameters<typeof notify>[0], "source" | "id" | "href">) => {
    notify({ ...n, id: RUNTIME_NOTIFICATION, source: "prep", href: "/documents" });
    runtimeShown = true;
  };
  const fallback = "Until then, use Send directly: the appliance prepares documents itself.";
  switch (s.state) {
    case "downloading":
      show({
        tone: "progress",
        title: "Updating workstation document tools",
        detail: `${gb(s.done)} of ${gb(s.total)} (Docling ${s.docling_version}). ${fallback}`,
        // Whole megabytes: the bar needs a ratio, not 3.5 billion steps.
        progress: { done: Math.floor(s.done / 2 ** 20), total: Math.max(1, Math.floor(s.total / 2 ** 20)) },
      });
      break;
    case "installing":
      show({ tone: "progress", title: "Updating workstation document tools", detail: "Installing…" });
      break;
    case "ready": {
      // Arrived while a session was already preparing with the previous
      // tools (a recheck while the app ran, or a sign-in during the start's
      // download): that session keeps them until a restart, so ask for one
      // (shell/updates.ts, UpdateBanner).
      const p = usePrep.getState();
      const restart = s.updated && Boolean(p.snapshot || p.attaching);
      if (restart) runtimeArrived();
      if (s.updated || runtimeShown) {
        show({
          tone: "success",
          title: restart
            ? "Updated workstation document tools are ready"
            : "Workstation document tools are up to date",
          detail: restart
            ? `Docling ${s.docling_version}, matched to the appliance. Restart Kuloko to use them.`
            : `Docling ${s.docling_version}, matched to the appliance.`,
          progress: undefined,
        });
      }
      // Preparation may have failed to attach while there was no runtime.
      if (s.updated) {
        if (!p.snapshot && !p.attaching) {
          p.setSnapshot(null, null);
          void attachPrep();
        }
      }
      break;
    }
    case "unavailable":
    case "failed":
      // With an earlier runtime still in place nothing is lost: say so
      // quietly only if a download was already on screen.
      if (s.installed && !runtimeShown) break;
      show({
        tone: s.installed ? "warning" : "error",
        title: s.installed
          ? "Couldn't update workstation document tools"
          : "Workstation document tools aren't set up",
        detail: `${s.state === "failed" ? s.error : s.reason} ${
          s.installed ? "The current tools are still in use." : fallback
        }`,
        progress: undefined,
      });
      break;
  }
}

const notificationOf = (b: Batch) => `prep-batch-${b.id}`;
const reported = new Set<string>();

function reportBatch(b: Batch) {
  if (reported.has(b.id)) return;
  const { progress } = usePrep.getState();
  const counts = tally(b.rows, progress);
  const total = b.rows.length;
  const id = notificationOf(b);
  const label = `Batch ${b.number}`;

  if (b.error && counts.finished < total) {
    reported.add(b.id);
    updateNotification(id, {
      tone: "error",
      title: `${label} stopped`,
      detail: b.error,
      progress: undefined,
    });
    return;
  }

  if (counts.finished < total) {
    updateNotification(id, {
      detail:
        counts.working > 0 || counts.finished > 0
          ? `${counts.finished} of ${total} finished`
          : "Waiting for this workstation to free up",
      progress: { done: counts.finished, total },
    });
    return;
  }

  reported.add(b.id);
  const parts = [
    counts.cleanlyIngested > 0 ? `${counts.cleanlyIngested} ingested` : null,
    counts.fellBack > 0 ? `${counts.fellBack} processed by the appliance` : null,
    counts.notIngested > 0 ? `${counts.notIngested} not sent` : null,
  ].filter(Boolean);
  updateNotification(id, {
    tone: counts.notIngested > 0 ? "error" : counts.fellBack > 0 ? "warning" : "success",
    title: `${label} finished: ${total} document${total === 1 ? "" : "s"}`,
    detail: parts.join(" · "),
    progress: undefined,
  });
}

/** Attach to the main window's session: bootstrap, sidecar probe, handshake. */
/** Stop rows: one still waiting is skipped, one being prepared or uploaded is
 *  cut off. The row then reports `not-sent` with the reason. */
export async function stopDocuments(ids: string[]): Promise<void> {
  if (ids.length > 0) await invoke("stop_documents", { ids });
}

/** What transcription runs on, once the warm sidecar has said; null before. */
export async function computeReport(): Promise<ComputeReport | null> {
  try {
    return await invoke<ComputeReport | null>("prep_compute");
  } catch {
    return null;
  }
}

export async function attachPrep(): Promise<void> {
  const s = usePrep.getState();
  if (s.snapshot || s.attaching) return;
  s.setAttaching(true);
  try {
    s.setSnapshot(await invoke<SessionSnapshot>("prep_attach"));
  } catch (e) {
    s.setSnapshot(null, String(e));
  }
}

/** Add files to the selection being built. Paths never reach the webview
 *  beyond this call; the backend keeps them and returns rows. */
export async function addToSelection(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const rows = await invoke<FileRow[]>("inspect_files", { paths, append: true });
  const s = usePrep.getState();
  s.setSelection([...s.selection, ...rows]);
}

export async function clearSelection(): Promise<void> {
  await invoke<FileRow[]>("inspect_files", { paths: [], append: false });
  usePrep.getState().setSelection([]);
}

let batchSeq = 0;

/**
 * Send the current selection as one batch. The backend takes the selection
 * the moment this is called (`Queue::take_all`), so the user can start the
 * next case's selection straight away.
 */
export async function processSelection(
  rank: number,
  // WP-AC4a (contract v3): the label keys chosen; [] = "No compartment change".
  labelKeys: string[],
  onSent: () => void,
  // WP-V4a: the batch's photo details; null when none were entered.
  media: MediaContext | null = null,
  // WP-AC2: row id → identity of the visible document that row replaces.
  // Rows not named here are new documents (Keep both, the default).
  replacements: Record<string, string> = {},
  // WP-AC5b (contract v4): the restricted case for the batch; "" = Not restricted.
  caseHandle = "",
): Promise<void> {
  const s = usePrep.getState();
  const snapshot = s.snapshot;
  if (!snapshot || s.selection.length === 0) return;
  const batch: Batch = {
    id: `${Date.now()}-${++batchSeq}`,
    number: batchSeq,
    rows: s.selection,
    classificationLabel:
      snapshot.assignable_classifications.find((c) => c.rank === rank)?.label ?? String(rank),
    labelNames: labelKeys
      .map((k) => snapshot.assignable_labels.find((c) => c.key === k)?.label)
      .filter((l): l is string => l !== undefined),
    startedAt: Date.now(),
    finishedAt: null,
    error: null,
  };
  s.startBatch(batch);
  notify({
    id: notificationOf(batch),
    source: "prep",
    tone: "progress",
    title: `Batch ${batch.number}: preparing ${batch.rows.length} document${batch.rows.length === 1 ? "" : "s"}`,
    detail: "Starting",
    progress: { done: 0, total: batch.rows.length },
    href: "/documents",
  });
  try {
    await invoke("process_and_send", {
      request: {
        classification_rank: rank,
        label_keys: labelKeys,
        media,
        replacements,
        ...(caseHandle ? { case_handle: caseHandle } : {}),
      },
    });
    usePrep.getState().finishBatch(batch.id, null);
  } catch (e) {
    usePrep.getState().finishBatch(batch.id, String(e));
  }
  onSent();
}

/** Open a container in the selection (replaces its row with its members). */
export async function expandInSelection(container: FileRow): Promise<string[]> {
  const { rows, warnings } = await invoke<{ rows: FileRow[]; warnings: string[] }>(
    "expand_container",
    { id: container.id },
  );
  const s = usePrep.getState();
  s.setSelection(s.selection.flatMap((f) => (f.id === container.id ? rows : [f])));
  return warnings;
}

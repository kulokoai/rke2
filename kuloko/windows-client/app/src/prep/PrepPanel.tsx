/**
 * Kuloko Prep on the Documents screen: prepare documents on this workstation
 * (local Docling), then hand them to the appliance, which verifies them and
 * decides everything that matters.
 *
 * Built from the web UI's own vocabulary — k-ui-btn, k-ui-dialog, k-chip,
 * k-ui-banner, k-os-dropzone — so it sits on the Documents screen as part of
 * it. The status RULES are unchanged and live in ./model.ts:
 *
 *   SENT IS NOT INGESTED — different word, glyph and weight; never a success
 *   colour until the appliance says so.
 *   FALLBACK IS A SUCCESS — amber, "Ingested", with the appliance's reason.
 *   LABEL (COMPARTMENT) NAMES ARE CLASSIFIED — only what the appliance
 *   supplied this session; no picker at all without the capability (not even
 *   a disabled one); none chosen reads "No compartment change" (WP-UX2 §3-δ
 *   item 7), identical to the direct-upload path. WP-AC4a: many per batch.
 *
 * ONE SELECTION, MANY BATCHES: pressing Process hands the selection to the
 * pipeline as a batch with its own classification and compartment, and the
 * selection is immediately free for the next case.
 *
 * NF-7: every status has a glyph and words as well as colour. No emoji.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import type { WorkstationPrepPanelProps } from "@/components/upload/workstationPrep";
import { RestrictToPicker } from "@/components/upload/RestrictToPicker";
import type { ExpandProgress, FileRow, MediaContext } from "../types/contract";
import {
  COMMON_TIME_ZONES,
  MAX_RENDERED_ROWS,
  describe,
  describeMatch,
  formatBytes,
  isPhoto,
  localTimeZone,
  matches,
  mediaContextFrom,
  replaceDefaultRank,
  replacementsFrom,
  rowsWithSameName,
  tally,
  type Filter,
  type ReplaceChoice,
  type Tone,
} from "./model";
import {
  addToSelection,
  attachPrep,
  clearSelection,
  computeReport,
  stopDocuments,
  expandInSelection,
  processSelection,
} from "./bridge";
import { usePrep, type Batch, type ComputeReport, type RowProgress, type RuntimeStatus } from "./store";
import "./prep.css";

export function PrepPanel({ onSent }: WorkstationPrepPanelProps) {
  const { snapshot, attaching, attachError, selection, batches, runtime } = usePrep();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [expanding, setExpanding] = useState<string | null>(null);
  const [expandProgress, setExpandProgress] = useState<ExpandProgress | null>(null);
  const [incomplete, setIncomplete] = useState<{ name: string; warnings: string[] } | null>(null);

  useEffect(() => {
    void attachPrep();
  }, []);

  const add = useCallback(async (paths: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await addToSelection(paths);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  // Drag and drop from Explorer. Paths only — nothing is read until Process.
  // Only while this panel is showing; a running batch is unaffected by what
  // is dropped (the batch already owns its files).
  useEffect(() => {
    if (!snapshot) return;
    const off = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "over" || event.payload.type === "enter") setDragging(true);
      else if (event.payload.type === "drop") {
        setDragging(false);
        void add(event.payload.paths);
      } else setDragging(false);
    });
    return () => {
      void off.then((f) => f());
    };
  }, [snapshot, add]);

  useEffect(() => {
    const off = listen<ExpandProgress>("prep://expand-progress", (e) => setExpandProgress(e.payload));
    return () => {
      void off.then((f) => f());
    };
  }, []);

  const handleAdd = async () => {
    const picked = await open({ multiple: true, directory: false });
    if (!picked) return;
    await add(Array.isArray(picked) ? picked : [picked]);
  };

  const handleExpand = async (container: FileRow) => {
    setExpanding(container.id);
    setExpandProgress(null);
    setError(null);
    try {
      const warnings = await expandInSelection(container);
      // Persists until dismissed: "this list is not everything that was in
      // there" must survive being scrolled past.
      setIncomplete(warnings.length > 0 ? { name: container.filename, warnings } : null);
    } catch (e) {
      setError(String(e));
    } finally {
      setExpanding(null);
      setExpandProgress(null);
    }
  };

  const counts = useMemo(() => tally(selection, {}), [selection]);

  if (attaching || (!snapshot && !attachError)) {
    return <div className="kp-panel k-muted">Checking this workstation…</div>;
  }
  // The runtime is still arriving: say that, not "failed to spawn sidecar …
  // not-installed". Preparation attaches by itself once it is in place
  // (bridge.ts, `ready` with `updated`). Until then a file added here would go
  // up unprepared, so the user is told where it would be processed.
  if (!snapshot && runtimeSettingUp(runtime)) {
    return (
      <div className="kp-panel">
        <div className="kp-notice kp-notice--warn" role="status" data-testid="prep-runtime-setup">
          <Glyph kind="busy" />
          <span className="kp-stack">
            <span>{runtimeSetupLine(runtime)}</span>
            {runtime?.state === "downloading" && (
              <progress max={Math.max(1, runtime.total)} value={runtime.done} aria-label="Download progress" />
            )}
            <span className="k-muted kp-small">
              This happens once, and again when the appliance updates. Until it finishes, files are
              prepared by the appliance instead — use <strong>Send directly</strong> if you can’t wait.
            </span>
          </span>
        </div>
      </div>
    );
  }
  if (!snapshot) {
    return (
      <div className="kp-panel">
        <div className="kp-notice kp-notice--bad" role="alert">
          <Glyph kind="bad" />
          <span>
            Workstation preparation isn’t available right now: {attachError}
            {" "}Use <strong>Send directly</strong> to upload instead.
          </span>
        </div>
        <button type="button" className="k-ui-btn k-ui-btn--secondary" onClick={() => {
          usePrep.getState().setSnapshot(null, null);
          void attachPrep();
        }}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="kp-panel">
      {snapshot.handshake !== "ok" && (
        <div className={snapshot.may_process ? "kp-notice kp-notice--warn" : "kp-notice kp-notice--bad"}>
          <Glyph kind={snapshot.may_process ? "warn" : "bad"} />
          <span>{snapshot.handshake_message}</span>
        </div>
      )}
      {error && (
        <div className="kp-notice kp-notice--bad" role="alert">
          <Glyph kind="bad" />
          <span>{error}</span>
          <button type="button" className="kp-link" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
      {incomplete && (
        <div className="kp-notice kp-notice--warn">
          <Glyph kind="warn" />
          <span className="kp-stack">
            <strong>{incomplete.name} was not fully readable.</strong>
            {incomplete.warnings.map((w) => <span key={w}>{w}</span>)}
          </span>
          <button type="button" className="kp-link" onClick={() => setIncomplete(null)}>Dismiss</button>
        </div>
      )}

      {/* ---- the selection being built ---- */}
      <section className="kp-selection" aria-label="New batch">
        {selection.length === 0 ? (
          <div className={dragging ? "k-os-dropzone kp-drop kp-drop--over" : "k-os-dropzone kp-drop"}>
            <p className="kp-drop-line">
              Drop documents here, or
              <button type="button" className="k-ui-btn k-ui-btn--secondary kp-inline-btn" onClick={handleAdd} disabled={busy}>
                choose files
              </button>
            </p>
            <p className="k-muted kp-small">
              Prepared on this computer, then sent to the appliance, which checks them. Nothing is read until you press Process.
            </p>
          </div>
        ) : (
          <>
            <div className="kp-toolbar">
              <h2 className="k-heading kp-section-title">New batch</h2>
              <span className="k-muted kp-small">
                {selection.length} selected · {counts.ready} ready
                {counts.containers > 0 && ` · ${counts.containers} archive${counts.containers === 1 ? "" : "s"} to open`}
                {counts.blocked > 0 && ` · ${counts.blocked} will not be sent`}
              </span>
              <span className="kp-spacer" />
              <button type="button" className="k-ui-btn k-ui-btn--secondary" onClick={handleAdd} disabled={busy}>
                Add files…
              </button>
              <button type="button" className="k-ui-btn k-ui-btn--secondary" onClick={() => void clearSelection()} disabled={busy}>
                Clear
              </button>
              <button
                type="button"
                className="k-ui-btn k-ui-btn--primary"
                onClick={() => setReviewing(true)}
                disabled={busy || counts.ready === 0 || !snapshot.may_process}
              >
                {counts.ready === 0 && counts.containers > 0
                  ? "Open the archive first"
                  : `Process ${counts.ready} file${counts.ready === 1 ? "" : "s"}…`}
              </button>
            </div>
            <div className={dragging ? "kp-rows kp-rows--over" : "kp-rows"}>
              <Rows
                files={selection}
                progress={{}}
                onExpand={handleExpand}
                expanding={expanding}
                expandProgress={expandProgress}
              />
            </div>
            <p className="k-muted kp-small kp-hint">Drop more files anywhere on this panel to add them to this batch.</p>
          </>
        )}
      </section>

      {/* ---- batches already sent ---- */}
      {batches.map((b) => (
        <BatchCard key={b.id} batch={b} />
      ))}

      {reviewing && (
        <ReviewDialog
          count={counts.ready}
          photoCount={selection.filter((f) => f.supported_type && isPhoto(f.filename)).length}
          sameName={rowsWithSameName(selection)}
          onCancel={() => setReviewing(false)}
          onProcess={(rank, labelKeys, media, replacements, caseHandle) => {
            setReviewing(false);
            void processSelection(rank, labelKeys, onSent, media, replacements, caseHandle);
          }}
        />
      )}
    </div>
  );
}

function BatchCard({ batch }: { batch: Batch }) {
  const progress = usePrep((s) => s.progress);
  const dismiss = usePrep((s) => s.dismissBatch);
  const [filter, setFilter] = useState<Filter>("all");
  const counts = useMemo(() => tally(batch.rows, progress), [batch.rows, progress]);
  const total = batch.rows.length;
  const finished = counts.finished === total || (batch.error !== null && batch.finishedAt !== null);
  const visible = useMemo(
    () => batch.rows.filter((f) => matches(filter, f, progress[f.id]?.stage)),
    [batch.rows, filter, progress],
  );
  const started = new Date(batch.startedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  // Rows the user asked to stop, shown as "Stopping…" until the backend
  // reports them not sent.
  const [stopping, setStopping] = useState<Set<string>>(() => new Set());
  const stoppableIds = batch.rows
    .filter((f) => !batch.finishedAt && stoppable(progress[f.id]?.stage?.state) && !stopping.has(f.id))
    .map((f) => f.id);
  const stop = (ids: string[]) => {
    setStopping((s) => new Set([...s, ...ids]));
    void stopDocuments(ids);
  };

  return (
    <section className="kp-batch" aria-label={`Batch ${batch.number}`}>
      <div className="kp-toolbar">
        <h2 className="k-heading kp-section-title">Batch {batch.number}</h2>
        {/* What this batch went up as — the most consequential fact on the
            card. Past tense once it is over. */}
        <span className="kp-assignment">
          <span className="k-muted">{finished ? "Sent as" : "Sending as"}</span>{" "}
          {batch.classificationLabel}
          <span className="k-muted"> · </span>
          {batch.labelNames.length > 0 ? batch.labelNames.join(", ") : "No compartment change"}
        </span>
        <span className="k-muted kp-small">started {started}</span>
        <span className="kp-spacer" />
        {!finished && stoppableIds.length > 0 && (
          <button
            type="button"
            className="k-ui-btn k-ui-btn--secondary"
            data-testid="prep-stop-batch"
            onClick={() => stop(stoppableIds)}
          >
            {stoppableIds.length === 1 ? "Stop the one not yet sent" : `Stop all ${stoppableIds.length} not yet sent`}
          </button>
        )}
        {finished && (
          <button type="button" className="k-ui-btn k-ui-btn--secondary" onClick={() => dismiss(batch.id)}>
            Dismiss
          </button>
        )}
      </div>

      {batch.error && (
        <div className="kp-notice kp-notice--bad" role="alert">
          <Glyph kind="bad" />
          <span>{batch.error}</span>
        </div>
      )}

      <div className="kp-summary">
        {finished ? (
          <>
            {counts.cleanlyIngested > 0 && <span className="kp-outcome kp-good"><Glyph kind="good" /> {counts.cleanlyIngested} ingested</span>}
            {counts.fellBack > 0 && <span className="kp-outcome kp-warn"><Glyph kind="warn" /> {counts.fellBack} processed by the appliance</span>}
            {counts.notIngested > 0 && <span className="kp-outcome kp-bad"><Glyph kind="bad" /> {counts.notIngested} not sent</span>}
          </>
        ) : (
          <>
            <div className="kp-bar" role="progressbar" aria-valuenow={counts.finished} aria-valuemin={0} aria-valuemax={total}>
              <i style={{ width: `${(counts.finished / Math.max(total, 1)) * 100}%` }} />
            </div>
            <span className="kp-small" aria-live="polite">{counts.finished} of {total} finished</span>
          </>
        )}
      </div>

      <div className="kp-filters">
        {(
          [
            ["all", "All", total],
            ["working", "In progress", counts.working],
            ["done", "Ingested", counts.done],
            ["attention", "Needs attention", counts.attention],
          ] as [Filter, string, number][]
        )
          .filter(([key, , n]) => n > 0 || key === "all" || key === filter)
          .map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              className="kp-chip"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label} <span className="kp-chip-n">{n}</span>
            </button>
          ))}
      </div>

      <div className="kp-rows">
        <Rows
          files={visible}
          progress={progress}
          onStop={batch.finishedAt ? undefined : (f) => stop([f.id])}
          stopping={stopping}
        />
      </div>
    </section>
  );
}

function Rows({
  files,
  progress,
  onExpand,
  expanding,
  expandProgress,
  onStop,
  stopping,
}: {
  files: FileRow[];
  progress: Record<string, RowProgress>;
  onExpand?: (file: FileRow) => void;
  expanding?: string | null;
  expandProgress?: ExpandProgress | null;
  onStop?: (file: FileRow) => void;
  stopping?: Set<string>;
}) {
  // Capped, and the hidden count stated: a truncated list must never be
  // presented as a complete one.
  const shown = files.length > MAX_RENDERED_ROWS ? files.slice(0, MAX_RENDERED_ROWS) : files;
  const hidden = files.length - shown.length;
  return (
    <>
      {/* The same k-table the Documents screen's register and pipeline
          events use, so Prep's lists read as part of the screen. */}
      <table className="k-table kp-table">
        <thead>
          <tr>
            <th>Type</th>
            <th>Document</th>
            <th className="kp-num">Size</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((file) => (
            <Row
              key={file.id}
              file={file}
              progress={progress}
              onExpand={onExpand}
              expanding={expanding === file.id}
              expandProgress={expandProgress?.id === file.id ? expandProgress : null}
              onStop={onStop}
              stopping={stopping?.has(file.id) ?? false}
            />
          ))}
        </tbody>
      </table>
      {hidden > 0 && (
        <p className="k-muted kp-small kp-more">
          {hidden.toLocaleString()} more row{hidden === 1 ? "" : "s"} not shown — the counts above cover all {files.length.toLocaleString()}
        </p>
      )}
    </>
  );
}

/** Status as the screen's own chips — glyph AND words, never colour alone. */
const CHIP: Record<Tone, string> = {
  good: "k-chip k-chip-green",
  warn: "k-chip k-chip-amber",
  bad: "k-chip k-chip-red",
  // "busy" is blue, deliberately NOT green: Sent is not Ingested.
  busy: "k-chip k-chip-blue",
  idle: "k-chip k-chip-slate",
};

function Row({
  file,
  progress,
  onExpand,
  expanding,
  expandProgress,
  onStop,
  stopping,
}: {
  file: FileRow;
  progress: Record<string, RowProgress>;
  onExpand?: (file: FileRow) => void;
  expanding?: boolean;
  expandProgress?: ExpandProgress | null;
  onStop?: (file: FileRow) => void;
  stopping?: boolean;
}) {
  const stage = progress[file.id]?.stage;
  const status = describe(
    file,
    stage,
    progress[file.id]?.local_failure,
    progress[file.id]?.described_here === true,
  );
  const canStop = onStop !== undefined && stoppable(stage?.state);
  return (
    <tr className={status.blocked ? "kp-row--blocked" : undefined}>
      <td className="kp-kind">{file.extension || "—"}</td>
      <td>
        <div className="kp-name" title={file.from_container ?? file.filename}>{file.filename}</div>
        {file.from_container && <div className="kp-detail k-muted" title={file.from_container}>{file.from_container}</div>}
        {file.note && (
          <div className="kp-detail kp-warn"><Glyph kind="warn" /> <span>{file.note}</span></div>
        )}
        {status.detail && (
          <div className={`kp-detail${status.detailTone ? ` kp-${status.detailTone}` : " k-muted"}`}>
            {status.detailTone && <Glyph kind={status.detailTone} />} <span>{status.detail}</span>
          </div>
        )}
        {file.is_container && !stage && onExpand && (
          <div className="kp-detail">
            <button type="button" className="k-btn k-btn-sm" disabled={expanding} onClick={() => onExpand(file)}>
              {expanding ? "Opening…" : "Open"}
            </button>
            {expanding && <ExpandBar progress={expandProgress ?? null} />}
          </div>
        )}
      </td>
      <td className="kp-num k-muted">{formatBytes(file.size_bytes)}</td>
      <td>
        <span className={CHIP[status.tone]}>
          {status.tone !== "idle" && <Glyph kind={status.tone} />} {status.label}
        </span>
        {canStop && (
          <button
            type="button"
            className="k-btn k-btn-sm kp-stop"
            data-testid="prep-stop-row"
            disabled={stopping}
            onClick={() => onStop(file)}
            aria-label={`Stop ${file.filename}`}
          >
            {stopping ? "Stopping…" : "Stop"}
          </button>
        )}
      </td>
    </tr>
  );
}

function ExpandBar({ progress }: { progress: ExpandProgress | null }) {
  const total = progress?.total ?? null;
  const done = progress?.done ?? 0;
  const percent = total ? Math.min(100, Math.round((done / total) * 100)) : null;
  return (
    <span className="kp-expand">
      <span
        className={percent === null ? "kp-bar kp-bar--indeterminate" : "kp-bar"}
        role="progressbar"
        aria-valuenow={percent ?? undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Opening container"
      >
        <i style={percent === null ? undefined : { width: `${percent}%` }} />
      </span>
      <span className="kp-small">
        {total === null ? (done > 0 ? `${done.toLocaleString()} found…` : "Counting…") : `${done.toLocaleString()} of ${total.toLocaleString()}`}
      </span>
    </span>
  );
}

/**
 * Review before processing. Lists ONLY the classifications and compartments
 * the appliance returned for this session; the appliance re-validates the
 * choice when it issues the classification token.
 */
function ReviewDialog({
  count,
  photoCount,
  sameName,
  onCancel,
  onProcess,
}: {
  count: number;
  photoCount: number;
  /** Rows with a visible document of the same name (WP-AC2, δ). */
  sameName: FileRow[];
  onCancel: () => void;
  onProcess: (
    rank: number,
    labelKeys: string[],
    media: MediaContext | null,
    replacements: Record<string, string>,
    caseHandle: string,
  ) => void;
}) {
  const snapshot = usePrep((s) => s.snapshot)!;
  const runtime = usePrep((s) => s.runtime);
  // What transcription runs on: the warm sidecar reports it a few seconds
  // after sign-in, so ask until it has.
  const [compute, setCompute] = useState<ComputeReport | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const c = await computeReport();
      if (!live) return;
      if (c) setCompute(c);
      else timer = setTimeout(ask, 3000);
    };
    void ask();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, []);
  const [rank, setRank] = useState(snapshot.default_classification_rank);
  // WP-AC2 δ: Keep both is every row's default. `replacing` holds the rows
  // switched to Replace it; `targets` the identity picked for each (a row
  // with one match gets it at once, a row with several waits for a pick).
  const [replacing, setReplacing] = useState<Record<string, boolean>>({});
  const [targets, setTargets] = useState<Record<string, ReplaceChoice>>({});
  // ε: the level follows the replace target until the user picks one
  // themselves; after that their choice stands.
  const [rankTouched, setRankTouched] = useState(false);
  const assignableRanks = snapshot.assignable_classifications.map((c) => c.rank);
  const choices: Record<string, ReplaceChoice> = {};
  for (const f of sameName) choices[f.id] = replacing[f.id] ? (targets[f.id] ?? null) : null;
  const unpicked = sameName.filter((f) => replacing[f.id] && !targets[f.id]).length;
  const replaceCount = Object.keys(replacementsFrom(sameName, choices)).length;
  const followRank = replaceDefaultRank(sameName, choices, assignableRanks);

  function choose(row: FileRow, replace: boolean, target?: string) {
    const nextReplacing = { ...replacing, [row.id]: replace };
    const nextTargets = { ...targets };
    if (target !== undefined) nextTargets[row.id] = target;
    else if (replace && row.same_name_on_appliance.length === 1) {
      nextTargets[row.id] = row.same_name_on_appliance[0].document;
    }
    setReplacing(nextReplacing);
    setTargets(nextTargets);
    if (rankTouched) return;
    const next: Record<string, ReplaceChoice> = {};
    for (const f of sameName) next[f.id] = nextReplacing[f.id] ? (nextTargets[f.id] ?? null) : null;
    const follow = replaceDefaultRank(sameName, next, assignableRanks);
    setRank(follow ?? snapshot.default_classification_rank);
  }
  // No label by default (D8). Never pre-selected. WP-AC4a: a set of keys.
  const [labelKeys, setLabelKeys] = useState<string[]>([]);
  // WP-AC5b (contract v4): "Restrict to…" — "" reads "Not restricted".
  const [caseHandle, setCaseHandle] = useState("");
  // WP-V4a photo details. Timezone defaults to this computer's zone — the
  // detective's own, and the right guess for a local camera. Everything
  // else starts blank: no detail is ever invented for them.
  const [caseNumber, setCaseNumber] = useState("");
  const [cameraLabel, setCameraLabel] = useState("");
  const [timezone, setTimezone] = useState(localTimeZone());
  const [clockMinutes, setClockMinutes] = useState("");
  const clockValid = clockMinutes.trim() === "" || /^[+-]?\d{1,5}$/.test(clockMinutes.trim());

  function photoDetails(): MediaContext | null {
    if (photoCount === 0) return null;
    return mediaContextFrom({ caseNumber, cameraLabel, timezone, clockMinutes });
  }
  const label = snapshot.assignable_classifications.find((c) => c.rank === rank)?.label ?? String(rank);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="k-ui-dialog__backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="k-ui-dialog kp-dialog" role="dialog" aria-modal="true" aria-label="Review before processing">
        <h2 className="k-ui-dialog__title">Review before processing</h2>
        <div className="k-ui-dialog__body">
          <p className="kp-small">
            {count} document{count === 1 ? "" : "s"} will be prepared on this computer and sent as one batch.
          </p>

          {/* WP-AC2 δ: one question per file whose name a visible document
              already carries. Keep both is the default and comes first. Worded
              with no hint that a list could be incomplete (D4). */}
          {sameName.length > 0 && (
            <div className="kp-same-name">
              {sameName.map((row, index) => {
                const replace = Boolean(replacing[row.id]);
                const several = row.same_name_on_appliance.length > 1;
                return (
                  <div key={row.id} className="kp-same-name-row">
                    <p className="kp-same-name-title">
                      A document named <strong>{row.filename}</strong> already exists
                      {several ? ` (${row.same_name_on_appliance.length} of them)` : ""}.
                    </p>
                    <div className="kp-choice" role="group" aria-label={`${row.filename}: replace or keep both`}>
                      <button
                        type="button"
                        className={`k-ui-btn ${replace ? "k-ui-btn--secondary" : "k-ui-btn--primary"}`}
                        aria-pressed={!replace}
                        autoFocus={index === 0}
                        onClick={() => choose(row, false)}
                      >
                        Keep both
                      </button>
                      <button
                        type="button"
                        className={`k-ui-btn ${replace ? "k-ui-btn--primary" : "k-ui-btn--secondary"}`}
                        aria-pressed={replace}
                        onClick={() => choose(row, true)}
                      >
                        Replace it
                      </button>
                    </div>
                    {replace && !several && (
                      <p className="kp-small k-muted">
                        Replaces {describeMatch(row.same_name_on_appliance[0])}.
                      </p>
                    )}
                    {replace && several && (
                      <fieldset className="kp-targets">
                        <legend className="kp-small">Which one?</legend>
                        {row.same_name_on_appliance.map((m) => (
                          <label key={m.document}>
                            <input
                              type="radio"
                              name={`kp-replace-${row.id}`}
                              checked={targets[row.id] === m.document}
                              onChange={() => choose(row, true, m.document)}
                            />
                            <span>{describeMatch(m)}</span>
                          </label>
                        ))}
                      </fieldset>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <label className="kp-field">
            <span className="kp-field-label">Classification</span>
            <select
              className="k-input"
              value={rank}
              onChange={(e) => {
                setRank(Number(e.target.value));
                setRankTouched(true);
              }}
              autoFocus={sameName.length === 0}
            >
              {snapshot.assignable_classifications.map((c) => (
                <option key={c.rank} value={c.rank}>{c.label}</option>
              ))}
            </select>
            <span className="kp-small k-muted">Your appliance decides which classifications you may assign.</span>
            {replaceCount > 0 && !rankTouched && followRank !== null && (
              <span className="kp-small k-muted">
                Set to the level of the document {replaceCount === 1 ? "being" : "documents being"} replaced.
              </span>
            )}
            {replaceCount > 0 && followRank === null && (
              <span className="kp-small k-muted">
                The whole batch is sent at the level chosen here, including the documents it replaces.
              </span>
            )}
          </label>

          {/* Rendered only when the user holds the capability — NOT a disabled
              picker, which would itself disclose that compartments exist. */}
          {/* WP-AC4a (contract v3): many labels per document. "No compartment
              change" is the meaning of none chosen, kept word for word
              (WP-UX2 §3-δ item 7). Only the labels the appliance supplied are
              listed, with no word about any it left out (δ-2), and no
              label's visibility is shown (δ-8). */}
          {snapshot.may_assign_labels && (
            <fieldset className="kp-fieldset kp-targets">
              <legend className="kp-field-label">Labels</legend>
              <label>
                <input
                  type="checkbox"
                  checked={labelKeys.length === 0}
                  onChange={() => setLabelKeys([])}
                />
                <span>No compartment change</span>
              </label>
              {snapshot.assignable_labels.map((c) => (
                <label key={c.key}>
                  <input
                    type="checkbox"
                    checked={labelKeys.includes(c.key)}
                    onChange={(e) =>
                      setLabelKeys((prev) =>
                        e.target.checked ? [...prev, c.key] : prev.filter((k) => k !== c.key),
                      )
                    }
                  />
                  <span>{c.label}</span>
                </label>
              ))}
            </fieldset>
          )}

          {/* WP-AC5b: the web upload screen's picker, word for word, with
              the label-gap warning. Renders nothing for a user on no case
              who may not create one. */}
          <RestrictToPicker
            id="prep-restrict-to"
            canCreate={snapshot.may_create_case}
            value={caseHandle}
            onChange={setCaseHandle}
            gapQuery={{ rank, labelKeys }}
          />

          {photoCount > 0 && (
            <fieldset className="kp-fieldset">
              <legend className="kp-field-label">
                Photo details · {photoCount} photo{photoCount === 1 ? "" : "s"}
              </legend>
              <span className="kp-small k-muted">
                Optional. Applies to every photo in this batch. The appliance reads each photo's
                own date and time, and uses these details to fill in what the camera didn't record.
              </span>
              <label className="kp-field">
                <span className="kp-field-label">Case number</span>
                <input className="k-input" id="kp-media-case" value={caseNumber} maxLength={64}
                  onChange={(e) => setCaseNumber(e.target.value)} placeholder="e.g. 26-4471" />
              </label>
              <label className="kp-field">
                <span className="kp-field-label">Camera or location</span>
                <input className="k-input" id="kp-media-camera" value={cameraLabel} maxLength={128}
                  onChange={(e) => setCameraLabel(e.target.value)} placeholder="e.g. Elm St gas station, pump camera" />
              </label>
              <label className="kp-field">
                <span className="kp-field-label">Time zone the camera was set to</span>
                <input className="k-input" id="kp-media-tz" value={timezone} list="kp-media-tz-list"
                  onChange={(e) => setTimezone(e.target.value)} placeholder="America/Toronto or -04:00" />
                <datalist id="kp-media-tz-list">
                  {COMMON_TIME_ZONES.map((z) => <option key={z} value={z} />)}
                </datalist>
                <span className="kp-small k-muted">Used only when a photo doesn't record its own time zone.</span>
              </label>
              <label className="kp-field">
                <span className="kp-field-label">Camera clock correction, in minutes</span>
                <input className="k-input" id="kp-media-clock" value={clockMinutes} inputMode="numeric"
                  onChange={(e) => setClockMinutes(e.target.value)} placeholder="0"
                  aria-invalid={!clockValid} />
                <span className={`kp-small ${clockValid ? "k-muted" : "kp-error"}`}>
                  {clockValid
                    ? "If the camera's clock was 10 minutes fast, enter -10. Leave blank if it was right."
                    : "Enter whole minutes, like -10 or 5."}
                </span>
              </label>
            </fieldset>
          )}

          <div className="kp-field">
            <span className="kp-field-label">Extraction settings</span>
            <dl className="kp-readonly">
              <div><dt>Docling version</dt><dd>{snapshot.docling_version}</dd></div>
              <div data-testid="prep-runtime-id">
                <dt>Runtime</dt>
                <dd>{runtime?.state === "ready" && runtime.runtime_id ? runtime.runtime_id : "-"}</dd>
              </div>
              <div data-testid="prep-compute">
                <dt>Transcribes on</dt>
                <dd>{computeText(compute)}</dd>
              </div>
              {Object.entries(snapshot.profile_summary).map(([key, value]) => (
                <div key={key}>
                  <dt>{key.replace(/_/g, " ")}</dt>
                  <dd>{settingText(value)}</dd>
                </div>
              ))}
            </dl>
            <span className="kp-small k-muted">Set by your appliance. These cannot be changed here.</span>
          </div>
        </div>
        <div className="k-ui-dialog__actions">
          <button type="button" className="k-ui-btn k-ui-btn--secondary" onClick={onCancel}>Cancel</button>
          {unpicked > 0 && (
            <span className="kp-small kp-error">Choose which document to replace.</span>
          )}
          <button type="button" className="k-ui-btn k-ui-btn--primary" disabled={!clockValid || unpicked > 0}
            onClick={() =>
              onProcess(rank, labelKeys, photoDetails(), replacementsFrom(sameName, choices), caseHandle)
            }>
            Process as {label}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Text plus glyph for every status — never colour alone (NF-7). No emoji. */
/** Checking, downloading or installing the workstation runtime. */
/** Whether a row can still be stopped: waiting, being prepared, or uploading.
 *  No progress yet means waiting its turn in the batch. Once the appliance
 *  has it ("sent" and after), stopping is past - delete it in Documents. */
function stoppable(state: string | undefined): boolean {
  return (
    state === undefined ||
    state === "starting" ||
    state === "queued" ||
    state === "hashing" ||
    state === "requesting-token" ||
    state === "parsing" ||
    state === "sending"
  );
}

/** "GPU: NVIDIA GeForce RTX 3060", or the CPU and why. */
function computeText(c: ComputeReport | null): string {
  if (!c) return "Checking…";
  if (c.cuda_available && c.gpu) return `GPU: ${c.gpu}`;
  if (c.gpu_capable_build === false) return "CPU (this runtime has no GPU support)";
  return "CPU (no usable NVIDIA GPU found)";
}

/** One extraction setting as text. A group of settings (the request, the
 *  video profile) reads "key: value, ..." rather than "[object Object]". */
function settingText(value: unknown): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value === null || value === undefined) return "-";
  if (Array.isArray(value)) return value.map(settingText).join(", ");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${settingText(v)}`)
      .join(", ");
  }
  return String(value);
}

function runtimeSettingUp(r: RuntimeStatus | null): boolean {
  return r?.state === "checking" || r?.state === "downloading" || r?.state === "installing";
}

function runtimeSetupLine(r: RuntimeStatus | null): string {
  const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
  if (r?.state === "downloading") {
    return `Setting up document tools on this computer — ${gb(r.done)} of ${gb(r.total)} GB downloaded.`;
  }
  if (r?.state === "installing") return "Setting up document tools on this computer — installing…";
  return "Checking this computer’s document tools against the appliance…";
}

function Glyph({ kind }: { kind: Tone }) {
  const mark = { good: "✓", warn: "△", bad: "✕", busy: "→", idle: "" }[kind];
  return <span aria-hidden="true" className="kp-glyph">{mark}</span>;
}


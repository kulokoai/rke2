"use client";

/**
 * WP-B3 — Agent Studio (Phase B read-only research agents).
 *
 * The UI is a WINDOW onto the gated backend — every trust signal it shows
 * (clearance chips, brief classification banner, freshness, the amber
 * unverified-comparison chip, [n] citations) is produced server-side and
 * rendered VERBATIM. No enforcement lives here: both slugs and both
 * clearance rules are re-checked by kuloko-api on every call; this screen
 * only reflects them (per-surface: agent.run shows run/read/download,
 * agent.create shows manage — independently).
 *
 * From the wireframe's Agent Studio we take the name, nav identity, and
 * card language ONLY — templates/deploy/schedules/checkpoints/workflows
 * are D5 exclusions (locked plan).
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { useStackedTable } from "@/lib/useStackedTable";
import { cp } from "@/lib/api/controlPlane";
import type { ClassificationsResponse, ClassificationRung } from "@/lib/api/controlPlane";
import {
  briefDownloadUrl,
  cancelRun,
  createAgent,
  fetchBriefHtml,
  getRun,
  listAgents,
  listRuns,
  startRun,
  updateAgent,
  type AgentRecord,
  type AgentRunDetail,
  type AgentRunSummary
} from "@/lib/api/agentClient";
import { ApiError } from "@/lib/api/controlPlane";
import { clearanceChipClass } from "@/lib/chips";
import { formatIdentity } from "@/lib/identity";
import {
  BOUND_CAPS,
  BOUND_DEFAULTS,
  boundsError,
  boundsSummary,
  agentLevelList,
  ceilingOptions,
  runDuration,
  runProgressLine
} from "@/lib/agents/runProgress";
import { watchAgentRun } from "@/lib/notifications/agentRuns";
import { useCatalogModels, type CatalogModel } from "@/lib/chat/useCatalogModels";

const POLL_MS = 5000;

// PRM-12: people read "Protected B", not "PROTECTED_B". An older API that
// sends no label falls back to the code.
function levelLabel(c: { code: string; display_label?: string | null }): string {
  return c.display_label || c.code;
}

// ── The brief viewer: the server's own HTML, byte-for-byte ──────────────────
// Rendered via a sandboxed iframe (no scripts allowed; allow-same-origin is
// safe for srcdoc-with-no-scripts and lets us size-to-content). The locked
// no-clip rule: the iframe grows to the document's full height — the PAGE
// scrolls, the iframe never does, so chips and the sources list can never
// be clipped by a fixed panel (the citation-drawer lesson).
function BriefViewer(props: { runId: string; onClose: () => void }) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // PRM-18: the viewer renders above the runs table, off-screen; without
  // this, clicking Read looked like nothing happened.
  useEffect(() => {
    cardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [props.runId]);

  useEffect(() => {
    fetchBriefHtml(props.runId).then(setHtml).catch((e) =>
      setError(e instanceof Error ? e.message : "Brief fetch failed.")
    );
  }, [props.runId]);

  const sizeToContent = useCallback(() => {
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (frame && doc?.documentElement) {
      frame.style.height = `${doc.documentElement.scrollHeight + 24}px`;
    }
  }, []);

  return (
    <div className="k-card" style={{ marginTop: 16 }} ref={cardRef}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <h2 className="k-heading">Research brief</h2>
        <div style={{ display: "flex", gap: 8 }}>
          <a
            className="k-btn k-btn-primary k-btn-sm"
            href={briefDownloadUrl(props.runId)}
            download
          >
            ⬇ Download
          </a>
          <button type="button" className="k-btn k-btn-secondary k-btn-sm" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>
      {error ? <p className="k-chip k-chip-red">{error}</p> : null}
      {html !== null ? (
        <iframe
          ref={frameRef}
          title="Research brief"
          sandbox="allow-same-origin"
          srcDoc={html}
          onLoad={sizeToContent}
          style={{ width: "100%", border: "1px solid var(--line, #d7dbe4)", borderRadius: 6, minHeight: 320, display: "block", background: "#fff" }}
        />
      ) : !error ? (
        <p className="k-muted">Loading brief…</p>
      ) : null}
    </div>
  );
}

// ── Run surface (agent.run) ─────────────────────────────────────────────────
function RunPanel(props: {
  agents: AgentRecord[];
  // WP-AC3b: labels for each agent's level set (empty = fall back to clearance).
  ladder: ClassificationRung[];
  runs: AgentRunSummary[];
  onRunsChanged: () => void;
}) {
  const enabled = props.agents.filter((a) => a.enabled);
  const [agentId, setAgentId] = useState("");
  const [question, setQuestion] = useState("");
  const [activeRun, setActiveRun] = useState<AgentRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const resumedRef = useRef(false);
  const { onRunsChanged } = props;

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const pollRun = useCallback(
    (runId: string) => {
      stopPolling();
      const tick = async () => {
        try {
          const run = await getRun(runId);
          setActiveRun(run);
          if (run.status !== "running") {
            stopPolling();
            onRunsChanged();
          }
        } catch {
          // transient poll failure — keep trying until terminal
        }
      };
      tick();
      pollRef.current = setInterval(tick, POLL_MS);
    },
    [onRunsChanged, stopPolling]
  );

  useEffect(() => stopPolling, [stopPolling]);

  // PRM-11: coming back to the page during a run used to show "running" in
  // the table with no progress and no way to act. Pick the live run back up
  // once, from the history the server already returned.
  useEffect(() => {
    if (resumedRef.current || activeRun) return;
    const live = props.runs.find((r) => r.status === "running");
    if (live) {
      resumedRef.current = true;
      pollRun(live.id);
    }
  }, [props.runs, activeRun, pollRun]);

  async function run() {
    if (!agentId || question.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const started = await startRun(agentId, question.trim());
      pollRun(started.run_id);
      // Keeps reporting to the notification area after this screen unmounts.
      watchAgentRun(started.run_id, enabled.find((a) => a.id === agentId)?.name ?? "Agent");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setError("A run is already in progress — one at a time per user. It keeps running; check My runs below.");
      } else {
        setError(e instanceof Error ? e.message : "Run failed to start.");
      }
    } finally {
      setBusy(false);
    }
  }

  // PRM-02: stop a mistaken run instead of waiting up to 15 minutes for it.
  async function cancel() {
    if (!activeRun) return;
    if (!window.confirm("Stop this run? It is recorded as cancelled and no brief is written.")) return;
    setCancelling(true);
    setError(null);
    try {
      await cancelRun(activeRun.id);
      pollRun(activeRun.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not cancel the run.");
    } finally {
      setCancelling(false);
    }
  }

  const selected = enabled.find((a) => a.id === agentId) ?? null;
  const running = activeRun?.status === "running";

  return (
    <div className="k-card" style={{ marginTop: 16 }}>
      <h2 className="k-heading">Run a research agent</h2>
      <p className="k-muted">
        The agent plans sub-questions, gathers through the same access-checked
        retrieval as chat, and writes a cited brief marked with its level. A run takes
        1–15 minutes.
      </p>
      <div className="k-input-group">
        <label className="k-input-label" htmlFor="agent-picker">Agent</label>
        <select
          id="agent-picker"
          className="k-select"
          value={agentId}
          onChange={(e) => setAgentId(e.target.value)}
        >
          <option value="">Select an agent…</option>
          {enabled.map((a) => (
            <option key={a.id} value={a.id}>
              {/* PRM-12: a display label, and words, not "ceiling PB".
                  WP-AC3b (γ): the agent's level SET, not "up to" one level. */}
              {a.name} — reads {agentLevelList(a, props.ladder).map((l) => l.display_label).join(", ")}
            </option>
          ))}
        </select>
        {selected ? (
          <p className="k-muted gap-prm-agent-about" data-testid="agent-about">
            {selected.description ? <>{selected.description} </> : null}
            This agent reads {agentLevelList(selected, props.ladder).map((l) => l.display_label).join(", ")}. A run
            reads only the levels both this agent and you hold.
          </p>
        ) : null}
      </div>
      <div className="k-input-group">
        <label className="k-input-label" htmlFor="agent-question">Research question</label>
        <textarea
          id="agent-question"
          className="k-input"
          rows={3}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="What should the agent research?"
        />
      </div>
      <button
        type="button"
        className="k-btn k-btn-primary"
        onClick={run}
        disabled={busy || !agentId || question.trim().length < 3}
      >
        ▶ Run agent
      </button>
      {error ? <p className="k-chip k-chip-gold" style={{ marginTop: 10 }}>{error}</p> : null}
      {activeRun ? (
        <div style={{ marginTop: 12 }} data-testid="active-run">
          <p className="gap-prm-run-line">
            <span className={activeRun.status === "failed" ? "k-chip k-chip-red" : "k-chip k-chip-blue"}>
              {runProgressLine(activeRun)}
            </span>{" "}
            <span className={clearanceChipClass(activeRun.effective_clearance.rank)}>
              {running ? "Running at " : "Ran at "}
              {levelLabel(activeRun.effective_clearance)}
            </span>{" "}
            <span className="k-muted">(most sensitive of the levels both the agent and you hold)</span>
            {running ? (
              <button
                type="button"
                className="k-btn k-btn-secondary k-btn-sm"
                onClick={cancel}
                disabled={cancelling}
              >
                {cancelling ? "Cancelling…" : "Cancel run"}
              </button>
            ) : null}
          </p>
          {activeRun.plan?.sub_questions?.length ? (
            <ol className="k-muted" style={{ margin: "6px 0 0 18px" }}>
              {activeRun.plan.sub_questions.map((q, i) => (
                <li key={i}>
                  {i < activeRun.sub_questions_used ? "✓ " : "· "}
                  {q}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// PRM-11: one run's details, from the single-run route (owner-scoped there).
function RunDetail(props: { runId: string }) {
  const [run, setRun] = useState<AgentRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getRun(props.runId)
      .then(setRun)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the run."));
  }, [props.runId]);
  if (error) return <p className="k-chip k-chip-red">{error}</p>;
  if (!run) return <p className="k-muted">Loading run…</p>;
  return (
    <div className="gap-prm-run-detail" data-testid="run-detail">
      <p style={{ margin: 0 }}>
        <span className={run.status === "failed" ? "k-chip k-chip-red" : "k-chip k-chip-slate"}>
          {runProgressLine(run)}
        </span>{" "}
        <span className="k-muted">
          Ran at {levelLabel(run.effective_clearance)} · {run.sub_questions_used} sub-question
          {run.sub_questions_used === 1 ? "" : "s"} answered · {run.retrievals_used} search
          {run.retrievals_used === 1 ? "" : "es"}
        </span>
      </p>
      {run.plan?.sub_questions?.length ? (
        <ol className="k-muted" style={{ margin: "6px 0 0 18px" }}>
          {run.plan.sub_questions.map((q, i) => (
            <li key={i}>
              {i < run.sub_questions_used ? "✓ " : "· "}
              {q}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

// ── Run history + brief access (agent.run) ──────────────────────────────────
function RunHistory(props: {
  runs: AgentRunSummary[];
  onView: (runId: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  // Narrow windows: rows stack with their column labels (kuloko-responsive.css).
  const tableRef = useStackedTable();
  return (
    <div className="k-card" style={{ marginTop: 16 }}>
      <h2 className="k-heading">My runs</h2>
      {/* PRM-18: always shown, so a first-time runner can tell where runs go. */}
      {!props.runs.length ? (
        <p className="k-muted">No runs yet — your runs appear here.</p>
      ) : (
        <table ref={tableRef} className="k-table k-table-stack k-stack-860 k-stack-actions-last">
          <thead>
            <tr>
              <th>Question</th>
              <th>Agent</th>
              <th>Started</th>
              <th>Duration</th>
              <th>Status</th>
              <th>Brief</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {props.runs.map((run) => (
              <Fragment key={run.id}>
                <tr>
                  <td style={{ maxWidth: 300, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {run.question}
                  </td>
                  <td>{run.agent_name}</td>
                  <td className="gap-prm-nowrap">{new Date(run.started_at).toLocaleString()}</td>
                  <td className="gap-prm-nowrap">{runDuration(run.started_at, run.finished_at)}</td>
                  <td>
                    <span
                      className={run.status === "failed" ? "k-chip k-chip-red" : run.status === "running" ? "k-chip k-chip-blue" : "k-chip k-chip-green"}
                      title={run.status === "failed" && run.error ? run.error : undefined}
                    >
                      {run.status}
                    </span>
                  </td>
                  <td>
                    {run.brief_classification ? (
                      // PRM-17: coloured by the brief's own level, not the run's.
                      <span className={run.brief_rank != null ? clearanceChipClass(run.brief_rank) : "k-chip k-chip-slate"}>
                        {run.brief_label ?? run.brief_classification}
                      </span>
                    ) : (
                      <span className="k-muted">—</span>
                    )}
                  </td>
                  <td className="gap-prm-nowrap">
                    <button
                      type="button"
                      className="k-btn k-btn-secondary k-btn-sm"
                      aria-expanded={openId === run.id}
                      onClick={() => setOpenId((cur) => (cur === run.id ? null : run.id))}
                    >
                      Details
                    </button>{" "}
                    {run.has_brief ? (
                      <button type="button" className="k-btn k-btn-secondary k-btn-sm" onClick={() => props.onView(run.id)}>
                        Read
                      </button>
                    ) : null}
                  </td>
                </tr>
                {openId === run.id ? (
                  <tr>
                    <td colSpan={7}>
                      <RunDetail runId={run.id} />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Agent form: one form for create AND edit (PRM-01) ───────────────────────
function AgentForm(props: {
  agent: AgentRecord | null; // null = create
  ladder: ClassificationRung[];
  heldCodes: string[]; // WP-AC3a: the caller's held level codes
  models: CatalogModel[];
  onDone: (message: string) => void;
  onCancel?: () => void;
}) {
  const a = props.agent;
  const idp = a ? `agent-edit-${a.id}` : "agent";
  const [name, setName] = useState(a?.name ?? "");
  const [description, setDescription] = useState(a?.description ?? "");
  // WP-AC3b (γ): the agent holds a SET of levels, ticked one by one from the
  // editor's own held, visible levels (server re-enforces: each must be held).
  // The lowest level is everyone's: shown ticked and fixed. No warning when a
  // level is skipped (Tery, 2026-11-04).
  const options = ceilingOptions(props.ladder, props.heldCodes);
  const lowestCode = props.ladder.reduce<ClassificationRung | null>(
    (low, r) => (!low || r.rank < low.rank ? r : low),
    null
  )?.code;
  const initialLevels = useMemo(() => {
    if (a) return new Set((a.levels?.length ? a.levels : [a.clearance.code]).filter((c) => c !== lowestCode));
    // Create: the editor's most sensitive held level, as the server's default.
    const top = options[options.length - 1];
    return new Set(top && top.code !== lowestCode ? [top.code] : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a, lowestCode, options.length]);
  const [levels, setLevels] = useState<Set<string>>(initialLevels);
  // The ladder can arrive after the form mounts (create): seed it once then.
  const seeded = useRef(initialLevels.size > 0 || Boolean(a));
  useEffect(() => {
    if (!seeded.current && initialLevels.size) {
      seeded.current = true;
      setLevels(initialLevels);
    }
  }, [initialLevels]);
  // On edit, levels the agent holds that this editor does not (or that are
  // hidden) are shown as current but cannot be ticked; a level change drops them.
  const foreign = a
    ? agentLevelList(a, props.ladder).filter((l) => l.code !== lowestCode && !options.some((o) => o.code === l.code))
    : [];
  const [modelTag, setModelTag] = useState(a?.model_tag ?? "");
  const [subQ, setSubQ] = useState(String(a?.bounds.max_sub_questions ?? BOUND_DEFAULTS.max_sub_questions));
  const [retr, setRetr] = useState(String(a?.bounds.max_retrievals ?? BOUND_DEFAULTS.max_retrievals));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // What is sent: the ticked levels in rank order — or, when none beyond the
  // lowest is ticked, the lowest alone (an empty list would make the server
  // fall back to the editor's most sensitive level).
  const levelsToSend = () => {
    const picked = options.filter((r) => levels.has(r.code)).map((r) => r.code);
    return picked.length ? picked : lowestCode ? [lowestCode] : [];
  };
  // Edit only: send `levels` only when the ticked set moved (every write is
  // audited, and an untouched save must not drop a level the editor lacks).
  const levelsChanged = () =>
    levels.size !== initialLevels.size || [...levels].some((c) => !initialLevels.has(c));
  const modelKnown = !modelTag || props.models.some((m) => m.tag === modelTag);
  const limitsError = boundsError(subQ, retr);

  async function submit() {
    if (limitsError) {
      setError(limitsError);
      return;
    }
    setBusy(true);
    setError(null);
    const bounds = { max_sub_questions: Number(subQ), max_retrievals: Number(retr) };
    try {
      if (!a) {
        await createAgent({
          name: name.trim(),
          description: description.trim() || undefined,
          levels: levelsToSend(),
          model_tag: modelTag || undefined,
          bounds
        });
        props.onDone(`Agent "${name.trim()}" created.`);
        setName("");
        setDescription("");
        setLevels(initialLevels);
        setModelTag("");
      } else {
        // Send only what changed: the server re-checks each field it receives
        // against the same rules as create (each level one you hold, model
        // visible to you) and audits the change.
        const patch: Parameters<typeof updateAgent>[1] = {};
        if (name.trim() !== a.name) patch.name = name.trim();
        if (description.trim() !== (a.description ?? "")) patch.description = description.trim();
        if (levelsChanged()) patch.levels = levelsToSend();
        if (modelTag !== (a.model_tag ?? "")) patch.model_tag = modelTag;
        if (
          bounds.max_sub_questions !== (a.bounds.max_sub_questions ?? BOUND_DEFAULTS.max_sub_questions) ||
          bounds.max_retrievals !== (a.bounds.max_retrievals ?? BOUND_DEFAULTS.max_retrievals)
        ) {
          patch.bounds = { ...a.bounds, ...bounds };
        }
        if (Object.keys(patch).length) await updateAgent(a.id, patch);
        props.onDone(`Agent "${name.trim()}" saved.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : a ? "Save failed." : "Create failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={a ? "gap-prm-agent-edit" : undefined} data-testid={a ? "agent-edit-form" : undefined}>
      <div className="k-input-group">
        <label className="k-input-label" htmlFor={`${idp}-name`}>Name</label>
        <input id={`${idp}-name`} className="k-input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="k-input-group">
        <label className="k-input-label" htmlFor={`${idp}-desc`}>Description</label>
        <input id={`${idp}-desc`} className="k-input" value={description} onChange={(e) => setDescription(e.target.value)} />
        <p className="k-muted gap-prm-hint">Shown to people choosing an agent to run.</p>
      </div>
      <div className="k-input-group">
        {/* PRM-12: say what the levels do. WP-AC3b (γ): a set of chips,
            not one "highest level" select. */}
        <fieldset
          className="gap-prm-levels"
          aria-label="Levels this agent may read"
          data-testid={`${idp}-levels`}
          style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        >
          <legend className="k-input-label">Levels this agent may read</legend>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {options.map((rung) => {
              const isFloor = rung.code === lowestCode;
              const checked = isFloor || levels.has(rung.code);
              return (
                <label
                  key={rung.code}
                  className={checked ? clearanceChipClass(rung.rank) : "k-chip"}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4, opacity: checked ? 1 : 0.7 }}
                  title={isFloor ? `Everyone has ${rung.display_label}.` : rung.description ?? undefined}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isFloor || busy}
                    aria-label={rung.display_label}
                    onChange={() =>
                      setLevels((prev) => {
                        const next = new Set(prev);
                        if (next.has(rung.code)) next.delete(rung.code);
                        else next.add(rung.code);
                        return next;
                      })
                    }
                  />
                  {rung.display_label}
                </label>
              );
            })}
            {foreign.map((l) => (
              <label
                key={l.code}
                className={clearanceChipClass(l.rank)}
                style={{ display: "inline-flex", alignItems: "center", gap: 4, opacity: 0.7 }}
                title="Current — a level you don't hold. Changing this agent's levels removes it."
              >
                <input type="checkbox" checked disabled aria-label={`${l.display_label} (current — not yours)`} />
                {l.display_label} (current — not yours)
              </label>
            ))}
          </div>
        </fieldset>
        <p className="k-muted gap-prm-hint">
          Only levels you hold. Each run reads only the levels both this agent
          and the person running it hold.
        </p>
      </div>
      <div className="k-input-group">
        {/* PRM-14: only models the author may use themselves are offered. */}
        <label className="k-input-label" htmlFor={`${idp}-model`}>Model</label>
        <select id={`${idp}-model`} className="k-select" value={modelTag} onChange={(e) => setModelTag(e.target.value)}>
          <option value="">Each user&apos;s default model</option>
          {!modelKnown ? (
            <option value={modelTag} disabled>{modelTag} (not available to you)</option>
          ) : null}
          {props.models.map((m) => (
            <option key={m.tag} value={m.tag}>{m.name} ({m.tag})</option>
          ))}
        </select>
        <p className="k-muted gap-prm-hint">
          A pinned model must also be available to each person who runs the agent.
        </p>
      </div>
      <div style={{ display: "flex", gap: 12 }}>
        <div className="k-input-group" style={{ flex: 1 }}>
          <label className="k-input-label" htmlFor={`${idp}-subq`}>
            Max sub-questions (1–{BOUND_CAPS.max_sub_questions})
          </label>
          <input id={`${idp}-subq`} className="k-input" type="number" min={1} max={BOUND_CAPS.max_sub_questions} value={subQ} onChange={(e) => setSubQ(e.target.value)} />
        </div>
        <div className="k-input-group" style={{ flex: 1 }}>
          <label className="k-input-label" htmlFor={`${idp}-retr`}>
            Max searches (1–{BOUND_CAPS.max_retrievals})
          </label>
          <input id={`${idp}-retr`} className="k-input" type="number" min={1} max={BOUND_CAPS.max_retrievals} value={retr} onChange={(e) => setRetr(e.target.value)} />
        </div>
      </div>
      {/* PRM-16: the trade-off, in words. */}
      <p className="k-muted gap-prm-hint">
        More = more thorough, slower, and holds the GPU longer. A run stops at {BOUND_DEFAULTS.max_minutes} minutes whatever these are set to.
      </p>
      {limitsError ? <p className="k-chip k-chip-gold" role="alert">{limitsError}</p> : null}
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          className="k-btn k-btn-primary"
          onClick={submit}
          disabled={busy || name.trim().length < 1 || Boolean(limitsError)}
        >
          {a ? "Save changes" : "+ Create agent"}
        </button>
        {props.onCancel ? (
          <button type="button" className="k-btn k-btn-secondary" onClick={props.onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
      {error ? <p className="k-chip k-chip-red" style={{ marginTop: 10 }}>{error}</p> : null}
    </div>
  );
}

// ── Manage surface (agent.create) ───────────────────────────────────────────
function ManagePanel(props: {
  agents: AgentRecord[];
  ladder: ClassificationRung[];
  heldCodes: string[]; // WP-AC3a: the caller's held level codes
  onChanged: () => void;
}) {
  const { models } = useCatalogModels();
  // The reranker row is not a chat model; an agent cannot run on it.
  const chatModels = models.filter((m) => (m.purpose ?? "chat") === "chat");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Narrow windows: rows stack with their column labels (kuloko-responsive.css).
  const tableRef = useStackedTable();

  async function toggle(agent: AgentRecord) {
    setError(null);
    // PRM-15: disabling hits every runner at once — say so first.
    if (
      agent.enabled &&
      !window.confirm(
        `Disable ${agent.name}? It disappears from everyone's Run picker. Past runs and briefs are kept. You can re-enable it any time.`
      )
    ) {
      return;
    }
    try {
      await updateAgent(agent.id, { enabled: !agent.enabled });
      props.onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed.");
    }
  }

  return (
    <div className="k-card" style={{ marginTop: 16 }}>
      <h2 className="k-heading">Manage agents</h2>
      {notice ? <p className="k-chip k-chip-green">{notice}</p> : null}
      {error ? <p className="k-chip k-chip-red">{error}</p> : null}
      {props.agents.length ? (
        <table ref={tableRef} className="k-table k-table-stack k-stack-980 k-stack-actions-last">
          <thead>
            <tr>
              <th>Name</th>
              <th>Reads</th>
              <th>Model</th>
              <th>Limits</th>
              <th>Created by</th>
              <th>State</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {props.agents.map((agent) => (
              <Fragment key={agent.id}>
                <tr>
                  <td>
                    <strong>{agent.name}</strong>
                    {agent.description ? (
                      <div className="k-muted" style={{ fontSize: "0.85em" }}>{agent.description}</div>
                    ) : null}
                  </td>
                  <td>
                    {/* WP-AC3b (γ): every level the agent holds. */}
                    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }} data-testid="agent-levels">
                      {agentLevelList(agent, props.ladder).map((l) => (
                        <span key={l.code} className={clearanceChipClass(l.rank)}>
                          {l.display_label}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td>{agent.model_tag ?? <span className="k-muted">Each user&apos;s default</span>}</td>
                  <td className="gap-prm-nowrap">{boundsSummary(agent.bounds)}</td>
                  <td>{formatIdentity(agent.created_by.display_name, agent.created_by.username)}</td>
                  <td>
                    <span className={agent.enabled ? "k-chip k-chip-green" : "k-chip k-chip-slate"}>
                      {agent.enabled ? "enabled" : "disabled"}
                    </span>
                  </td>
                  <td className="gap-prm-nowrap">
                    <button
                      type="button"
                      className="k-btn k-btn-secondary k-btn-sm"
                      aria-expanded={editingId === agent.id}
                      onClick={() => setEditingId((cur) => (cur === agent.id ? null : agent.id))}
                    >
                      Edit
                    </button>{" "}
                    <button type="button" className="k-btn k-btn-secondary k-btn-sm" onClick={() => toggle(agent)}>
                      {agent.enabled ? "Disable" : "Enable"}
                    </button>
                  </td>
                </tr>
                {editingId === agent.id ? (
                  <tr>
                    <td colSpan={7}>
                      <AgentForm
                        agent={agent}
                        ladder={props.ladder}
                        heldCodes={props.heldCodes}
                        models={chatModels}
                        onCancel={() => setEditingId(null)}
                        onDone={(message) => {
                          setNotice(message);
                          setEditingId(null);
                          props.onChanged();
                        }}
                      />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="k-muted">No agents yet.</p>
      )}

      <h3 className="k-heading" style={{ marginTop: 16 }}>New agent</h3>
      <p className="k-muted">Runs are records — agents are disabled, never deleted.</p>
      <AgentForm
        agent={null}
        ladder={props.ladder}
        heldCodes={props.heldCodes}
        models={chatModels}
        onDone={(message) => {
          setNotice(message);
          props.onChanged();
        }}
      />
    </div>
  );
}

// ── The screen ──────────────────────────────────────────────────────────────
export function AgentStudioScreen() {
  const { hasPerm, me } = useAuth();
  const canRun = hasPerm("agent.run");
  const canCreate = hasPerm("agent.create");

  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [runs, setRuns] = useState<AgentRunSummary[]>([]);
  const [ladder, setLadder] = useState<ClassificationRung[]>([]);
  const [viewRunId, setViewRunId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [agentData, runData, ladderData] = await Promise.all([
        canRun || canCreate ? listAgents() : Promise.resolve({ agents: [] }),
        canRun ? listRuns() : Promise.resolve({ runs: [] }),
        // WP-AC3b: the run picker names each agent's levels too.
        canRun || canCreate
          ? cp<ClassificationsResponse>("/api/classifications").catch(() => null)
          : Promise.resolve(null)
      ]);
      setAgents(agentData.agents);
      setRuns(runData.runs);
      if (ladderData && Array.isArray(ladderData.classifications)) setLadder(ladderData.classifications);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Failed to load agents.");
    }
  }, [canRun, canCreate]);

  useEffect(() => {
    load();
  }, [load]);

  if (!canRun && !canCreate) {
    // Per-surface hiding: with neither slug there is no agent UI at all.
    // (The nav link is already hidden; this covers a direct URL visit. The
    // SERVER refuses every call regardless.)
    return (
      <div className="container k-os-app" style={{ maxWidth: 900 }}>
        <div className="k-card">
          <h1 className="k-page-title">Agent Studio</h1>
          <p className="k-muted">You do not have access to research agents.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="container k-os-app" style={{ maxWidth: 900 }}>
      <div className="k-card">
        <h1 className="k-page-title">🤖 Agent Studio</h1>
        <p className="k-muted">
          Read-only research agents: every retrieval runs through the same
          clearance gate as chat; every brief is a classified, cited document.
        </p>
        {loadError ? <p className="k-chip k-chip-red">{loadError}</p> : null}
      </div>

      {canRun ? <RunPanel agents={agents} ladder={ladder} runs={runs} onRunsChanged={load} /> : null}
      {viewRunId ? <BriefViewer runId={viewRunId} onClose={() => setViewRunId(null)} /> : null}
      {canRun ? <RunHistory runs={runs} onView={setViewRunId} /> : null}
      {canCreate ? (
        <ManagePanel
          agents={agents}
          ladder={ladder}
          heldCodes={(me?.levels ?? []).map((l) => l.code)}
          onChanged={load}
        />
      ) : null}
    </div>
  );
}

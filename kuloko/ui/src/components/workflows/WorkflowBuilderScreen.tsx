"use client";

/**
 * WP-W1 — Workflow Builder (wireframe screen 6, `#s-agent-builder`).
 *
 * AUTHORING ONLY (W1-α): this screen composes and persists workflow
 * DEFINITIONS — a node graph with per-node config. Nothing here executes,
 * schedules, or triggers anything; Deploy is a visible, disabled control
 * stating that execution is not yet available (and the server's deploy
 * endpoint answers 501 — the stub is honest at both layers).
 *
 * The UI is a WINDOW onto the gated backend (the WP-B3 discipline):
 * agent.create is re-checked server-side on every call; definitions are
 * owner-scoped by the server; compartment references are validated on
 * save against the author's C2-β assignable set. The compartment picker
 * here renders EXACTLY what GET /api/compartments returns (no client
 * filtering, no other source), so no compartment name the author isn't
 * entitled to assign can ever appear (W1-γ).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useStackedTable } from "@/lib/useStackedTable";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import {
  ApiError,
  createWorkflow, deleteWorkflow, getClassifications, getCompartments,
  getWorkflow, getWorkflowVersion, listDeletedWorkflows, listWorkflowVersions,
  listWorkflows, restoreWorkflow, updateWorkflow,
  type ClassificationsResponse, type Compartment, type WorkflowSummary,
  type WorkflowVersionSummary,
} from "@/lib/api/controlPlane";
import { holdsLevel, visibleLevels } from "@/lib/levels";
import { listPrompts, type PromptTemplateRecord } from "@/lib/api/promptClient";
import { CompartmentChip } from "@/components/ui/CompartmentChip";
import { UnsavedBadge } from "@/components/ui/UnsavedBadge";
import { useDirtyState } from "@/lib/useDirtyState";
import { clearanceChipClass } from "@/lib/chips";
import {
  NODE_CATALOG, SCOPED_TYPES, TRIGGER_TYPES, WF_GROUPS, WF_GROUP_CAPTIONS,
  addNode, ancestorsOf, connect, emptyDefinition, removeEdge, removeNode,
  setEdgeLabel, shapeWarnings, specFor, updateNode,
  type WfDefinition, type WfEdge, type WfNode, type WfNodeType,
} from "@/lib/workflows/graph";
import { lc, useTerms } from "@/lib/terms";

const NODE_W = 158;
const NODE_H = 46; // header + sub line; chips extend below without moving anchors

type Mode = { view: "library" } | { view: "builder"; id: string | null };

export function WorkflowBuilderScreen() {
  const { hasPerm } = useAuth();
  const canAuthor = hasPerm("agent.create");

  const [mode, setMode] = useState<Mode>({ view: "library" });

  if (!canAuthor) {
    return (
      <div className="container k-os-app">
        <div className="k-card">
          <h1 className="k-page-title">Workflow Builder</h1>
          {/* WFL-21: no permission slug or "server-side" — say who to ask. */}
          <p className="k-muted">
            You do not have workflow authoring permission. Ask your Kuloko
            administrator for permission to build workflows.
          </p>
        </div>
      </div>
    );
  }
  return mode.view === "library" ? (
    <WorkflowLibrary
      onOpen={(id) => setMode({ view: "builder", id })}
      onCreate={() => setMode({ view: "builder", id: null })}
    />
  ) : (
    <WorkflowCanvas
      workflowId={mode.id}
      onBack={() => setMode({ view: "library" })}
    />
  );
}

// ── Library (list) — the "← Library" destination ────────────────────────────

function WorkflowLibrary({ onOpen, onCreate }: {
  onOpen: (id: string) => void; onCreate: () => void;
}) {
  const tm = useTerms();
  const [rows, setRows] = useState<WorkflowSummary[]>([]);
  // Narrow windows: rows stack with their column labels (kuloko-responsive.css).
  const tableRef = useStackedTable();
  const [deleted, setDeleted] = useState<Array<WorkflowSummary & { deleted_at: string }>>([]);
  const [showDeleted, setShowDeleted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    listWorkflows()
      .then((d) => setRows(d.workflows))
      .catch((err) => setError(
        err instanceof ApiError && err.status === 403
          ? "You do not have workflow authoring permission."
          : "Failed to load workflows."));
    // WFL-11: the owner's own soft-deleted rows. A failure here only hides
    // the Recently deleted section; it never blocks the library.
    listDeletedWorkflows()
      .then((d) => setDeleted(d.workflows))
      .catch(() => setDeleted([]));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function remove(row: WorkflowSummary) {
    // WFL-11: say what actually happens — the delete is recoverable.
    if (!window.confirm(`Move workflow "${row.name}" to Recently deleted? You can restore it from there.`)) return;
    try {
      await deleteWorkflow(row.id);
      setNotice(`Moved "${row.name}" to Recently deleted.`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Delete failed.");
    }
  }

  async function restore(row: WorkflowSummary) {
    try {
      await restoreWorkflow(row.id);
      setNotice(`Restored "${row.name}".`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Restore failed.");
    }
  }

  // WFL-16: Duplicate = GET the definition, POST it back as a copy. The
  // server re-validates it against the author's access exactly like a save.
  async function duplicate(row: WorkflowSummary) {
    setError(null);
    try {
      const { workflow } = await getWorkflow(row.id);
      const name = `Copy of ${workflow.name}`.slice(0, 128);
      await createWorkflow({
        name,
        classification_code: workflow.classification.code,
        definition: workflow.definition,
        description: workflow.description ?? null,
      });
      setNotice(`Created "${name}".`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? `Duplicate refused: ${String(err.detail ?? err.message)}` : "Duplicate failed.");
    }
  }

  return (
    <div className="container k-os-app" style={{ maxWidth: 1000 }}>
      <div className="k-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h1 className="k-page-title" style={{ margin: 0 }}>Workflow Builder</h1>
          <button className="k-btn k-btn-primary" type="button" onClick={onCreate}>
            + New workflow
          </button>
        </div>
        {/* WFL-06: what a workflow is, in plain language. */}
        <p className="k-muted" style={{ margin: "6px 0 12px" }}>
          A workflow is a recipe: a trigger (when it starts), AI steps (what
          to do with the documents), and control steps (who reviews it or is
          told). You can design and save workflows now; running them is not
          yet available, so Deploy stays switched off. Your workflows are
          visible only to you.
        </p>
        {error ? <p className="k-chip k-chip-red">{error}</p> : null}
        {notice ? <p className="k-muted">{notice}</p> : null}
        {rows.length === 0 && !error ? (
          <p className="k-muted">No workflows yet — create one to open the canvas.</p>
        ) : (
          <table ref={tableRef} className="k-table k-table-stack k-stack-860 k-stack-actions-last">
            <thead>
              <tr><th>Name</th><th>Status</th><th>{tm.sens}</th><th>Nodes</th><th>Created</th><th>Updated</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={{ cursor: "pointer" }}>
                  <td onClick={() => onOpen(r.id)}>
                    <span style={{ fontWeight: 500, color: "var(--navy)" }}>{r.name}</span>
                    {/* WFL-18: the purpose line tells same-named rows apart. */}
                    {r.description ? <div className="k-gap-wfl-desc">{r.description}</div> : null}
                  </td>
                  <td onClick={() => onOpen(r.id)}>
                    <span className="k-chip k-chip-amber">{r.status === "draft" ? "Draft" : r.status}</span>
                  </td>
                  <td onClick={() => onOpen(r.id)}>
                    <span className={clearanceChipClass(r.classification.rank)}>
                      {r.classification.display_label}
                    </span>
                  </td>
                  <td onClick={() => onOpen(r.id)}>{r.node_count}</td>
                  <td onClick={() => onOpen(r.id)}>{new Date(r.created_at).toLocaleDateString()}</td>
                  <td onClick={() => onOpen(r.id)}>{new Date(r.updated_at).toLocaleString()}</td>
                  <td className="k-gap-wfl-row-actions">
                    <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => duplicate(r)}>
                      Duplicate
                    </button>
                    <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={() => remove(r)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {deleted.length > 0 ? (
          <div className="k-gap-wfl-deleted">
            <button
              className="k-btn k-btn-ghost k-btn-sm"
              type="button"
              aria-expanded={showDeleted}
              onClick={() => setShowDeleted((v) => !v)}
            >
              {showDeleted ? "▾" : "▸"} Recently deleted ({deleted.length})
            </button>
            {showDeleted ? (
              <table className="k-table">
                <thead>
                  <tr><th>Name</th><th>{tm.sens}</th><th>Deleted</th><th /></tr>
                </thead>
                <tbody>
                  {deleted.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td>
                        <span className={clearanceChipClass(r.classification.rank)}>
                          {r.classification.display_label}
                        </span>
                      </td>
                      <td>{new Date(r.deleted_at).toLocaleString()}</td>
                      <td>
                        <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => restore(r)}>
                          Restore
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── Canvas (builder) ─────────────────────────────────────────────────────────

type EdgeKey = { from: string; to: string };

function WorkflowCanvas({ workflowId, onBack }: {
  workflowId: string | null; onBack: () => void;
}) {
  const tm = useTerms();
  const [wfId, setWfId] = useState<string | null>(workflowId);
  const [name, setName] = useState("Untitled workflow");
  const [status, setStatus] = useState("draft");
  const [def, setDef] = useState<WfDefinition>(emptyDefinition());
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<EdgeKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(workflowId === null);

  // Ladder for the workflow-level classification + node scoping context.
  // The upload-selector idiom: rungs outside the held set (WP-AC3a) are disabled here AND
  // refused server-side regardless of what this UI showed.
  const [ladder, setLadder] = useState<ClassificationsResponse | null>(null);
  const [wfClassification, setWfClassification] = useState<string>("");
  // C2-β picker feed: exactly what the server returns; a 403 (no
  // documents.compartment) degrades to an empty list — the author can
  // assign no compartment, so none is offered.
  const [compartments, setCompartments] = useState<Compartment[]>([]);
  // WFL-09: saved prompts the author can see, for the RAG Query picker. A
  // refusal or failure leaves only "write your own".
  const [prompts, setPrompts] = useState<PromptTemplateRecord[]>([]);
  // WFL-18: optional purpose text.
  const [description, setDescription] = useState("");
  // WFL-11: the saved versions panel.
  const [versions, setVersions] = useState<WorkflowVersionSummary[] | null>(null);
  // Separate from `notice`, which WFL-20 clears on the first edit — loading a
  // version IS an edit, and this line must outlive it until Save.
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);

  // WP-UX2.1a (β) — site 1 of six. `← Library` discarded the whole graph with
  // no warning; the canvas kept no baseline to notice that anything had
  // changed (Assumptions §8.3: `loaded` is a load-completion flag, not a dirty
  // flag). The definition, the name and the classification are the saved
  // state, so they are what gets diffed.
  const { dirty, markSaved, resetBaseline, confirmDiscard } = useDirtyState({
    name,
    wfClassification,
    def,
    description
  });

  // WFL-20: "Saved" describes the last save, so it goes the moment the
  // canvas differs from it again — never beside "Unsaved changes".
  useEffect(() => {
    if (dirty) setNotice(null);
  }, [dirty]);

  useEffect(() => {
    getClassifications().then((d) => {
      setLadder(d);
      setWfClassification((prev) => prev || d.default_code); // WP-AC3a: most sensitive held
      // WP-UX2.1a (β): defaulting the classification on a BRAND-NEW canvas is
      // the screen filling itself in, not the user drawing anything. Without
      // this, an untouched new workflow would show "Unsaved changes" the moment
      // the ladder resolved, and warn on ← Library with nothing to lose. The
      // stored-workflow path re-baselines in the loader below instead.
      if (workflowId === null) {
        resetBaseline({
          name: "Untitled workflow",
          wfClassification: d.default_code,
          def: emptyDefinition(),
          description: ""
        });
      }
    }).catch(() => setLadder(null));
    getCompartments()
      .then((d) => setCompartments(d.compartments))
      .catch(() => setCompartments([]));
    listPrompts()
      .then((d) => setPrompts(d.prompts ?? []))
      .catch(() => setPrompts([]));
  }, [workflowId, resetBaseline]);

  useEffect(() => {
    if (!workflowId) return;
    getWorkflow(workflowId).then((d) => {
      const w = d.workflow;
      setName(w.name);
      setStatus(w.status);
      setWfClassification(w.classification.code);
      const loadedDef = {
        nodes: (w.definition.nodes as WfNode[]) ?? [],
        edges: (w.definition.edges as WfEdge[]) ?? [],
      };
      setDef(loadedDef);
      setDescription(w.description ?? "");
      // WP-UX2.1a (β): what came off the server IS the saved state — open a
      // stored workflow and the canvas starts clean, not dirty.
      resetBaseline({
        name: w.name,
        wfClassification: w.classification.code,
        def: loadedDef,
        description: w.description ?? ""
      });
      setLoaded(true);
    }).catch((err) => {
      setError(err instanceof ApiError
        ? `Could not load workflow: ${String(err.detail ?? err.message)}`
        : "Could not load workflow.");
      setLoaded(true);
    });
  }, [workflowId, resetBaseline]);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  // Interaction state lives in refs — pointermove updates React state for
  // pixels, but the gesture bookkeeping must not re-subscribe handlers.
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const connectRef = useRef<string | null>(null);
  const [tempEdge, setTempEdge] = useState<{ from: string; x: number; y: number } | null>(null);

  const canvasPos = useCallback((e: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect
      ? { x: e.clientX - rect.left, y: e.clientY - rect.top }
      : { x: 0, y: 0 };
  }, []);

  const place = useCallback((type: WfNodeType, x: number, y: number) => {
    setDef((d) => {
      const { def: nd, id } = addNode(d, type, Math.max(0, x), Math.max(0, y));
      setSelected(id);
      setSelectedEdge(null);
      return nd;
    });
  }, []);

  // Click-to-place fallback (also the accessible path): cascade position.
  const clickPlace = useCallback((type: WfNodeType) => {
    setDef((d) => {
      const n = d.nodes.length;
      const { def: nd, id } = addNode(d, type, 60 + (n % 5) * 190, 60 + Math.floor(n / 5) * 110);
      setSelected(id);
      setSelectedEdge(null);
      return nd;
    });
  }, []);

  function onNodePointerDown(e: React.PointerEvent, node: WfNode) {
    if ((e.target as HTMLElement).closest(".k-wf-handle")) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const pos = canvasPos(e);
    dragRef.current = { id: node.id, dx: pos.x - node.x, dy: pos.y - node.y };
    setSelected(node.id);
    setSelectedEdge(null);
  }

  function onNodePointerMove(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const pos = canvasPos(e);
    setDef((d) => updateNode(d, drag.id, {
      x: Math.max(0, pos.x - drag.dx), y: Math.max(0, pos.y - drag.dy),
    }));
  }

  function onNodePointerUp() { dragRef.current = null; }

  function onHandlePointerDown(e: React.PointerEvent, nodeId: string) {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    connectRef.current = nodeId;
    const pos = canvasPos(e);
    setTempEdge({ from: nodeId, x: pos.x, y: pos.y });
  }

  function onHandlePointerMove(e: React.PointerEvent) {
    if (!connectRef.current) return;
    const pos = canvasPos(e);
    setTempEdge({ from: connectRef.current, x: pos.x, y: pos.y });
  }

  function onHandlePointerUp(e: React.PointerEvent) {
    const from = connectRef.current;
    connectRef.current = null;
    setTempEdge(null);
    if (!from) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const target = el?.closest?.("[data-node-id]") as HTMLElement | null;
    const to = target?.dataset.nodeId;
    if (to) setDef((d) => connect(d, from, to));
  }

  // Delete key removes the selection — unless focus is in a form field.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
      if (selected) {
        setDef((d) => removeNode(d, selected));
        setSelected(null);
      } else if (selectedEdge) {
        setDef((d) => removeEdge(d, selectedEdge.from, selectedEdge.to));
        setSelectedEdge(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, selectedEdge]);

  async function save() {
    // WFL-04: the server checks each step against the WORKFLOW's
    // classification, not the author's clearance. Name the steps here rather
    // than letting it come back as a bare "classification not available".
    if (stepsAboveWorkflow.length) {
      setNotice(null);
      setError(
        `These steps are set above the workflow's ${lc(tm.sens)} (${workflowRung?.display_label ?? "not set"}): ` +
          `${stepsAboveWorkflow.map((n) => n.label || specFor(n.type).title).join(", ")}. ` +
          `Lower the steps or raise the workflow's ${lc(tm.sens)}.`
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body = {
        name: name.trim(),
        classification_code: wfClassification || null,
        definition: def,
        description: description.trim() || null,
      };
      if (wfId) {
        await updateWorkflow(wfId, body);
      } else {
        const created = await createWorkflow(body);
        setWfId(created.id);
      }
      markSaved(); // WP-UX2.1a (β): the save is the new baseline.
      setVersions(null); // WFL-11: a save adds a version; refetch on open.
      setLoadedVersion(null);
      setNotice("Saved."); // WFL-20: "Audited" told the author nothing.
    } catch (err) {
      // Server refusals verbatim — e.g. the C2-β "compartment not found"
      // or "classification not available" (no-oracle wording preserved).
      setError(err instanceof ApiError ? `Save refused: ${String(err.detail ?? err.message)}` : "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  // WFL-04: the classification this workflow will be saved at — the chosen
  // rung, or (none chosen) the author's most sensitive held level (WP-AC3a
  // `default_code`), which is the server's default.
  const workflowRung =
    ladder?.classifications.find((r) => r.code === wfClassification) ??
    ladder?.classifications.find((r) => r.code === ladder.default_code) ??
    null;
  const workflowRank = workflowRung?.rank ?? 0;
  const rankOfCode = (code: unknown) =>
    typeof code === "string" ? ladder?.classifications.find((r) => r.code === code)?.rank ?? null : null;
  const stepsAboveWorkflow = def.nodes.filter((n) => {
    const r = rankOfCode(n.config.classification_code);
    return r != null && r > workflowRank;
  });

  // WFL-17: advice only — Save is never blocked by shape.
  const warnings = shapeWarnings(def);

  // WFL-11: the saved versions of this workflow, newest first.
  async function toggleVersions() {
    if (versions) { setVersions(null); return; }
    if (!wfId) return;
    try {
      setVersions((await listWorkflowVersions(wfId)).versions);
    } catch (err) {
      setError(err instanceof ApiError ? `Could not load versions: ${String(err.detail ?? err.message)}` : "Could not load versions.");
    }
  }

  // Loading a version puts it on the canvas as unsaved changes; it becomes
  // current only on Save, which re-runs every server check.
  async function loadVersion(v: number) {
    if (!wfId || !confirmDiscard()) return;
    try {
      const { version } = await getWorkflowVersion(wfId, v);
      setName(version.name);
      setDescription(version.description ?? "");
      setWfClassification(version.classification.code);
      setDef({
        nodes: (version.definition.nodes as WfNode[]) ?? [],
        edges: (version.definition.edges as WfEdge[]) ?? [],
      });
      setSelected(null);
      setSelectedEdge(null);
      setVersions(null);
      setLoadedVersion(v);
    } catch (err) {
      setError(err instanceof ApiError ? `Could not load version: ${String(err.detail ?? err.message)}` : "Could not load version.");
    }
  }

  const selectedNode = def.nodes.find((n) => n.id === selected) ?? null;
  const selEdge = selectedEdge
    ? def.edges.find((e) => e.from === selectedEdge.from && e.to === selectedEdge.to) ?? null
    : null;

  const anchors = (n: WfNode) => ({
    out: { x: n.x + NODE_W, y: n.y + NODE_H / 2 },
    in: { x: n.x, y: n.y + NODE_H / 2 },
  });

  return (
    <div className="container k-os-app" style={{ maxWidth: 1400 }}>
      <div className="k-card" style={{ padding: 12 }}>
        {/* Header — ← Library · name · Draft pill · classification · Save · Deploy (stub) */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          {/* WP-UX2.1a (β) — site 1's destructive route. */}
          <button
            className="k-btn k-btn-secondary k-btn-sm"
            type="button"
            onClick={() => { if (confirmDiscard()) onBack(); }}
          >
            ← Library
          </button>
          {/* WFL-07: visible labels; the aria-labels stay the accessible names. */}
          <label className="k-gap-wfl-field">
            <span className="k-gap-wfl-field-label">Name</span>
            <input
              className="k-input"
              aria-label="Workflow name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              style={{ width: 260, fontWeight: 600 }}
            />
          </label>
          <span className="k-chip k-chip-amber">{status === "draft" ? "Draft" : status}</span>
          <UnsavedBadge dirty={dirty} />{/* WP-UX2.1a (β): indicator half */}
          <label className="k-gap-wfl-field">
            <span className="k-gap-wfl-field-label">{tm.sens} of this workflow</span>
            <select
              className="k-select"
              aria-label="Workflow classification"
              value={wfClassification}
              onChange={(e) => setWfClassification(e.target.value)}
              style={{ width: "auto", fontSize: 12 }}
              disabled={!ladder}
            >
              {visibleLevels(ladder?.classifications).map((rung) => (
                <option
                  key={rung.code}
                  value={rung.code}
                  disabled={!holdsLevel(ladder, rung.code)}
                >
                  {rung.display_label}
                  {!holdsLevel(ladder, rung.code) ? tm.notHeldOption : ""}
                </option>
              ))}
            </select>
            <span className="k-gap-wfl-hint">{tm.defaultsToYours}; choose the lowest level that fits.</span>
          </label>
          <div style={{ flex: 1 }} />
          {wfId ? (
            <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={toggleVersions} aria-expanded={versions !== null}>
              Versions
            </button>
          ) : null}
          {loadedVersion !== null ? (
            <span className="k-muted">Version {loadedVersion} loaded — Save to make it the current version.</span>
          ) : null}
          {notice ? <span className="k-muted">{notice}</span> : null}
          {error ? <span className="k-chip k-chip-red">{error}</span> : null}
          <button
            className="k-btn k-btn-primary k-btn-sm"
            type="button"
            onClick={save}
            disabled={busy || name.trim().length < 2 || !loaded}
          >
            💾 {busy ? "Saving…" : "Save"}
          </button>
          {/* W1-α: the honest stub — visible, disabled, and says why. The
              server-side POST /deploy answers 501 with the same message. */}
          <button
            className="k-btn k-btn-gold k-btn-sm"
            type="button"
            disabled
            title="Workflow execution is not yet available — definitions can be authored and saved, but nothing runs yet."
          >
            🚀 Deploy
          </button>
          <span className="k-muted" aria-live="polite">execution not yet available</span>
        </div>

        {/* WFL-18: what the workflow is for, so same-named drafts differ. */}
        <div className="k-gap-wfl-desc-row">
          <label className="k-input-label" htmlFor="wf-description">Purpose (optional)</label>
          <input
            id="wf-description"
            className="k-input"
            value={description}
            maxLength={2000}
            placeholder="e.g. Routes new use-of-force reports to the duty sergeant"
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        {/* WFL-17: non-blocking shape checklist. */}
        {warnings.length ? (
          <ul className="k-gap-wfl-warnings" aria-label="Workflow checks">
            {warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        ) : null}

        {/* WFL-11: every save is kept; loading one is an unsaved edit. */}
        {versions ? (
          <div className="k-gap-wfl-versions">
            <strong>Saved versions</strong>
            {versions.length === 0 ? (
              <p className="k-muted">No saved versions yet.</p>
            ) : (
              <table className="k-table">
                <thead>
                  <tr><th>Version</th><th>Name</th><th>{tm.sens}</th><th>Nodes</th><th>Saved</th><th /></tr>
                </thead>
                <tbody>
                  {versions.map((v, i) => (
                    <tr key={v.version}>
                      <td>{v.version}{i === 0 ? " (current)" : ""}</td>
                      <td>{v.name}</td>
                      <td>
                        <span className={clearanceChipClass(v.classification.rank)}>
                          {v.classification.display_label}
                        </span>
                      </td>
                      <td>{v.node_count}</td>
                      <td>{new Date(v.created_at).toLocaleString()}</td>
                      <td>
                        {i === 0 ? null : (
                          <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => loadVersion(v.version)}>
                            Load
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        <div className="k-wf-layout">
          {/* Palette */}
          <div className="k-wf-palette">
            {WF_GROUPS.map((group) => (
              <div key={group}>
                <div className="k-wf-palette-title">{group}</div>
                {/* WFL-06: what the group is for. */}
                <div className="k-gap-wfl-group-caption">{WF_GROUP_CAPTIONS[group]}</div>
                {NODE_CATALOG.filter((s) => s.group === group).map((s) => (
                  <div
                    key={s.type}
                    className="k-wf-palette-node"
                    role="button"
                    tabIndex={0}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/x-kuloko-node", s.type);
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    onClick={() => clickPlace(s.type)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") clickPlace(s.type); }}
                    title={`Add ${s.title} (drag to canvas or click)`}
                  >
                    <span>{s.icon}</span>
                    <span className="k-gap-wfl-palette-text">
                      {s.title}
                      {/* WFL-06: a visible one-line description, not just a tooltip. */}
                      <span className="k-gap-wfl-palette-desc">{s.description}</span>
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>

          {/* Canvas */}
          <div
            ref={canvasRef}
            className="k-wf-canvas"
            data-testid="wf-canvas"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const type = e.dataTransfer.getData("application/x-kuloko-node") as WfNodeType;
              if (!type) return;
              const pos = canvasPos(e);
              place(type, pos.x - NODE_W / 2, pos.y - NODE_H / 2);
            }}
            onPointerDown={(e) => {
              if (e.target === canvasRef.current) { setSelected(null); setSelectedEdge(null); }
            }}
          >
            <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
              <defs>
                <marker id="k-wf-arr" viewBox="0 0 10 10" refX="8" refY="5"
                        markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M2 1L8 5L2 9" fill="none" stroke="var(--mid)" strokeWidth="1.5" />
                </marker>
                <marker id="k-wf-arr-branch" viewBox="0 0 10 10" refX="8" refY="5"
                        markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M2 1L8 5L2 9" fill="none" stroke="var(--gold)" strokeWidth="1.5" />
                </marker>
              </defs>
              {def.edges.map((e) => {
                const from = def.nodes.find((n) => n.id === e.from);
                const to = def.nodes.find((n) => n.id === e.to);
                if (!from || !to) return null;
                const a = anchors(from).out;
                const b = anchors(to).in;
                const branch = Boolean(e.label);
                const isSel = selectedEdge?.from === e.from && selectedEdge?.to === e.to;
                const d = `M ${a.x} ${a.y} C ${a.x + 60} ${a.y}, ${b.x - 60} ${b.y}, ${b.x} ${b.y}`;
                return (
                  <g key={`${e.from}-${e.to}`}>
                    <path
                      d={d}
                      stroke={isSel ? "var(--blue)" : branch ? "var(--gold)" : "var(--mid)"}
                      strokeWidth={isSel ? 3 : 2}
                      strokeDasharray={branch ? "6,3" : undefined}
                      fill="none"
                      markerEnd={`url(#${branch ? "k-wf-arr-branch" : "k-wf-arr"})`}
                    />
                    {/* invisible fat hit path — edges are selectable */}
                    <path
                      d={d}
                      stroke="transparent"
                      strokeWidth={14}
                      fill="none"
                      style={{ pointerEvents: "stroke", cursor: "pointer" }}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        setSelectedEdge({ from: e.from, to: e.to });
                        setSelected(null);
                      }}
                    />
                    {e.label ? (
                      <text
                        x={(a.x + b.x) / 2}
                        y={(a.y + b.y) / 2 - 6}
                        textAnchor="middle"
                        style={{ fontSize: 10, fill: "var(--amber)", fontFamily: "var(--font-body)" }}
                      >
                        {e.label}
                      </text>
                    ) : null}
                  </g>
                );
              })}
              {tempEdge ? (() => {
                const from = def.nodes.find((n) => n.id === tempEdge.from);
                if (!from) return null;
                const a = anchors(from).out;
                return (
                  <path
                    d={`M ${a.x} ${a.y} C ${a.x + 60} ${a.y}, ${tempEdge.x - 60} ${tempEdge.y}, ${tempEdge.x} ${tempEdge.y}`}
                    stroke="var(--blue)" strokeWidth={2} strokeDasharray="4,3" fill="none"
                  />
                );
              })() : null}
            </svg>

            {def.nodes.length === 0 ? (
              <div className="k-wf-empty-hint">
                Drag a node from the palette onto the canvas<br />(or click a palette entry) to begin.
              </div>
            ) : null}

            {def.nodes.map((n) => {
              const spec = specFor(n.type);
              const scoped = SCOPED_TYPES.has(n.type);
              // WP-AC4a: the saved snapshot is a LIST of labels.
              const comp = Array.isArray(n.config.labels)
                ? (n.config.labels as { key: string; label: string }[])
                : [];
              const cls = typeof n.config.classification_code === "string"
                ? ladder?.classifications.find((r) => r.code === n.config.classification_code) ?? null
                : null;
              return (
                <div
                  key={n.id}
                  className={`k-wf-node${selected === n.id ? " selected" : ""}`}
                  data-group={spec.group}
                  data-node-id={n.id}
                  style={{ left: n.x, top: n.y }}
                  onPointerDown={(e) => onNodePointerDown(e, n)}
                  onPointerMove={onNodePointerMove}
                  onPointerUp={onNodePointerUp}
                >
                  {!TRIGGER_TYPES.has(n.type) ? (
                    <div className="k-wf-handle k-wf-handle-in" title="Input" />
                  ) : null}
                  <div
                    className="k-wf-handle k-wf-handle-out"
                    title="Drag to another node to connect"
                    onPointerDown={(e) => onHandlePointerDown(e, n.id)}
                    onPointerMove={onHandlePointerMove}
                    onPointerUp={onHandlePointerUp}
                  />
                  <div className="k-wf-node-header">
                    <span>{spec.icon}</span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {n.label || spec.title}
                    </span>
                  </div>
                  <div className="k-wf-node-sub">{nodeSummary(n)}</div>
                  {scoped && (cls || comp.length > 0) ? (
                    <div style={{ marginTop: 5, display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {cls ? (
                        <span className={clearanceChipClass(cls.rank)} style={{ fontSize: 10 }}>
                          {cls.display_label}
                        </span>
                      ) : null}
                      {cls && cls.rank > workflowRank ? (
                        <span
                          className="k-chip k-chip-amber"
                          style={{ fontSize: 10 }}
                          title="This step is classified above the workflow; Save will refuse until one of them changes."
                        >
                          above workflow
                        </span>
                      ) : null}
                      <CompartmentChip labels={comp} />
                    </div>
                  ) : null}
                </div>
              );
            })}

            <div className="k-wf-legend">
              <strong style={{ color: "var(--navy)" }}>Legend</strong>{" "}
              <span style={{ color: "var(--gold)" }}>● branch/checkpoint path</span> ·{" "}
              <span style={{ color: "var(--mid)" }}>● standard flow</span>
            </div>
          </div>

          {/* Config panel */}
          <div className="k-wf-config">
            {selectedNode ? (
              <NodeConfigPanel
                key={selectedNode.id}
                node={selectedNode}
                ladder={ladder}
                workflowRank={workflowRank}
                compartments={compartments}
                prompts={prompts}
                def={def}
                onChange={(patch) => setDef((d) => updateNode(d, selectedNode.id, patch))}
                onDelete={() => {
                  setDef((d) => removeNode(d, selectedNode.id));
                  setSelected(null);
                }}
              />
            ) : selEdge ? (
              <EdgeConfigPanel
                edge={selEdge}
                sourceNode={def.nodes.find((n) => n.id === selEdge.from) ?? null}
                onLabel={(label) => setDef((d) => setEdgeLabel(d, selEdge.from, selEdge.to, label))}
                onDelete={() => {
                  setDef((d) => removeEdge(d, selEdge.from, selEdge.to));
                  setSelectedEdge(null);
                }}
              />
            ) : (
              <>
                <div className="k-wf-config-header">Configuration</div>
                <div className="k-wf-config-body">
                  <p className="k-muted">
                    Select a node or an edge to configure it. Drag from a
                    node&apos;s right handle to another node to connect them.
                    Delete removes the selection.
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// One-line node summary for the card (the mockup's cn-sub line).
function nodeSummary(n: WfNode): string {
  const c = n.config as Record<string, string | number | undefined>;
  switch (n.type) {
    case "manual": return String(c.description ?? "Run on demand");
    case "schedule": return String(c.interval ?? "No schedule set");
    case "new_document": return c.criterion ? `When: ${c.criterion}` : "When a document is ingested";
    case "webhook": return c.hook_name ? `Hook: ${c.hook_name}` : "No hook name";
    case "rag_query": {
      const parts = [];
      if (c.prompt_name) parts.push(`Prompt: ${String(c.prompt_name).slice(0, 34)}`);
      else if (c.prompt) parts.push(String(c.prompt).slice(0, 40));
      if (c.guardrail_threshold != null) parts.push(`Guardrail: ${c.guardrail_threshold}% min`);
      return parts.join(" · ") || "No prompt configured";
    }
    case "classify": return c.categories ? `Categories: ${c.categories}` : "No categories set";
    case "extract_fields": return c.fields ? `Fields: ${c.fields}` : "No fields set";
    case "generate_draft": return c.instructions ? String(c.instructions).slice(0, 48) : "No instructions";
    case "human_checkpoint": {
      const parts = [];
      if (c.assignee) parts.push(`→ ${c.assignee}`);
      if (c.escalation_hours) parts.push(`${c.escalation_hours}h escalation`);
      return parts.join(" · ") || "No assignee";
    }
    case "condition": return c.branches ? `Branches: ${c.branches}` : "No branches defined";    case "send_notification": return c.target ? `→ ${c.target}` : "No target";
    case "route_to_user": return c.target ? `→ ${c.target}` : "No target";
  }
}

// ── Per-node config panel (minimal-but-real, mockup §4 shapes) ──────────────

function NodeConfigPanel({ node, ladder, workflowRank, compartments, prompts, def, onChange, onDelete }: {
  node: WfNode;
  ladder: ClassificationsResponse | null;
  workflowRank: number;
  compartments: Compartment[];
  prompts: PromptTemplateRecord[];
  def: WfDefinition;
  onChange: (patch: { label?: string; config?: Record<string, unknown> }) => void;
  onDelete: () => void;
}) {
  const tm = useTerms();
  const spec = specFor(node.type);
  const scoped = SCOPED_TYPES.has(node.type);
  const cfg = node.config;
  // Several keys at once (empty values removed) — WFL-09's picker swaps
  // prompt_id/prompt_name/prompt together.
  const setMany = (patch: Record<string, unknown>) => {
    const next = { ...cfg };
    for (const [key, value] of Object.entries(patch)) {
      if (value === "" || value === null || value === undefined
        || (Array.isArray(value) && value.length === 0)) delete next[key];
      else next[key] = value;
      // label_ids drives the picker; the saved [{id,key,label}] snapshot
      // is re-stamped server-side on save, so drop a stale snapshot here.
      if (key === "label_ids") delete next.labels;
    }
    onChange({ config: next });
  };
  const set = (key: string, value: unknown) => setMany({ [key]: value });

  const text = (key: string, label: string, placeholder = "") => (
    <div className="k-input-group">
      <label className="k-input-label" htmlFor={`cfg-${node.id}-${key}`}>{label}</label>
      <input
        id={`cfg-${node.id}-${key}`}
        className="k-input"
        value={String(cfg[key] ?? "")}
        placeholder={placeholder}
        onChange={(e) => set(key, e.target.value)}
      />
    </div>
  );

  return (
    <>
      <div className="k-wf-config-header">{spec.icon} {spec.title} — Configuration</div>
      <div className="k-wf-config-body">
        <div className="k-input-group">
          <label className="k-input-label" htmlFor={`cfg-${node.id}-label`}>Node label</label>
          <input
            id={`cfg-${node.id}-label`}
            className="k-input"
            value={node.label}
            onChange={(e) => onChange({ label: e.target.value })}
          />
        </div>

        {node.type === "manual" ? text("description", "Description", "Run on demand") : null}
        {node.type === "schedule" ? text("interval", "Interval", "e.g. daily 06:00") : null}
        {node.type === "new_document" ? text("criterion", "Trigger criterion", "e.g. incident report uploaded") : null}
        {node.type === "webhook" ? text("hook_name", "Hook name", "e.g. cad-dispatch") : null}
        {node.type === "rag_query" ? (
          <>
            {/* WFL-09: pick an approved, versioned prompt from the Prompt
                Library (stored by id), or write one here. Only prompts the
                server listed for this author are offered. */}
            <div className="k-input-group">
              <label className="k-input-label" htmlFor={`cfg-${node.id}-prompt-pick`}>Prompt</label>
              <select
                id={`cfg-${node.id}-prompt-pick`}
                className="k-select"
                value={String(cfg.prompt_id ?? "")}
                onChange={(e) => {
                  const chosen = prompts.find((p) => p.id === e.target.value);
                  setMany(chosen
                    ? { prompt_id: chosen.id, prompt_name: chosen.name, prompt: "" }
                    : { prompt_id: "", prompt_name: "" });
                }}
              >
                <option value="">Write my own</option>
                {prompts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {cfg.prompt_id && !prompts.some((p) => p.id === cfg.prompt_id) ? (
                <span className="k-muted">The prompt chosen earlier isn&apos;t in your list now — choose again.</span>
              ) : null}
            </div>
            {!cfg.prompt_id ? text("prompt", "Your prompt", "e.g. Does this report follow the use-of-force policy?") : null}
            <div className="k-input-group">
              {/* WFL-07: plain words for the guardrail. */}
              <label className="k-input-label" htmlFor={`cfg-${node.id}-guardrail`}>
                Minimum answer confidence ({String(cfg.guardrail_threshold ?? 0)}%)
              </label>
              <input
                id={`cfg-${node.id}-guardrail`}
                type="range" min={0} max={100}
                value={Number(cfg.guardrail_threshold ?? 0)}
                onChange={(e) => set("guardrail_threshold", Number(e.target.value))}
                style={{ width: "100%" }}
              />
              <span className="k-muted">Stop if the AI is less sure than this (used when workflows can run).</span>
            </div>
            <div className="k-input-group">
              <label className="k-input-label" htmlFor={`cfg-${node.id}-topk`}>How many document passages to use</label>
              <input
                id={`cfg-${node.id}-topk`}
                className="k-input" type="number" min={1} max={200}
                value={String(cfg.top_k ?? "")}
                onChange={(e) => set("top_k", e.target.value === "" ? "" : Number(e.target.value))}
                style={{ width: 90 }}
              />
            </div>
          </>
        ) : null}
        {node.type === "classify" ? text("categories", "Categories (comma-separated)", "High, Medium, Low") : null}
        {node.type === "extract_fields" ? text("fields", "Fields (comma-separated)", "date, officer, location") : null}
        {node.type === "generate_draft" ? text("instructions", "Instructions", "e.g. summary memo for review") : null}
        {node.type === "human_checkpoint" ? (
          <>
            {text("assignee", "Assignee (role or user)", "e.g. Sgt. Williams")}
            <div className="k-input-group">
              <label className="k-input-label" htmlFor={`cfg-${node.id}-esc`}>Escalation (hours)</label>
              <input
                id={`cfg-${node.id}-esc`}
                className="k-input" type="number" min={1}
                value={String(cfg.escalation_hours ?? "")}
                onChange={(e) => set("escalation_hours", e.target.value === "" ? "" : Number(e.target.value))}
                style={{ width: 90 }}
              />
            </div>
          </>
        ) : null}
        {node.type === "condition" ? (
          <ConditionFields node={node} def={def} text={text} setMany={setMany} />
        ) : null}
        {node.type === "send_notification" ? text("target", "Notify target", "e.g. Shift supervisor") : null}
        {node.type === "route_to_user" ? text("target", "Route to", "e.g. records officer") : null}

        {scoped ? (
          <>
            <div style={{ borderTop: "1px solid var(--light)", margin: "12px 0" }} />
            <p className="k-muted" style={{ marginTop: 0 }}>
              Data scope — saved with the workflow and used when workflows
              can run (nothing runs yet).
            </p>
            <div className="k-input-group">
              <label className="k-input-label" htmlFor={`cfg-${node.id}-cls`}>{tm.sens} context</label>
              {/* WFL-07: what "classification context" means. */}
              <span className="k-gap-wfl-hint">
                Highest {lc(tm.sens)} this step may use (no higher than the workflow&apos;s).
              </span>
              <select
                id={`cfg-${node.id}-cls`}
                className="k-select"
                value={String(cfg.classification_code ?? "")}
                onChange={(e) => set("classification_code", e.target.value)}
              >
                <option value="">(none)</option>
                {visibleLevels(ladder?.classifications).map((rung) => {
                  // WP-AC3a: "above your clearance" = not in the held set.
                  const aboveClearance = !holdsLevel(ladder, rung.code);
                  // WFL-04: a step can't sit above its workflow. Only rungs
                  // within the author's clearance get this wording, so it
                  // tells them nothing they can't already see.
                  const aboveWorkflow = !aboveClearance && rung.rank > workflowRank;
                  return (
                    <option key={rung.code} value={rung.code} disabled={aboveClearance || aboveWorkflow}>
                      {rung.display_label}
                      {aboveClearance
                        ? tm.notHeldOption
                        : aboveWorkflow
                          ? ` (above this workflow's ${lc(tm.sens)})`
                          : ""}
                    </option>
                  );
                })}
              </select>
            </div>
            <div className="k-input-group">
              <span className="k-input-label" id={`cfg-${node.id}-comp-label`}>Topics</span>
              {compartments.length > 0 ? (
                <div
                  id={`cfg-${node.id}-comp`}
                  role="group"
                  aria-labelledby={`cfg-${node.id}-comp-label`}
                  style={{ display: "flex", flexDirection: "column", gap: 4 }}
                >
                  {/* C2-β: options are EXACTLY the server's assignable
                      list — this picker never learns any other name.
                      WP-AC4a: tick any number (none = no label). */}
                  {compartments.map((c) => {
                    const ids = Array.isArray(cfg.label_ids) ? (cfg.label_ids as string[]) : [];
                    return (
                      <label key={c.id} style={{ fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={ids.includes(c.id)}
                          onChange={(e) =>
                            set("label_ids", e.target.checked
                              ? [...ids.filter((id) => id !== c.id), c.id]
                              : ids.filter((id) => id !== c.id))}
                        />{" "}
                        {c.label}
                      </label>
                    );
                  })}
                </div>
              ) : (
                <p className="k-muted" style={{ margin: 0 }} id={`cfg-${node.id}-comp`}>
                  No labels available to you.
                </p>
              )}
            </div>
          </>
        ) : null}

        <div style={{ borderTop: "1px solid var(--light)", margin: "12px 0" }} />
        <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={onDelete}>
          Delete node
        </button>
      </div>
    </>
  );
}

// WFL-10: say what the Condition tests — the step whose result decides, and
// the value that sends work down each branch. Captured in config only;
// nothing executes yet.
function ConditionFields({ node, def, text, setMany }: {
  node: WfNode;
  def: WfDefinition;
  text: (key: string, label: string, placeholder?: string) => React.ReactNode;
  setMany: (patch: Record<string, unknown>) => void;
}) {
  const cfg = node.config;
  const before = ancestorsOf(def, node.id);
  // Nothing wired in yet: offer every other step rather than an empty list.
  const options = before.length ? before : def.nodes.filter((n) => n.id !== node.id);
  const branches = String(cfg.branches ?? "").split(",").map((b) => b.trim()).filter(Boolean);
  const values = (cfg.branch_values ?? {}) as Record<string, string>;
  return (
    <>
      <div className="k-input-group">
        <label className="k-input-label" htmlFor={`cfg-${node.id}-decide`}>Decide based on</label>
        <select
          id={`cfg-${node.id}-decide`}
          className="k-select"
          value={String(cfg.decide_on ?? "")}
          onChange={(e) => setMany({ decide_on: e.target.value })}
        >
          <option value="">(choose an earlier step)</option>
          {options.map((n) => (
            <option key={n.id} value={n.id}>{n.label || specFor(n.type).title}</option>
          ))}
        </select>
      </div>
      {text("branches", "Branch labels (comma-separated)", "High risk, Low risk")}
      {branches.map((b) => (
        <div className="k-input-group" key={b}>
          <label className="k-input-label" htmlFor={`cfg-${node.id}-when-${b}`}>&ldquo;{b}&rdquo; when the value is</label>
          <input
            id={`cfg-${node.id}-when-${b}`}
            className="k-input"
            value={values[b] ?? ""}
            placeholder="e.g. High"
            onChange={(e) => {
              const next = { ...values };
              if (e.target.value) next[b] = e.target.value;
              else delete next[b];
              setMany({ branch_values: Object.keys(next).length ? next : "" });
            }}
          />
        </div>
      ))}
      <p className="k-muted">
        Draw an edge from this node, select it, and give it one of
        these labels — labelled edges render as branch paths.
      </p>
    </>
  );
}

function EdgeConfigPanel({ edge, sourceNode, onLabel, onDelete }: {
  edge: WfEdge;
  sourceNode: WfNode | null;
  onLabel: (label: string) => void;
  onDelete: () => void;
}) {
  const branches = sourceNode?.type === "condition"
    ? String(sourceNode.config.branches ?? "").split(",").map((b) => b.trim()).filter(Boolean)
    : [];
  return (
    <>
      <div className="k-wf-config-header">Edge — Configuration</div>
      <div className="k-wf-config-body">
        <div className="k-input-group">
          <label className="k-input-label" htmlFor="cfg-edge-label">
            Branch label {branches.length > 0 ? "(from the condition's branches)" : "(optional)"}
          </label>
          {branches.length > 0 ? (
            <select
              id="cfg-edge-label"
              className="k-select"
              value={edge.label ?? ""}
              onChange={(e) => onLabel(e.target.value)}
            >
              <option value="">(unlabelled — standard flow)</option>
              {branches.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          ) : (
            <input
              id="cfg-edge-label"
              className="k-input"
              value={edge.label ?? ""}
              placeholder="e.g. High risk"
              onChange={(e) => onLabel(e.target.value)}
            />
          )}
          <span className="k-muted">Labelled edges render as dashed branch paths.</span>
        </div>
        <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={onDelete}>
          Delete edge
        </button>
      </div>
    </>
  );
}

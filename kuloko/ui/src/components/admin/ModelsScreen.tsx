"use client";

/**
 * WP1a-4b — Model Catalog admin screen (models.manage) against the WP1a-4a
 * API. Catalog list with enable/disable, default, group visibility, and
 * add/retire. VRAM figures are MEASURED values at the row's context window —
 * the screen labels them as such and never invites guesses. Server enforces
 * every rule shown here (the picker and the query gateway both re-check);
 * the confirmations below are a courtesy in front of the server's own 409s.
 */

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useStackedTable } from "@/lib/useStackedTable";
import { ApiError, cp } from "@/lib/api/controlPlane";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { InstallerUploadCard } from "@/components/admin/InstallerUploadCard";
import { PrepRuntimeCard } from "@/components/admin/PrepRuntimeCard";
import { KConfirmDialog } from "@/components/ui/primitives";
import { useOptionalAuth } from "@/components/providers/AuthSessionProvider";
import { getInstalledModels, type InstalledModels } from "@/lib/api/systemStatus";

type CatalogModel = {
  id: string;
  tag: string;
  name: string;
  purpose: string | null;
  vram_mb: number | null;
  num_ctx: number;
  ctx_char_budget: number | null;
  provenance: string | null;
  license: string | null;
  enabled: boolean;
  is_default: boolean;
  group_ids: string[];
  // SYS-22 / SYS-03 / SYS-06 — absent from an older API, so all optional.
  updated_at?: string | null;
  updated_by_name?: string | null;
  agent_count?: number;
  retired_at?: string | null;
};

type Group = { id: string; name: string; is_system: boolean };

// SYS-08: a fixed choice. The reranker is seeded, never user-added.
const PURPOSES = [
  ["chat", "Chat"],
  ["code", "Code"],
  ["embedding", "Embedding"]
] as const;
const PURPOSE_HINT =
  "Only Chat and Code models appear in the question box. Embedding models index documents and are never offered for answers.";

const EMPTY_FORM = {
  tag: "",
  name: "",
  purpose: "chat",
  vram_mb: "",
  num_ctx: "4096",
  ctx_char_budget: "",
  provenance: "",
  license: ""
};

// SYS-01: the editable fields, as strings for the inputs. The tag is not
// here — it is the identity agents and the reranker key on.
type EditForm = {
  name: string;
  purpose: string;
  vram_mb: string;
  num_ctx: string;
  ctx_char_budget: string;
  provenance: string;
  license: string;
};

function toEditForm(m: CatalogModel): EditForm {
  return {
    name: m.name,
    purpose: m.purpose ?? "",
    vram_mb: m.vram_mb == null ? "" : String(m.vram_mb),
    num_ctx: String(m.num_ctx),
    ctx_char_budget: m.ctx_char_budget == null ? "" : String(m.ctx_char_budget),
    provenance: m.provenance ?? "",
    license: m.license ?? ""
  };
}

/** Only the fields that changed, in the API's types (blank = null). */
function editDiff(m: CatalogModel, f: EditForm): Record<string, unknown> {
  const int = (v: string) => (v.trim() ? Number.parseInt(v, 10) : null);
  const str = (v: string) => v.trim() || null;
  const next: Record<string, unknown> = {
    name: f.name.trim(),
    purpose: str(f.purpose),
    vram_mb: int(f.vram_mb),
    num_ctx: int(f.num_ctx) ?? m.num_ctx,
    ctx_char_budget: int(f.ctx_char_budget),
    provenance: str(f.provenance),
    license: str(f.license)
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    if (v !== (m as unknown as Record<string, unknown>)[k]) out[k] = v;
  }
  return out;
}

// SYS-09 / SYS-10: field names as the screen labels them, not API keys.
const FIELD_WORDS: Record<string, string> = {
  tag: "Ollama tag",
  name: "Display name",
  purpose: "Purpose",
  vram_mb: "Measured VRAM",
  num_ctx: "Context window",
  ctx_char_budget: "Answer context limit",
  provenance: "Provenance",
  license: "License"
};

/** A refusal as words: FastAPI validation errors arrive as an array. */
function refusalText(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback;
  const detail = err.detail;
  if (Array.isArray(detail)) {
    const parts = detail
      .map((d) => {
        if (!d || typeof d !== "object") return null;
        const loc = (d as { loc?: unknown[] }).loc;
        const key = Array.isArray(loc) ? String(loc.at(-1)) : "";
        const msg = (d as { msg?: unknown }).msg;
        const field = FIELD_WORDS[key] ?? key;
        if (!field) return null;
        return typeof msg === "string" && msg ? `${field}: ${msg}` : field;
      })
      .filter(Boolean);
    return parts.length ? `Check these values: ${parts.join("; ")}.` : "Some values are out of range.";
  }
  return String(detail ?? err.message);
}

function gb(vramMb: number | null): string {
  return vramMb == null ? "—" : `${(vramMb / 1000).toFixed(1)} GB`;
}

function shortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** SYS-03: same rule as the server's _narrows(): all -> some, or a group dropped. */
function narrows(oldIds: string[], newIds: string[]): boolean {
  if (newIds.length === 0) return false;
  if (oldIds.length === 0) return true;
  return oldIds.some((g) => !newIds.includes(g));
}

function agentsLine(model: CatalogModel): string | null {
  const n = model.agent_count ?? 0;
  if (n <= 0) return null;
  return `${n} ${n === 1 ? "agent uses" : "agents use"} this model and will stop running for anyone who can't see it.`;
}

type Pending = {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  tone?: "neutral" | "danger";
  run: () => void;
};

export function ModelsScreen() {
  // Narrow windows: rows stack with their column labels (kuloko-responsive.css).
  const tableRef = useStackedTable();
  const auth = useOptionalAuth();
  // SYS-13: a policies.manage holder without models.manage reaches this page
  // from the nav for the policies card alone — don't ask for the catalog
  // (and don't show them its refusal). Outside a provider: the old behaviour.
  const policiesOnly = Boolean(
    auth && !auth.hasPerm("models.manage") && auth.hasPerm("policies.manage")
  );
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [installed, setInstalled] = useState<InstalledModels | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<typeof EMPTY_FORM>(EMPTY_FORM);
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; form: EditForm } | null>(null);
  // SYS-11: visibility ticks are collected, then applied with Save.
  const [visEdit, setVisEdit] = useState<{ id: string; ids: string[] } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const groupName = useMemo(
    () => new Map(groups.map((g) => [g.id, g.name])),
    [groups]
  );
  const pickable = groups.filter((g) => !g.is_system);
  // SYS-06: retired rows are kept (never deleted) and listed apart.
  const active = models.filter((m) => !m.retired_at);
  const retired = models.filter((m) => m.retired_at);
  // SYS-02: the reranker row is the appliance-wide re-ranking switch, not a
  // model anyone picks — so it gets its own line, not Default / Visibility /
  // Remove in the catalog table.
  const rerankers = active.filter((m) => m.purpose === "reranker");
  const catalogRows = active.filter((m) => m.purpose !== "reranker");

  const load = useCallback(async () => {
    if (policiesOnly) return;
    setError(null);
    try {
      const [modelData, groupData] = await Promise.all([
        cp<{ models: CatalogModel[] }>("/api/admin/models"),
        cp<{ groups: Group[] }>("/api/groups").catch(() => null)
      ]);
      setModels(modelData.models);
      // SYS-11: a failed group fetch is not "no groups".
      setGroupsFailed(groupData === null);
      setGroups(groupData?.groups ?? []);
      setLoadFailed(false);
    } catch (err) {
      setLoadFailed(true);
      setError(
        err instanceof ApiError && err.status === 403
          ? "You do not have permission to manage the model catalog."
          : "Failed to load the model catalog."
      );
    }
  }, [policiesOnly]);

  useEffect(() => {
    load();
  }, [load]);

  // SYS-12: which tags Ollama actually has. Degrades to free text.
  useEffect(() => {
    if (policiesOnly) return;
    let alive = true;
    getInstalledModels()
      .then((d) => {
        if (alive) setInstalled(d && Array.isArray(d.tags) ? d : { available: false, tags: [] });
      })
      .catch(() => {
        if (alive) setInstalled({ available: false, tags: [] });
      });
    return () => {
      alive = false;
    };
  }, [policiesOnly]);

  const notInstalled = (tag: string) =>
    Boolean(installed?.available && tag.trim() && !installed.tags.includes(tag.trim()));

  // Resolves true on success, so a refused Add/Edit keeps what was typed (SYS-09).
  async function mutate(action: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      await load();
      setNotice(done);
      return true;
    } catch (err) {
      setError(refusalText(err, "Request failed."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function patchModel(model: CatalogModel, fields: Record<string, unknown>, done: string) {
    return mutate(
      () => cp(`/api/admin/models/${model.id}`, {
        method: "PATCH",
        body: JSON.stringify(fields)
      }),
      done
    );
  }

  function ask(p: Pending) {
    setPending(p);
  }

  function toggleEnabled(model: CatalogModel) {
    if (!model.enabled) {
      const enable = () =>
        void patchModel(model, { enabled: true }, `"${model.name}" enabled.`);
      // SYS-23: one GPU is shared by everyone; an unmeasured model can push
      // the chat model out of memory.
      if (model.vram_mb == null) {
        ask({
          title: `Enable "${model.name}"?`,
          body: "VRAM hasn't been measured for this model. Enable anyway?",
          confirmLabel: "Enable anyway",
          run: enable
        });
      } else {
        enable();
      }
      return;
    }
    // SYS-07: the default must stay enabled (the server refuses too).
    if (model.is_default) {
      setNotice(null);
      setError("This is the default model. Choose another default first.");
      return;
    }
    const line = agentsLine(model);
    const disable = () =>
      void patchModel(
        model,
        line ? { enabled: false, confirm_agents: true } : { enabled: false },
        `"${model.name}" disabled.`
      );
    if (line) {
      ask({
        title: `Disable "${model.name}"?`,
        body: line,
        confirmLabel: "Disable",
        tone: "danger",
        run: disable
      });
    } else {
      disable();
    }
  }

  function saveVisibility(model: CatalogModel) {
    if (!visEdit) return;
    const next = visEdit.ids;
    const apply = (confirmAgents: boolean) =>
      void patchModel(
        model,
        confirmAgents ? { group_ids: next, confirm_agents: true } : { group_ids: next },
        next.length
          ? `"${model.name}" visible to ${next.length} group(s).`
          : `"${model.name}" visible to all users with query permission.`
      ).then((ok) => {
        if (ok) setVisEdit(null);
      });
    const fromAll = model.group_ids.length === 0 && next.length > 0;
    const line = narrows(model.group_ids, next) ? agentsLine(model) : null;
    if (fromAll || line) {
      ask({
        title: `Change who can use "${model.name}"?`,
        body: (
          <>
            {fromAll ? (
              <p>
                Only members of the selected groups will see this model. Everyone else loses it from
                their picker straight away.
              </p>
            ) : null}
            {line ? <p>{line}</p> : null}
          </>
        ),
        confirmLabel: "Save visibility",
        tone: "danger",
        run: () => apply(Boolean(line))
      });
    } else {
      apply(false);
    }
  }

  async function createModel(event: React.FormEvent) {
    event.preventDefault();
    const ok = await mutate(
      () => cp("/api/admin/models", {
        method: "POST",
        body: JSON.stringify({
          tag: form.tag.trim(),
          name: form.name.trim(),
          purpose: form.purpose || null,
          vram_mb: form.vram_mb ? Number.parseInt(form.vram_mb, 10) : null,
          num_ctx: Number.parseInt(form.num_ctx, 10) || 4096,
          ctx_char_budget: form.ctx_char_budget ? Number.parseInt(form.ctx_char_budget, 10) : null,
          provenance: form.provenance.trim() || null,
          license: form.license.trim() || null,
          enabled: false
        })
      }),
      `Added "${form.name.trim()}" (disabled until you enable it).`
    );
    if (ok) setForm(EMPTY_FORM);
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const model = models.find((m) => m.id === editing.id);
    if (!model) return;
    const fields = editDiff(model, editing.form);
    if (!Object.keys(fields).length) {
      setEditing(null);
      return;
    }
    if (await patchModel(model, fields, `Updated "${editing.form.name.trim() || model.name}".`)) {
      setEditing(null);
    }
  }

  // SYS-06: "Remove" retires — never a hard delete. The row keeps its id,
  // measured figures and visibility, and Restore brings it back.
  function removeModel(model: CatalogModel) {
    if (model.is_default) {
      setNotice(null);
      setError("This is the default model. Choose another default first.");
      return;
    }
    const line = model.enabled ? agentsLine(model) : null;
    ask({
      title: `Remove "${model.name}" from the catalog?`,
      body: (
        <>
          <p>
            Users lose it from the picker immediately. Nothing is deleted: it moves to Retired models,
            keeping its measured figures and visibility, and can be restored.
          </p>
          {line ? <p>{line}</p> : null}
        </>
      ),
      confirmLabel: "Remove",
      tone: "danger",
      run: () =>
        void patchModel(model, { retired: true, confirm_agents: true }, `Removed "${model.name}". It can be restored from Retired models.`)
    });
  }

  function restoreModel(model: CatalogModel) {
    return patchModel(model, { retired: false }, `Restored "${model.name}" (disabled until you enable it).`);
  }

  const purposeOptions = (current: string) => (
    <>
      {current === "" ? <option value="">Not set</option> : null}
      {PURPOSES.map(([value, label]) => (
        <option key={value} value={value}>{label}</option>
      ))}
    </>
  );

  const dialog = (
    <KConfirmDialog
      open={pending !== null}
      title={pending?.title ?? ""}
      body={pending?.body}
      confirmLabel={pending?.confirmLabel}
      tone={pending?.tone}
      onCancel={() => setPending(null)}
      onConfirm={() => {
        const run = pending?.run;
        setPending(null);
        run?.();
      }}
    />
  );

  if (policiesOnly) {
    return (
      <div className="container k-os-admin k-admin-page">
        <AdminPageHeader title="Appliance policies" />
        <PoliciesCard />
      </div>
    );
  }

  return (
    // WP-UX8 (γ): the shared admin frame — header with counts and
    // "+ Add model", the catalog in a table card, the add form behind the
    // header button. Same controls and calls as before.
    <div className="container k-os-admin k-admin-page">
      <AdminPageHeader
        title="Model Catalog"
        subtitle={`${catalogRows.length} models · ${catalogRows.filter((m) => m.enabled).length} enabled`}
        actions={
          <button
            className="k-btn k-btn-primary k-btn-sm"
            type="button"
            aria-expanded={addOpen}
            onClick={() => setAddOpen((open) => !open)}
          >
            {addOpen ? "Close" : "+ Add model"}
          </button>
        }
        error={error}
        notice={notice}
      />
      <InstallerUploadCard />
      <PrepRuntimeCard />
      {/* SYS-10: what the catalog is, in plain words — no repo filenames. */}
      <p className="k-admin-note">
        The models people can choose when they ask a question. Each one shares the appliance&apos;s single
        GPU, so its memory use (VRAM) is <strong>measured</strong> at the context window shown before it is
        enabled — the figure means nothing without it. Measuring needs shell access on the appliance; if you
        don&apos;t have it, ask your Kuloko support contact. New models start disabled.
      </p>

      {addOpen ? (
        <div className="k-card-sm k-admin-panel">
          <h2>Add a model</h2>
          <p className="k-admin-note">
            The model must already be installed on the appliance (pulled in Ollama). Leave VRAM blank until it
            has been measured; the model stays out of every picker until you enable it.
          </p>
          <form onSubmit={createModel} className="k-admin-panel-grid">
            <label className="gap-sys-field">
              Ollama tag
              <input
                className="k-input"
                placeholder="e.g. mistral:7b-instruct-v0.3-q4_K_M"
                list={installed?.available ? "gap-sys-installed" : undefined}
                value={form.tag}
                onChange={(e) => setForm({ ...form, tag: e.target.value })}
                required
              />
              {installed?.available ? (
                <datalist id="gap-sys-installed">
                  {installed.tags.map((t) => <option key={t} value={t} />)}
                </datalist>
              ) : null}
              {notInstalled(form.tag) ? (
                <span className="gap-sys-warn" role="status">
                  Not installed on this appliance — check the spelling (it is case-sensitive) or pull it first.
                </span>
              ) : installed && !installed.available ? (
                <span className="gap-sys-sub">Couldn&apos;t check which models are installed; type the exact tag.</span>
              ) : null}
            </label>
            <label className="gap-sys-field">
              Display name
              <input
                className="k-input"
                placeholder="Display name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
              />
            </label>
            <label className="gap-sys-field">
              Purpose
              <select
                className="k-select"
                value={form.purpose}
                onChange={(e) => setForm({ ...form, purpose: e.target.value })}
              >
                {purposeOptions(form.purpose)}
              </select>
              <span className="gap-sys-sub">{PURPOSE_HINT}</span>
            </label>
            <label className="gap-sys-field">
              Measured VRAM (MB)
              <input
                className="k-input"
                placeholder="Leave blank until measured"
                type="number"
                value={form.vram_mb}
                onChange={(e) => setForm({ ...form, vram_mb: e.target.value })}
              />
            </label>
            <label className="gap-sys-field">
              Context window (tokens) it was measured at
              <input
                className="k-input"
                placeholder="4096"
                type="number"
                value={form.num_ctx}
                onChange={(e) => setForm({ ...form, num_ctx: e.target.value })}
              />
              <span className="gap-sys-sub">How much text the model reads at once. At least 512.</span>
            </label>
            <label className="gap-sys-field">
              Answer context limit (characters)
              <input
                className="k-input"
                placeholder="Optional — at least 500"
                type="number"
                value={form.ctx_char_budget}
                onChange={(e) => setForm({ ...form, ctx_char_budget: e.target.value })}
              />
              <span className="gap-sys-sub">
                How much retrieved document text goes into each answer. Blank uses the appliance default.
              </span>
            </label>
            <label className="gap-sys-field">
              Provenance
              <input
                className="k-input"
                placeholder="Provenance (org, country)"
                value={form.provenance}
                onChange={(e) => setForm({ ...form, provenance: e.target.value })}
              />
            </label>
            <label className="gap-sys-field">
              License
              <input
                className="k-input"
                placeholder="License"
                value={form.license}
                onChange={(e) => setForm({ ...form, license: e.target.value })}
              />
            </label>
            <div>
              <button className="k-btn k-btn-primary" type="submit" disabled={busy || !form.tag.trim() || !form.name.trim()}>
                Add (disabled)
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {rerankers.map((model) => (
        <div key={model.id} className="k-card-sm k-admin-panel" data-testid="reranker-switch">
          <h2>Answer re-ranking: {model.enabled ? "ON" : "OFF"}</h2>
          <p className="k-admin-note">
            Re-orders the passages found for every question so the most relevant reach the model first —
            better answers for all users, at the cost of extra CPU and memory. Turning it off is the lever
            for memory pressure; it affects every query on the appliance.
          </p>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="checkbox"
              aria-label="Answer re-ranking enabled"
              checked={model.enabled}
              onChange={() => {
                if (model.enabled && !window.confirm(
                  "Turn answer re-ranking off for every user? Answers may get less relevant until it is turned back on."
                )) return;
                void patchModel(
                  model,
                  { enabled: !model.enabled },
                  `Answer re-ranking ${model.enabled ? "off" : "on"}.`
                );
              }}
              disabled={busy}
              style={{ width: "auto", flex: "none", margin: 0 }}
            />
            <span style={{ fontSize: 13 }}>Enabled</span>
            <span className="k-mono" style={{ fontSize: 11, color: "var(--slate)", overflowWrap: "anywhere" }}>
              · {model.tag}
            </span>
          </label>
        </div>
      ))}

      {/* SYS-22: on a load failure the error stands alone — no empty table under it. */}
      {loadFailed ? null : (
      <section className="k-admin-table">
      <div className="k-card">
        <div className="gap-sys-scroll">
        <table ref={tableRef} className="k-table k-table-stack k-stack-1180 k-stack-actions-last">
          <thead>
            <tr>
              <th>Model</th>
              <th>Purpose</th>
              <th>GPU memory (measured)</th>
              <th>Context window (tokens)</th>
              <th>Answer context limit (chars)</th>
              <th>Provenance / license</th>
              <th>Who can use it</th>
              <th>Enabled</th>
              <th>Default</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {catalogRows.map((model) => {
              const updated = shortDate(model.updated_at);
              const agents = model.agent_count ?? 0;
              return (
              <Fragment key={model.id}>
              <tr>
                <td>
                  <strong style={{ color: "var(--navy)" }}>{model.name}</strong>
                  <div className="k-mono" style={{ fontSize: 11, color: "var(--slate)" }}>
                    {model.tag}
                  </div>
                  {notInstalled(model.tag) ? (
                    <span className="k-chip k-chip-amber">Not installed</span>
                  ) : null}
                  {agents > 0 ? (
                    <span className="gap-sys-sub">Used by {agents} {agents === 1 ? "agent" : "agents"}</span>
                  ) : null}
                  {updated ? (
                    <span className="gap-sys-sub">
                      Updated {updated}{model.updated_by_name ? ` by ${model.updated_by_name}` : ""}
                    </span>
                  ) : null}
                </td>
                <td>
                  {model.purpose
                    ? <span className={model.purpose === "chat" ? "k-chip k-chip-blue" : "k-chip k-chip-slate"}>{model.purpose}</span>
                    : "—"}
                </td>
                <td>{gb(model.vram_mb)}</td>
                <td>{model.num_ctx}</td>
                <td>{model.ctx_char_budget ?? "—"}</td>
                <td style={{ fontSize: 11, color: "var(--slate)" }}>
                  {model.provenance ?? "—"}
                  <br />
                  {model.license ?? "—"}
                </td>
                <td style={{ fontSize: 11 }}>
                  {model.group_ids.length === 0 ? (
                    <span className="k-chip k-chip-slate">All query users</span>
                  ) : groupsFailed ? (
                    `${model.group_ids.length} group(s)`
                  ) : (
                    model.group_ids.map((gid) => groupName.get(gid) ?? "a group").join(", ")
                  )}
                  {visEdit?.id === model.id ? (
                    <div className="gap-sys-vis-editor" role="group" aria-label={`Who can use ${model.name}`}>
                      {groupsFailed ? (
                        <span className="mutedText">Couldn&apos;t load roles.</span>
                      ) : (
                        <>
                          {pickable.map((g) => (
                            <label key={g.id}>
                              <input
                                type="checkbox"
                                checked={visEdit.ids.includes(g.id)}
                                onChange={() =>
                                  setVisEdit({
                                    id: model.id,
                                    ids: visEdit.ids.includes(g.id)
                                      ? visEdit.ids.filter((x) => x !== g.id)
                                      : [...visEdit.ids, g.id]
                                  })
                                }
                                disabled={busy}
                              />{" "}
                              {g.name}
                            </label>
                          ))}
                          {pickable.length === 0 ? (
                            <span className="mutedText">No non-system roles yet.</span>
                          ) : null}
                          <span className="gap-sys-sub">
                            None ticked = everyone with query permission. System groups aren&apos;t listed; use a
                            group you created.
                          </span>
                          <div className="k-admin-rowactions">
                            <button
                              className="k-btn k-btn-primary k-btn-sm"
                              type="button"
                              onClick={() => saveVisibility(model)}
                              disabled={busy}
                            >
                              Save
                            </button>
                            <button
                              className="k-btn k-btn-secondary k-btn-sm"
                              type="button"
                              onClick={() => setVisEdit(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <div>
                      <button
                        type="button"
                        className="k-admin-linkbtn"
                        onClick={() => setVisEdit({ id: model.id, ids: [...model.group_ids] })}
                        disabled={busy}
                      >
                        change
                      </button>
                    </div>
                  )}
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${model.name} enabled`}
                    checked={model.enabled}
                    onChange={() => toggleEnabled(model)}
                    disabled={busy}
                  />
                </td>
                <td>
                  <input
                    type="radio"
                    name="default-model"
                    aria-label={`${model.name} default`}
                    title={model.enabled ? undefined : "Only enabled models can be the default"}
                    checked={model.is_default}
                    onChange={() =>
                      patchModel(model, { is_default: true }, `"${model.name}" is now the default.`)
                    }
                    disabled={busy || !model.enabled}
                  />
                </td>
                <td>
                  <div className="k-admin-rowactions">
                    <button
                      className="k-btn k-btn-secondary k-btn-sm"
                      type="button"
                      onClick={() => setEditing({ id: model.id, form: toEditForm(model) })}
                      disabled={busy || editing?.id === model.id}
                    >
                      Edit
                    </button>
                    <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={() => removeModel(model)} disabled={busy}>
                      Remove
                    </button>
                  </div>
                </td>
              </tr>
              {/* SYS-01: every field but the tag is editable after creation —
                  above all the measured VRAM the Add form says to leave
                  blank until measured. Only changed fields are sent. */}
              {editing?.id === model.id ? (
                <tr className="k-admin-editrow">
                  <td colSpan={10}>
                    <form onSubmit={saveEdit} aria-label={`Edit ${model.name}`}>
                      <div className="k-admin-panel-grid" style={{ marginTop: 0 }}>
                        {([
                          ["name", "Display name", "text"],
                          ["purpose", "Purpose", "select"],
                          ["vram_mb", "Measured VRAM (MB)", "number"],
                          ["num_ctx", "Context window (tokens) it was measured at", "number"],
                          ["ctx_char_budget", "Answer context limit (characters)", "number"],
                          ["provenance", "Provenance (org, country)", "text"],
                          ["license", "License", "text"]
                        ] as Array<[keyof EditForm, string, string]>).map(([key, label, type]) => (
                          <label key={key} className="k-admin-field">
                            <span style={{ minWidth: 150 }}>{label}</span>
                            {type === "select" ? (
                              <select
                                className="k-select"
                                aria-label={label}
                                value={editing.form[key]}
                                onChange={(e) =>
                                  setEditing({ ...editing, form: { ...editing.form, [key]: e.target.value } })
                                }
                              >
                                {purposeOptions(model.purpose ?? "")}
                              </select>
                            ) : (
                              <input
                                className="k-input"
                                type={type}
                                aria-label={label}
                                value={editing.form[key]}
                                onChange={(e) =>
                                  setEditing({ ...editing, form: { ...editing.form, [key]: e.target.value } })
                                }
                              />
                            )}
                          </label>
                        ))}
                      </div>
                      <div className="k-admin-panel-row">
                        <button
                          className="k-btn k-btn-primary k-btn-sm"
                          type="submit"
                          disabled={busy || !editing.form.name.trim()}
                        >
                          Save
                        </button>
                        <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                        <span className="k-admin-note">
                          The tag <span className="k-mono">{model.tag}</span> can&apos;t be changed — agents and the
                          picker refer to the model by it.
                        </span>
                      </div>
                    </form>
                  </td>
                </tr>
              ) : null}
              </Fragment>
              );
            })}
          </tbody>
        </table>
        </div>
        {catalogRows.length === 0 ? (
          <p className="k-admin-empty">No models in the catalog yet — add one with “+ Add model”.</p>
        ) : null}
        {/* SYS-10: what the columns and controls mean. */}
        <dl className="gap-sys-legend">
          <dt>GPU memory</dt>
          <dd>Measured, never estimated. Enable a model only once it has a figure.</dd>
          <dt>Context window</dt>
          <dd>How much text the model reads at once; the GPU figure only holds at this size.</dd>
          <dt>Answer context limit</dt>
          <dd>How much retrieved document text goes into each answer.</dd>
          <dt>Who can use it</dt>
          <dd>&quot;All query users&quot;, or only people in the roles you pick.</dd>
          <dt>Default</dt>
          <dd>
            Preselected in everyone&apos;s question box; agents without a model use it. Only enabled models can
            be the default.
          </dd>
          <dt>Purpose</dt>
          <dd>{PURPOSE_HINT}</dd>
        </dl>
      </div>
      </section>
      )}

      {/* SYS-06: retired rows, kept for audit continuity and restorable. */}
      {retired.length > 0 ? (
        <details className="k-card gap-sys-retired">
          <summary>Retired models ({retired.length})</summary>
          <ul>
            {retired.map((model) => (
              <li key={model.id}>
                <strong>{model.name}</strong> <span className="k-mono">{model.tag}</span>{" "}
                {shortDate(model.retired_at) ? <span className="gap-sys-sub">Retired {shortDate(model.retired_at)}</span> : null}
                <button
                  className="k-btn k-btn-secondary k-btn-sm"
                  type="button"
                  onClick={() => void restoreModel(model)}
                  disabled={busy}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <PoliciesCard />
      {dialog}
    </div>
  );
}

// ── Phase A / WPA-3 — appliance policies (policies.manage) ──────────────────
// One toggle today: retrieval.exclude_expired. A policy is a choice the
// customer makes VISIBLY (locked D3): OFF by default, flipped only here,
// audited old->new server-side. The card hides itself when the caller
// lacks policies.manage (the server refuses regardless).
type Policy = { key: string; value: boolean; updated_at: string | null; updated_by: string | null };

const POLICY_LABELS: Record<string, { title: string; help: string }> = {
  "retrieval.exclude_expired": {
    title: "Exclude expired documents from retrieval",
    help:
      "OFF (default): expired documents still answer questions, badged red on citations. " +
      "ON: chunks of governance-expired documents are dropped inside the single gated " +
      "retrieval path — answers behave as if the document is absent. Exclusion is not " +
      "deletion: the document stays ingested, downloadable, and purgeable. Every flip is audited.",
  },
  // WP-OR1 (Q-3): default OFF.
  "documents.keep_originals": {
    title: "Keep original files",
    help:
      "OFF (default): once a document is indexed, the appliance removes its original file and " +
      "keeps the index, a small preview of photos and stills of videos, and where the original " +
      "lives. Search works the same. People open the original from where it lives (the Windows " +
      "app plays and shows it), not from the appliance. ON: the appliance keeps every original, " +
      "as before, so it can be downloaded, played from here and processed again. Applies to " +
      "uploads from now on. Every flip is audited.",
  },
};

function PoliciesCard() {
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // SYS-13: a flip changes what every user's answers draw on — ask first.
  const [confirming, setConfirming] = useState<Policy | null>(null);

  const load = useCallback(() => {
    cp<{ policies: Policy[] }>("/api/admin/policies")
      .then((d) => setPolicies(d.policies))
      .catch(() => setPolicies(null)); // no slug -> card stays hidden
  }, []);
  useEffect(load, [load]);

  if (policies === null) return null;

  async function flip(p: Policy) {
    const title = POLICY_LABELS[p.key]?.title ?? p.key;
    setBusy(true);
    setNotice(null);
    try {
      await cp(`/api/admin/policies/${encodeURIComponent(p.key)}`, {
        method: "PUT", body: JSON.stringify({ value: !p.value }),
      });
      // SYS-13: the policy's title, not its storage key.
      setNotice(`"${title}" is now ${!p.value ? "ON" : "OFF"}. The change is in the audit log.`);
      load();
    } catch (err) {
      setNotice(err instanceof ApiError
        ? `Refused: ${String(err.detail ?? err.message)}`
        : "Policy update failed.");
    } finally {
      setBusy(false);
    }
  }

  const pendingMeta = confirming ? POLICY_LABELS[confirming.key] ?? { title: confirming.key, help: "" } : null;

  return (
    <div className="k-card" style={{ marginTop: 16 }} id="policies">
      <h2 className="k-heading" style={{ fontSize: 16 }}>Appliance policies</h2>
      {notice ? <p className="k-muted">{notice}</p> : null}
      {policies.map((p) => {
        const meta = POLICY_LABELS[p.key] ?? { title: p.key, help: "" };
        const when = shortDate(p.updated_at);
        return (
          <div key={p.key} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start", padding: "8px 0" }}>
            <label style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", fontSize: 14 }}>
              <input
                type="checkbox"
                checked={p.value}
                disabled={busy}
                onChange={() => setConfirming(p)}
                aria-label={meta.title}
              />
              <strong>{meta.title}</strong>
              <span className={p.value ? "k-chip k-chip-amber" : "k-chip k-chip-slate"}>
                {p.value ? "ON" : "OFF (default)"}
              </span>
            </label>
            <span className="mutedText" style={{ fontSize: 12 }}>
              {meta.help}
              {p.updated_by
                ? ` Last changed by ${p.updated_by}${when ? ` on ${when}` : ""}.`
                : when ? ` Last changed on ${when}.` : ""}
            </span>
          </div>
        );
      })}
      <KConfirmDialog
        open={confirming !== null}
        title={confirming && pendingMeta ? `Turn "${pendingMeta.title}" ${confirming.value ? "OFF" : "ON"}?` : ""}
        body={pendingMeta?.help}
        confirmLabel={confirming?.value ? "Turn off" : "Turn on"}
        busy={busy}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          const p = confirming;
          setConfirming(null);
          if (p) void flip(p);
        }}
      />
    </div>
  );
}

"use client";

/**
 * WP2b — Prompt Builder (wireframe: prompt-builder screen). Authoring:
 * template editor with a live char/~token counter against the selected
 * model's MEASURED ctx_char_budget, auto-detected {variable} grid,
 * scope/classification/category, insertable text components (P3: prompts
 * are text — components insert VISIBLE text, nothing hidden), immutable
 * version history, and Test Prompt through the real gated /api/query (P4:
 * the test IS the product path — same clearance filtering, same citations).
 * Server enforcement is authoritative throughout; this screen is convenience.
 */

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  createPromptTemplate,
  getPromptById,
  updatePromptTemplate,
  type PromptScope,
  type PromptTemplateRecord,
  type PromptVariableDef
} from "@/lib/api/promptClient";
import { cp } from "@/lib/api/controlPlane";
import { getClassifications, type ClassificationsResponse } from "@/lib/api/controlPlane";
import { levelPick, visibleLevels } from "@/lib/levels";
import { extractPromptTokens, renderPromptTemplate } from "@/lib/prompts/template";
import {
  consumePromptCopyDraft,
  promptCopyDraftFromRecord,
  savePromptCopyDraft
} from "@/lib/prompts/copyDraft";
import { useCatalogModels } from "@/lib/chat/useCatalogModels";
import { clearanceChipClass } from "@/lib/chips";
import { stableStringify, useDirtyState } from "@/lib/useDirtyState";
import { UnsavedBadge } from "@/components/ui/UnsavedBadge";
import { useOptionalAuth } from "@/components/providers/AuthSessionProvider";
import { lc, useTerms } from "@/lib/terms";

const CATEGORIES = ["Summarisation", "Analysis", "Drafting", "Review"];

// P3: components are canned text INSERTED into the editor — visible,
// editable, nothing applied behind the user's back.
// PRM-22: role instructions belong before the task, so "System prompt" is
// inserted at the TOP; the others append.
const COMPONENTS: { label: string; text: string; prepend?: boolean }[] = [
  {
    label: "System prompt",
    text: "You are an experienced analyst. Always cite specific sources when referencing documents. Write in clear, professional language.\n\n",
    prepend: true
  },
  { label: "Formal tone", text: "\nUse a formal, professional tone throughout." },
  { label: "Cite sources", text: "\nCite the source document for every claim." },
  { label: "JSON output", text: "\nReturn the result as a single JSON object." },
  { label: "Bullet format", text: "\nFormat the answer as concise bullet points." }
];

type VersionEntry = {
  versionNo: number;
  body: string;
  variables: PromptVariableDef[];
  savedAt: string;
  savedByLabel: string;
};

type TestSource = {
  source: string;
  // WP-AC2: the name people know, when the appliance sends it.
  display_name?: string;
  classification?: { code: string; rank: number; display_label: string };
};

// The variable rows a body + stored defs produce — the same rule for the
// editor and for the saved record, so PRM-09 can compare like with like.
function variableRowsFor(body: string, defs: Record<string, PromptVariableDef>): PromptVariableDef[] {
  return extractPromptTokens(body).map(
    (t) => defs[t.key] ?? ({ name: t.key, type: "text", required: true } as PromptVariableDef)
  );
}

function BuilderInner() {
  const tm = useTerms();
  const router = useRouter();
  const params = useSearchParams();
  const editId = params.get("id");
  const isCopy = params.get("copy") === "1";
  // PRM-08: without the provider (bare render) the panel shows, as before —
  // the server refuses prompt.test regardless.
  const auth = useOptionalAuth();
  const canTest = auth ? auth.hasPerm("prompt.test") : true;

  const [record, setRecord] = useState<PromptTemplateRecord | null>(null);
  const [ladder, setLadder] = useState<ClassificationsResponse | null>(null);
  const { models } = useCatalogModels();
  const chatModels = useMemo(
    () => models.filter((m) => (m.purpose ?? "chat") === "chat"),
    [models]
  );

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [scope, setScope] = useState<PromptScope>("personal");
  const [classification, setClassification] = useState("");
  const [category, setCategory] = useState("");
  const [tags, setTags] = useState("");
  const [packLabel, setPackLabel] = useState("");
  const [varDefs, setVarDefs] = useState<Record<string, PromptVariableDef>>({});
  const [can, setCan] = useState({ create_personal: false, create_org: false, create_system: false });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [versionsOpen, setVersionsOpen] = useState(false);

  // WP-UX2.1a (β) — sites 2 and 4 of six. Site 2: `← Library` was a plain
  // <Link>, so an in-progress template vanished on click. Site 4: "Load into
  // editor" overwrote the body and the variable defs and explained AFTERWARDS,
  // in a notice, by which point the edits were gone.
  const { dirty, markSaved, resetBaseline, confirmDiscard } = useDirtyState({
    name, description, body, scope, classification, category, tags, packLabel, varDefs
  });

  // A LITERAL empty form, deliberately not derived from current state: if the
  // user managed to type before the ladder resolved, their text must still
  // read as dirty against this baseline. Substituting the ceiling default is
  // the only change being absorbed.
  const setBaselineFromDefaults = useCallback(
    (ceilingCode: string) =>
      resetBaseline({
        name: "", description: "", body: "", scope: "personal",
        classification: ceilingCode, category: "", tags: "", packLabel: "",
        varDefs: {}
      }),
    [resetBaseline]
  );
  // Read inside the mount-time effect below without making it a dependency —
  // adding `editId` there would re-fire both of its fetches when a freshly
  // created prompt swaps the URL from /builder to /builder?id=…
  const editIdRef = useRef(editId);
  editIdRef.current = editId;

  // ── Load ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    getClassifications()
      .then((l) => {
        setLadder(l);
        setClassification((c) => c || l.default_code); // WP-AC3a: most sensitive held
        // WP-UX2.1a (β): defaulting the classification is the screen filling
        // itself in, not the user editing. Without this a brand-new, untouched
        // Prompt Builder would report "Unsaved changes" the moment the ladder
        // resolved — a dirty flag that cries wolf gets ignored, which is worse
        // than not having one. The edit path re-baselines below, after the
        // record lands.
        if (!editIdRef.current) {
          setBaselineFromDefaults(l.default_code);
        }
      })
      .catch(() => setError(`could not load ${tm.sensLevels}`));
    cp<{ can: typeof can }>("/api/prompts?scope=mine")
      .then((d) => setCan(d.can))
      .catch(() => undefined);
  }, [setBaselineFromDefaults]);

  const loadVersions = useCallback(async (id: string) => {
    try {
      const data = await cp<{ versions: VersionEntry[] }>(`/api/prompts/${id}/versions`);
      setVersions(data.versions);
    } catch {
      setVersions([]);
    }
  }, []);

  useEffect(() => {
    if (!editId) return;
    getPromptById(editId)
      .then((p) => {
        setRecord(p);
        setName(p.name);
        setDescription(p.description ?? "");
        setBody(p.body);
        setScope(p.scope);
        setClassification(p.classification.code);
        setCategory(p.category ?? "");
        setTags(p.tags.join(", "));
        setPackLabel(p.packLabel ?? "");
        const loadedVarDefs = Object.fromEntries((p.variables ?? []).map((v) => [v.name, v]));
        setVarDefs(loadedVarDefs);
        // WP-UX2.1a (β): the stored record IS the saved state — opening an
        // existing prompt starts clean.
        resetBaseline({
          name: p.name,
          description: p.description ?? "",
          body: p.body,
          scope: p.scope,
          classification: p.classification.code,
          category: p.category ?? "",
          tags: p.tags.join(", "),
          packLabel: p.packLabel ?? "",
          varDefs: loadedVarDefs
        });
        loadVersions(editId);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "prompt not found"));
  }, [editId, loadVersions, resetBaseline]);

  useEffect(() => {
    if (editId || !isCopy) return;
    const draft = consumePromptCopyDraft();
    if (!draft) return;
    setName(draft.name);
    setDescription(draft.description);
    setBody(draft.body);
    setScope("personal");
    setCategory(draft.category);
    setTags(draft.tags);
    setPackLabel(draft.packLabel);
    setVarDefs(Object.fromEntries((draft.variables ?? []).map((v) => [v.name, v])));
  }, [editId, isCopy]);

  // ── Variables: auto-detected from the body, merged with stored defs ───────
  const variableRows = useMemo(() => variableRowsFor(body, varDefs), [body, varDefs]);
  // PRM-08: a prompt you cannot edit opens read-only, with Copy as new.
  const readOnly = record?.isEditable === false;
  // PRM-09: only a changed template is a new version. Renames, tags and
  // classification changes save without adding an identical version row.
  const templateChanged = useMemo(() => {
    if (!record) return true;
    const savedDefs = Object.fromEntries((record.variables ?? []).map((v) => [v.name, v]));
    return (
      body !== record.body ||
      stableStringify(variableRows) !== stableStringify(variableRowsFor(record.body, savedDefs))
    );
  }, [record, body, variableRows]);
  function setVar(nameKey: string, patch: Partial<PromptVariableDef>) {
    setVarDefs((prev) => {
      const base: PromptVariableDef = prev[nameKey] ?? { name: nameKey, type: "text", required: true };
      return { ...prev, [nameKey]: { ...base, ...patch, name: nameKey } };
    });
  }

  // ── Budget counter against the selected test model ─────────────────────────
  const [testModel, setTestModel] = useState("");
  useEffect(() => {
    if (!testModel && chatModels.length) {
      setTestModel(chatModels.find((m) => m.is_default)?.tag ?? chatModels[0].tag);
    }
  }, [chatModels, testModel]);
  const budget = chatModels.find((m) => m.tag === testModel)?.ctx_char_budget ?? null;
  const chars = body.length;
  const approxTokens = Math.round(chars / 3.05);
  const budgetState = !budget ? "unknown" : chars <= budget * 0.7 ? "ok" : chars <= budget ? "tight" : "over";

  // ── Save (create or new version via PATCH) ─────────────────────────────────
  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const variables = variableRows;
    const meta = {
      name: name.trim(),
      description: description.trim() || null,
      category: category || null,
      tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
      pack_label: packLabel.trim() || null
    };
    try {
      if (editId && record) {
        const updated = await updatePromptTemplate(editId, {
          ...meta,
          // PRM-09: body/variables only when the template changed.
          ...(templateChanged ? { body, variables } : {}),
          ...(classification !== record.classification.code ? { classification } : {})
        });
        setRecord(updated);
        markSaved(); // WP-UX2.1a (β)
        setNotice(
          updated.versionCount !== record.versionCount
            ? `Saved — now version ${updated.versionCount}.`
            : "Saved. The template did not change, so no new version was added."
        );
        loadVersions(editId);
      } else {
        const created = await createPromptTemplate({ ...meta, body, variables, scope, classification });
        markSaved(); // WP-UX2.1a (β)
        setNotice(`Prompt "${created.name}" created.`);
        router.replace(`/prompts/builder?id=${created.id}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "save failed");
    } finally {
      setBusy(false);
    }
  }

  // ── Test panel (P4: a real query through the gated path) ──────────────────
  const [testValues, setTestValues] = useState<Record<string, string>>({});
  const [testBusy, setTestBusy] = useState(false);
  const [testAnswer, setTestAnswer] = useState<string | null>(null);
  const [testSources, setTestSources] = useState<TestSource[]>([]);
  const [testError, setTestError] = useState<string | null>(null);

  async function runTest() {
    if (!editId) return;
    setTestBusy(true);
    setTestError(null);
    setTestAnswer(null);
    setTestSources([]);
    try {
      const rendered = renderPromptTemplate(body, testValues);
      const resp = await cp<{ answer?: string; sources?: TestSource[] }>("/api/query", {
        method: "POST",
        body: JSON.stringify({
          query: rendered,
          chat_model: testModel || undefined,
          prompt_test_id: editId
        })
      });
      setTestAnswer(resp.answer ?? "(no answer)");
      setTestSources(resp.sources ?? []);
    } catch (e) {
      setTestError(e instanceof Error ? e.message : "test failed");
    } finally {
      setTestBusy(false);
    }
  }

  function insertComponent(text: string, prepend?: boolean) {
    setBody((b) => (prepend ? text + b : b + text));
  }

  function copyRecordAsNew() {
    if (!record) return;
    savePromptCopyDraft(promptCopyDraftFromRecord(record));
    router.push("/prompts/builder?copy=1");
  }

  // PRM-05: raising a SHARED prompt's level hides it from people below it.
  const ladderRung = ladder?.classifications.find((r) => r.code === classification) ?? null;
  const raisesShared =
    Boolean(record) && record!.scope !== "personal" && ladderRung !== null &&
    ladderRung.rank > record!.classification.rank;
  const [openVersion, setOpenVersion] = useState<number | null>(null);

  const scopeLocked = Boolean(editId); // scope is set at creation (P6)
  // PRM-04: who a scope reaches, from prompt_visible / _can_edit (prompts.py).
  const SCOPE_HELP: Record<PromptScope, string> = {
    personal: "Only you can see and edit it.",
    org:
      `Everyone who can use prompts and can see its ${lc(tm.sensLevel)} can see it. Anyone allowed to create organisation prompts can edit or delete it.`,
    system:
      `Everyone who can use prompts and can see its ${lc(tm.sensLevel)} can see it. Only those allowed to create system prompts (normally administrators) can edit it.`
  };

  return (
    <div className="container k-os-app" style={{ maxWidth: 1100 }}>
      <div className="k-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {/* WP-UX2.1a (β) — site 2's destructive route. Still a real <Link>
                (so middle-click, prefetch and the address bar all behave); the
                confirm cancels the navigation rather than replacing it. */}
            <Link
              href="/prompts"
              className="k-btn k-btn-sm"
              onClick={(e) => { if (!confirmDiscard()) e.preventDefault(); }}
            >
              ← Library
            </Link>
            <h1 className="k-page-title" style={{ margin: 0 }}>Prompt Builder</h1>
            <UnsavedBadge dirty={dirty} />{/* WP-UX2.1a (β): indicator half */}
            {record ? (
              <span className={`k-chip ${clearanceChipClass(record.classification.rank)}`}>
                {record.classification.display_label}
              </span>
            ) : null}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {/* PRM-22: the counter measures the template only — say so, and
                label the budget number. */}
            <span
              className="k-muted"
              style={{ fontSize: 12 }}
              data-testid="prompt-budget"
              title={`Template length only — filled-in values and retrieved documents also use the model's context.${budget ? ` Budget = ${budget} characters.` : ""}`}
            >
              {chars} chars · ~{approxTokens} tokens (template only)
              {budget
                ? budgetState === "ok"
                  ? " · ✓ well within context"
                  : budgetState === "tight"
                    ? " · ⚠ near the context budget"
                    : ` · ✗ over ${testModel}'s budget of ${budget} characters`
                : ""}
            </span>
            {readOnly ? (
              <button className="k-btn k-btn-primary" type="button" onClick={copyRecordAsNew}>
                Copy as new
              </button>
            ) : (
              <button className="k-btn k-btn-primary" type="button" disabled={busy || !name.trim() || !body.trim()} onClick={save}>
                💾 {editId ? `Save${templateChanged ? " (new version)" : ""}` : "Save to Library"}
              </button>
            )}
          </div>
        </div>

        {error ? <p className="k-chip k-chip-red">{error}</p> : null}
        {notice ? <p className="k-muted">{notice}</p> : null}
        {readOnly ? (
          <p className="k-chip k-chip-slate" data-testid="prompt-readonly">
            You can use this prompt but not change it. Copy as new makes a personal copy you can edit.
          </p>
        ) : null}

        {/* PRM-08: a read-only prompt disables every field at once. */}
        <fieldset className="gap-prm-fieldset" disabled={readOnly} style={{ display: "grid", gap: 8, marginTop: 10 }}>
          {/* PRM-23: visible labels; placeholders vanish once a field is filled. */}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <div className="gap-prm-field" style={{ flex: 2, minWidth: 220 }}>
              <label className="gap-prm-label" htmlFor="prompt-name">Name</label>
              <input id="prompt-name" className="k-input" placeholder="Prompt name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="gap-prm-field" style={{ flex: 3, minWidth: 260 }}>
              <label className="gap-prm-label" htmlFor="prompt-description">Description</label>
              <input id="prompt-description" className="k-input" placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
          </div>

          <div className="gap-prm-field">
            <label className="gap-prm-label" htmlFor="prompt-body">Template</label>
            <textarea
              id="prompt-body"
              className="k-input k-mono"
              rows={14}
              placeholder="Prompt template — use {variable} tokens, e.g. Generate a briefing for {division} on {date}…"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className="k-muted" style={{ fontSize: 12 }}>Add component:</span>
            {COMPONENTS.map((c) => (
              <button
                key={c.label}
                className="k-btn k-btn-sm"
                type="button"
                title={c.prepend ? "Inserted at the top of the template" : "Added to the end of the template"}
                onClick={() => insertComponent(c.text, c.prepend)}
              >
                {c.label}
              </button>
            ))}
            <span className="k-muted" style={{ fontSize: 11 }}>
              (components insert visible text — a prompt is only ever what you can read here)
            </span>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <div className="gap-prm-field">
              <label className="gap-prm-label" htmlFor="prompt-scope">Who can use this prompt</label>
              <select
                id="prompt-scope"
                className="k-input"
                style={{ width: 190 }}
                aria-describedby="prompt-scope-help"
                value={scope}
                disabled={scopeLocked}
                onChange={(e) => setScope(e.target.value as PromptScope)}
              >
                <option value="personal" disabled={!can.create_personal}>Personal{!can.create_personal ? " (no permission)" : ""}</option>
                <option value="org" disabled={!can.create_org}>Organisation{!can.create_org ? " (no permission)" : ""}</option>
                <option value="system" disabled={!can.create_system}>System{!can.create_system ? " (admin only)" : ""}</option>
              </select>
            </div>
            <div className="gap-prm-field">
            <label className="gap-prm-label" htmlFor="prompt-classification">{tm.sens}</label>
            <select id="prompt-classification" aria-describedby="prompt-classification-help" className="k-input" style={{ width: 240 }} value={classification} disabled={!ladder} onChange={(e) => setClassification(e.target.value)}>
              {visibleLevels(ladder?.classifications).map((rung) => {
                // WP-AC3a: "above" = not in the held set; downgrade rule unchanged.
                const { notHeld: above, needsDowngrade: needsDg } = levelPick(ladder, rung);
                return (
                  <option key={rung.code} value={rung.code} disabled={above || needsDg}>
                    {rung.display_label}
                    {above ? tm.notHeldOption : needsDg ? tm.needsDowngradeOption : ""}
                  </option>
                );
              })}
            </select>
            <span id="prompt-classification-help" className="k-muted gap-prm-hint" style={{ display: "block" }}>
              Who may see this prompt. Only levels you hold can be chosen.
            </span>
            </div>
            <div className="gap-prm-field">
              <label className="gap-prm-label" htmlFor="prompt-category">Category</label>
              <select id="prompt-category" className="k-input" style={{ width: 170 }} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">No category</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                {/* PRM-19: an imported category is kept, and shown as chosen. */}
                {category && !CATEGORIES.includes(category) ? <option value={category}>{category}</option> : null}
              </select>
            </div>
            <div className="gap-prm-field" style={{ flex: 1, minWidth: 160 }}>
              <label className="gap-prm-label" htmlFor="prompt-tags">Tags</label>
              <input id="prompt-tags" className="k-input" placeholder="Tags (comma-separated)" value={tags} onChange={(e) => setTags(e.target.value)} />
            </div>
            <div className="gap-prm-field">
              <label className="gap-prm-label" htmlFor="prompt-pack">Pack label</label>
              <input id="prompt-pack" className="k-input" style={{ width: 180 }} placeholder="Pack label (optional)" value={packLabel} onChange={(e) => setPackLabel(e.target.value)} />
            </div>
          </div>
          {raisesShared && ladderRung ? (
            <p className="k-chip k-chip-gold" data-testid="prompt-raise-warning">
              Users below {ladderRung.display_label} will no longer see this prompt.
            </p>
          ) : null}
          <p id="prompt-scope-help" className="k-muted" style={{ fontSize: 12, margin: 0 }} data-testid="prompt-scope-help">
            <strong>Who can use this prompt:</strong> {SCOPE_HELP[scope]}{" "}
            {scopeLocked
              ? "Scope is fixed after creation — use Copy in the Library to make a version with a different scope."
              : "This can't be changed after the first save."}
          </p>
        </fieldset>
      </div>

      <div className="k-card" style={{ marginTop: 12 }}>
        <h2 className="k-heading" style={{ fontSize: 15 }}>Variables <span className="k-muted">(auto-detected from {"{tokens}"} in the template)</span></h2>
        <fieldset className="gap-prm-fieldset" disabled={readOnly}>
        {variableRows.length === 0 ? (
          <p className="k-muted">No variables — add {"{tokens}"} to the template and they appear here.</p>
        ) : (
          <table className="k-table">
            <thead>
              <tr><th>Token</th><th>Type</th><th>Options (for select)</th><th>Required</th></tr>
            </thead>
            <tbody>
              {variableRows.map((v) => (
                <tr key={v.name}>
                  <td className="k-mono">{`{${v.name}}`}</td>
                  <td>
                    <select className="k-input" value={v.type ?? "text"} onChange={(e) => setVar(v.name, { type: e.target.value as PromptVariableDef["type"] })}>
                      <option value="text">text</option>
                      <option value="select">select</option>
                      <option value="date">date</option>
                    </select>
                  </td>
                  <td>
                    {v.type === "select" ? (
                      <input className="k-input" placeholder="a, b, c" value={(v.options ?? []).join(", ")} onChange={(e) => setVar(v.name, { options: e.target.value.split(",").map((o) => o.trim()).filter(Boolean) })} />
                    ) : (
                      <span className="k-muted">—</span>
                    )}
                  </td>
                  <td>
                    <input type="checkbox" checked={v.required ?? true} onChange={(e) => setVar(v.name, { required: e.target.checked })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        </fieldset>
      </div>

      {/* PRM-08: without prompt.test the run would only come back "forbidden". */}
      {!canTest ? (
        <div className="k-card" style={{ marginTop: 12 }} data-testid="prompt-test-unavailable">
          <h2 className="k-heading" style={{ fontSize: 15 }}>🧪 Test prompt</h2>
          <p className="k-muted">Testing requires the Test prompts permission.</p>
        </div>
      ) : (
      <div className="k-card" style={{ marginTop: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 className="k-heading" style={{ fontSize: 15 }}>🧪 Test prompt <span className="k-muted">(runs a real query through the gated retrieval path)</span></h2>
          {!editId ? <span className="k-chip k-chip-slate">save the prompt first</span> : null}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", margin: "8px 0" }}>
          <div className="gap-prm-field">
            <label className="gap-prm-label" htmlFor="prompt-test-model">Test with model</label>
            <select id="prompt-test-model" className="k-input" style={{ width: 280 }} value={testModel} onChange={(e) => setTestModel(e.target.value)}>
              {chatModels.map((m) => (
                <option key={m.tag} value={m.tag}>{m.name} ({m.tag})</option>
              ))}
            </select>
          </div>
          {variableRows.map((v) => (
            <div key={v.name} className="gap-prm-field">
              <label className="gap-prm-label k-mono" htmlFor={`prompt-test-${v.name}`}>{`{${v.name}}`}</label>
              <input
                id={`prompt-test-${v.name}`}
                className="k-input"
                style={{ width: 170 }}
                type={v.type === "date" ? "date" : "text"}
                placeholder={`{${v.name}}`}
                value={testValues[v.name] ?? ""}
                onChange={(e) => setTestValues((prev) => ({ ...prev, [v.name]: e.target.value }))}
              />
            </div>
          ))}
          <button className="k-btn k-btn-primary k-btn-sm" type="button" disabled={!editId || testBusy || !body.trim()} onClick={runTest}>
            {testBusy ? "Running…" : "Run test"}
          </button>
        </div>
        {testError ? <p className="k-chip k-chip-red">{testError}</p> : null}
        {testAnswer !== null ? (
          <div>
            <pre className="k-mono" style={{ whiteSpace: "pre-wrap", background: "var(--light)", padding: 12, borderRadius: 6, maxHeight: 320, overflow: "auto" }}>{testAnswer}</pre>
            {testSources.length ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {testSources.map((s2) => (
                  <span key={s2.source} className="k-chip k-chip-slate">
                    {s2.display_name || s2.source}
                    {s2.classification ? (
                      <span className={`k-chip ${clearanceChipClass(s2.classification.rank)}`} style={{ marginLeft: 6 }} title={`Classification: ${s2.classification.display_label}`}>
                        {s2.classification.display_label}
                      </span>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      )}

      {editId ? (
        <div className="k-card" style={{ marginTop: 12 }}>
          <button className="k-btn k-btn-sm" type="button" onClick={() => setVersionsOpen((v) => !v)}>
            ↩ Version history ({versions.length}) {versionsOpen ? "▴" : "▾"}
          </button>
          {versionsOpen ? (
            <table className="k-table" style={{ marginTop: 8 }}>
              <thead>
                <tr><th>Version</th><th>Saved</th><th>By</th><th></th></tr>
              </thead>
              <tbody>
                {versions.map((v, index) => (
                  <Fragment key={v.versionNo}>
                  <tr>
                    <td>
                      v{v.versionNo}
                      {/* PRM-10: versions arrive newest first. */}
                      {index === 0 ? <span className="k-chip k-chip-green gap-prm-current">current</span> : null}
                    </td>
                    <td>{new Date(v.savedAt).toLocaleString()}</td>
                    <td>{v.savedByLabel}</td>
                    <td className="gap-prm-nowrap">
                      {/* PRM-10: read a version before deciding to load it. */}
                      <button
                        className="k-btn k-btn-sm"
                        type="button"
                        aria-expanded={openVersion === v.versionNo}
                        onClick={() => setOpenVersion((cur) => (cur === v.versionNo ? null : v.versionNo))}
                      >
                        {openVersion === v.versionNo ? "Hide" : "View"}
                      </button>{" "}
                      {readOnly ? null : (
                      <button
                        className="k-btn k-btn-sm"
                        type="button"
                        // WP-UX2.1a (β) — site 4. This overwrote the body and
                        // the variable defs and explained afterwards, in a
                        // notice, by which point the unsaved edits were gone.
                        // "Leave" is the wrong verb for an overwrite in place,
                        // so this is the one site that passes its own message
                        // — same mechanism, same confirm, accurate wording.
                        onClick={() => {
                          if (!confirmDiscard(
                            `Load v${v.versionNo} into the editor? Your unsaved changes to the template will be replaced.`
                          )) return;
                          setBody(v.body);
                          setVarDefs(Object.fromEntries((v.variables ?? []).map((d) => [d.name, d])));
                          setNotice(`Loaded v${v.versionNo} into the editor — saving appends a NEW version (history never rewrites).`);
                        }}
                      >
                        Load into editor
                      </button>
                      )}
                    </td>
                  </tr>
                  {openVersion === v.versionNo ? (
                    <tr>
                      <td colSpan={4}>
                        <pre className="k-mono gap-prm-version-body" data-testid={`version-body-${v.versionNo}`}>{v.body}</pre>
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function PromptBuilderScreen() {
  return (
    <Suspense fallback={<div className="container"><p className="k-muted">Loading…</p></div>}>
      <BuilderInner />
    </Suspense>
  );
}

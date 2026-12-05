"use client";

/**
 * WP2a — Prompt Library (wireframe: prompt-lib screen). Browse, search,
 * filter, preview, create, archive. The server's single access predicate is
 * the authority (scope slugs + classification rank); everything here is
 * convenience — options are greyed for clarity and REFUSED server-side
 * regardless. Full authoring (variables grid, versions, test) is WP2b's
 * Prompt Builder.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  deletePromptTemplate,
  importPromptTemplates,
  listPrompts,
  restorePromptTemplate,
  type PromptImportItem,
  type PromptListResponse,
  type PromptTemplateRecord
} from "@/lib/api/promptClient";
import { clearanceChipClass } from "@/lib/chips";
import { promptCopyDraftFromRecord, savePromptCopyDraft } from "@/lib/prompts/copyDraft";
import { SCOPE_LABEL, promptAudience } from "@/lib/prompts/scope";
import { useOptionalAuth } from "@/components/providers/AuthSessionProvider";
import { lc, useTerms } from "@/lib/terms";

// The built-in categories; PRM-19 adds any other category found on a prompt
// (imports accept any category), so an imported one can be filtered on.
const CATEGORIES = ["Summarisation", "Analysis", "Drafting", "Review"];

type ScopeFilter = "all" | "system" | "org" | "mine" | "archived";

export function PromptLibraryScreen() {
  const w = useTerms();
  const router = useRouter();
  const meId = useOptionalAuth()?.me?.id ?? null;
  const [data, setData] = useState<PromptListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<PromptTemplateRecord | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<PromptTemplateRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const [importItems, setImportItems] = useState<PromptImportItem[]>([]);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const archivedView = scopeFilter === "archived";

  // PRM-19: one fetch of everything the caller may see (search applied on the
  // server); scope and category narrow it here, so every scope button can
  // carry a count and the category list can include imported categories.
  const load = useCallback(async () => {
    try {
      const response = await listPrompts({
        scope: "all",
        search: search || undefined,
        archived: archivedView || undefined
      });
      setData(response);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Failed to load prompts.");
    }
  }, [search, archivedView]);

  useEffect(() => {
    load();
  }, [load]);

  const allPrompts = useMemo(() => data?.prompts ?? [], [data]);
  const categories = useMemo(() => {
    const found = new Set(CATEGORIES);
    for (const p of allPrompts) if (p.category) found.add(p.category);
    return [...CATEGORIES, ...[...found].filter((c) => !CATEGORIES.includes(c)).sort((a, b) => a.localeCompare(b))];
  }, [allPrompts]);
  const inCategory = useMemo(
    () => (category ? allPrompts.filter((p) => (p.category ?? "") === category) : allPrompts),
    [allPrompts, category]
  );
  // "Created by me" is the server's `mine`: prompts you own, whatever scope.
  const isMine = useCallback(
    (p: PromptTemplateRecord) => meId !== null && p.createdById === meId,
    [meId]
  );
  const counts = useMemo(
    () => ({
      all: inCategory.length,
      system: inCategory.filter((p) => p.scope === "system").length,
      org: inCategory.filter((p) => p.scope === "org").length,
      mine: inCategory.filter(isMine).length
    }),
    [inCategory, isMine]
  );
  const shown = useMemo(() => {
    if (scopeFilter === "system" || scopeFilter === "org") {
      return inCategory.filter((p) => p.scope === scopeFilter);
    }
    if (scopeFilter === "mine") return inCategory.filter(isMine);
    return inCategory;
  }, [inCategory, scopeFilter, isMine]);

  const canCreate =
    data?.can.create_personal || data?.can.create_org || data?.can.create_system;

  function copyAsNew(prompt: PromptTemplateRecord) {
    savePromptCopyDraft(promptCopyDraftFromRecord(prompt));
    router.push("/prompts/builder?copy=1");
  }

  // PRM-07: run a prompt from here — the chat opens its picker on this prompt.
  function openInChat(prompt: PromptTemplateRecord) {
    router.push(`/chat?prompt=${encodeURIComponent(prompt.id)}`);
  }

  async function runImport(file: File | null) {
    if (!file) return;
    setImporting(true);
    setImportSummary(null);
    setImportItems([]);
    setError(null);
    try {
      const text = await file.text();
      const payload = JSON.parse(text) as { prompts?: unknown[] };
      if (!Array.isArray(payload.prompts)) {
        throw new Error("JSON must include a top-level prompts array.");
      }
      // PRM-03: the checkbox decides, not a key buried in the file.
      const summary = await importPromptTemplates({
        prompts: payload.prompts,
        overwrite: replaceExisting
      });
      setImportSummary(
        `Imported: ${summary.created} created, ${summary.updated} replaced, ${summary.skipped} skipped (same name already exists).`
      );
      setImportItems(summary.items ?? []);
      if (summary.errors.length > 0) {
        setError(summary.errors.map((entry) => `${entry.name ?? "item"}: ${entry.error}`).join(" "));
      }
      await load();
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Import failed.");
    } finally {
      setImporting(false);
    }
  }

  async function runDelete(prompt: PromptTemplateRecord) {
    setBusy(true);
    setError(null);
    try {
      await deletePromptTemplate(prompt.id);
      setNotice(`Prompt "${prompt.name}" archived. It can be restored from Archived.`);
      setConfirmDelete(null);
      await load();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Archive failed.");
    } finally {
      setBusy(false);
    }
  }

  async function runRestore(prompt: PromptTemplateRecord) {
    setBusy(true);
    setError(null);
    try {
      await restorePromptTemplate(prompt.id);
      setNotice(`Prompt "${prompt.name}" restored.`);
      await load();
    } catch (restoreError) {
      setError(restoreError instanceof Error ? restoreError.message : "Restore failed.");
    } finally {
      setBusy(false);
    }
  }

  const scopeButtons: [ScopeFilter, string, number | null][] = [
    ["all", "All", counts.all],
    ["system", SCOPE_LABEL.system, counts.system],
    ["org", SCOPE_LABEL.org, counts.org],
    // PRM-19: this is "prompts you own", which includes org prompts you
    // wrote — "Personal" on the chip said otherwise.
    ["mine", "👤 Created by me", meId ? counts.mine : null]
  ];

  return (
    <div className="container k-os-app" style={{ maxWidth: 1100 }}>
      <div className="k-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 320px", minWidth: 0 }}>
            <h1 className="k-page-title">Prompt Library</h1>
            <p className="k-muted">
              Browse, search, and use prompt templates. Prompts carry a{" "}
              {lc(w.sens)}: you only see the ones {w.youCanSee}. Never paste
              material more sensitive than a prompt&apos;s level into its body.
            </p>
          </div>
          {canCreate ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", flexShrink: 0, alignItems: "flex-start" }}>
              <button
                type="button"
                className="k-btn"
                onClick={() => {
                  setUploadOpen(true);
                  setImportSummary(null);
                }}
              >
                Upload
              </button>
              <Link href="/prompts/builder" className="k-btn k-btn-primary">
                + New Prompt
              </Link>
            </div>
          ) : null}
        </div>

        {error ? <p className="k-chip k-chip-red">{error}</p> : null}
        {notice ? <p className="k-muted">{notice}</p> : null}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", margin: "10px 0" }}>
          {scopeButtons.map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              className={`k-btn k-btn-sm ${scopeFilter === value ? "k-btn-primary" : ""}`}
              onClick={() => setScopeFilter(value)}
            >
              {label}
              {count !== null && !archivedView ? ` (${count})` : ""}
            </button>
          ))}
          {/* PRM-06: archived prompts the caller could restore. */}
          {canCreate || archivedView ? (
            <button
              type="button"
              className={`k-btn k-btn-sm ${archivedView ? "k-btn-primary" : ""}`}
              onClick={() => setScopeFilter(archivedView ? "all" : "archived")}
            >
              🗄 Archived
            </button>
          ) : null}
          <select
            className="k-input"
            style={{ width: 180 }}
            aria-label="Category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <input
            className="k-input"
            style={{ flex: 1, minWidth: 200 }}
            placeholder="Search prompts…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {archivedView ? (
          <p className="k-muted gap-prm-hint">
            Archived prompts are hidden from the Library and the chat picker. Their
            version history is kept. Restore puts a prompt back for everyone who could see it before.
          </p>
        ) : null}

        {!data ? (
          <p className="k-muted">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="k-muted">
            {archivedView
              ? "No archived prompts."
              : `No prompts match. ${canCreate ? "Create the first one with + New Prompt." : ""}`}
          </p>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {shown.map((prompt) => (
              <div key={prompt.id} className="k-os-app-item">
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 260, flex: 1 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <strong>{prompt.name}</strong>
                      <span className="k-chip k-chip-slate">{SCOPE_LABEL[prompt.scope]}</span>
                      <span
                        className={`k-chip ${clearanceChipClass(prompt.classification.rank)}`}
                        title={`${w.sens}: ${prompt.classification.display_label}`}
                      >
                        {prompt.classification.display_label}
                      </span>
                      {prompt.category ? <span className="k-chip k-chip-slate">{prompt.category}</span> : null}
                      {prompt.packLabel ? <span className="k-chip k-chip-slate">{prompt.packLabel}</span> : null}
                    </div>
                    <p className="k-muted" style={{ margin: "6px 0" }}>
                      {prompt.description ?? "No description"}
                    </p>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {prompt.tokenKeys.map((token) => (
                        <span key={token} className="k-chip k-chip-slate k-mono">{`{${token}}`}</span>
                      ))}
                    </div>
                    {/* PRM-05: what scope + level mean together. */}
                    <p className="k-muted gap-prm-audience" data-testid="prompt-audience">
                      {promptAudience(prompt.scope, prompt.classification, w)}
                    </p>
                    <p className="k-muted" style={{ margin: "6px 0 0", fontSize: 12 }}>
                      {/* PRM-24: the count is across everyone, not yours. */}
                      Used {prompt.usedCount} times by all users
                      {prompt.lastUsedAt ? ` · Last used ${new Date(prompt.lastUsedAt).toLocaleDateString()}` : ""}
                      {" · "}{prompt.createdByLabel}
                      {" · version "}{prompt.versionCount}
                      {prompt.archivedAt ? ` · archived ${new Date(prompt.archivedAt).toLocaleDateString()}` : ""}
                    </p>
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                    {archivedView ? (
                      prompt.isEditable ? (
                        <button
                          className="k-btn k-btn-sm"
                          type="button"
                          disabled={busy}
                          onClick={() => runRestore(prompt)}
                        >
                          Restore
                        </button>
                      ) : null
                    ) : (
                      <>
                        <button className="k-btn k-btn-primary k-btn-sm" type="button" onClick={() => openInChat(prompt)}>
                          Use →
                        </button>
                        <button className="k-btn k-btn-sm" type="button" onClick={() => setPreview(prompt)}>
                          Preview
                        </button>
                        {data.can.create_personal ? (
                          <button
                            className="k-btn k-btn-sm"
                            type="button"
                            onClick={() => copyAsNew(prompt)}
                          >
                            Copy
                          </button>
                        ) : null}
                        {prompt.isEditable ? (
                          <>
                            <Link href={`/prompts/builder?id=${prompt.id}`} className="k-btn k-btn-sm">
                              Edit
                            </Link>
                            <button
                              className="k-btn k-btn-danger k-btn-sm"
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmDelete(prompt)}
                            >
                              Archive
                            </button>
                          </>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {preview ? (
        <div className="overlayBackdrop" onClick={() => setPreview(null)}>
          <div
            className="workspaceModal k-card"
            style={{ maxWidth: 700 }}
            role="dialog"
            aria-label={`Preview ${preview.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="k-heading" style={{ fontSize: 16 }}>{preview.name}</h2>
            <p className="k-muted">
              {SCOPE_LABEL[preview.scope]} · {preview.classification.display_label} · {preview.createdByLabel}
            </p>
            {/* PRM-24: what a user needs before choosing a prompt. */}
            <p style={{ margin: "4px 0" }}>{preview.description ?? <span className="k-muted">No description</span>}</p>
            <p className="k-muted gap-prm-audience">{promptAudience(preview.scope, preview.classification, w)}</p>
            <p className="k-muted gap-prm-hint">
              Version {preview.versionCount}, last changed {new Date(preview.updatedAt).toLocaleString()} · created by {preview.createdByLabel}
            </p>
            <div className="gap-prm-preview-vars" data-testid="preview-variables">
              <span className="k-muted gap-prm-hint">You will fill in: </span>
              {preview.tokenKeys.length ? (
                preview.tokenKeys.map((token) => {
                  const def = preview.variables.find((v) => v.name === token);
                  const optional = def?.required === false;
                  return (
                    <span key={token} className="k-chip k-chip-slate k-mono">
                      {`{${token}}`}{optional ? " (optional)" : ""}
                    </span>
                  );
                })
              ) : (
                <span className="k-muted gap-prm-hint">nothing — this prompt has no variables</span>
              )}
            </div>
            <pre
              className="k-mono"
              style={{ whiteSpace: "pre-wrap", background: "var(--light)", padding: 12, borderRadius: 6, maxHeight: 400, overflow: "auto" }}
            >
              {preview.body}
            </pre>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="k-btn k-btn-primary k-btn-sm" type="button" onClick={() => openInChat(preview)}>
                Use →
              </button>
              {preview.isEditable ? (
                <Link href={`/prompts/builder?id=${preview.id}`} className="k-btn k-btn-sm">
                  Edit
                </Link>
              ) : null}
              {data?.can.create_personal ? (
                <button className="k-btn k-btn-sm" type="button" onClick={() => copyAsNew(preview)}>
                  Copy as new
                </button>
              ) : null}
              <button className="k-btn k-btn-sm" type="button" onClick={() => setPreview(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmDelete ? (
        <div className="overlayBackdrop" onClick={() => setConfirmDelete(null)}>
          <div className="workspaceModal k-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <h2 className="k-heading" style={{ fontSize: 16 }}>Archive prompt?</h2>
            {/* PRM-05 / PRM-06: say who loses it, and that it comes back. */}
            <p className="k-muted" data-testid="archive-confirm-text">
              {confirmDelete.scope === "personal"
                ? <>&quot;{confirmDelete.name}&quot; will be hidden from your Library and chat picker.</>
                : <>&quot;{confirmDelete.name}&quot; ({SCOPE_LABEL[confirmDelete.scope]}) will be hidden <strong>for everyone</strong> who uses it.</>}{" "}
              Its version history is kept, and it can be restored from Archived.
            </p>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="k-btn k-btn-danger"
                type="button"
                disabled={busy}
                onClick={() => runDelete(confirmDelete)}
              >
                Archive
              </button>
              <button className="k-btn" type="button" onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {uploadOpen ? (
        <div className="overlayBackdrop" onClick={() => setUploadOpen(false)}>
          <div className="workspaceModal k-card" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <h2 className="k-heading" style={{ fontSize: 16 }}>Upload prompt JSON</h2>
            <p className="k-muted">
              Import a pack of prompt templates. Gbox2 <code>[square]</code> markers
              become <code>{"{curly}"}</code>. A new prompt without a {lc(w.sens)} in the
              file gets the most sensitive level you hold. Imports are attributed
              to you (owner names in the file are ignored).
            </p>
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "8px 0" }}>
              <input
                type="checkbox"
                checked={replaceExisting}
                disabled={importing}
                onChange={(e) => setReplaceExisting(e.target.checked)}
              />
              <span>
                Replace prompts with the same name
                <span className="k-muted" style={{ display: "block", fontSize: 12 }}>
                  Overwrites the text, description and tags of any prompt you can edit that has the same name
                  and scope — including edits colleagues have made since. Its classification is kept unless the
                  file sets one. Left unticked, those items are skipped.
                </span>
              </span>
            </label>
            <p style={{ margin: "8px 0" }}>
              <a href="/prompt-library.sample.json" download>
                Download JSON template
              </a>
            </p>
            <input
              type="file"
              accept=".json,application/json"
              disabled={importing}
              onChange={(event) => {
                void runImport(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
            />
            {importSummary ? <p className="k-muted">{importSummary}</p> : null}
            {importItems.length ? (
              <ul className="k-muted" data-testid="import-items" style={{ maxHeight: 180, overflow: "auto", fontSize: 12 }}>
                {importItems.map((item) => (
                  <li key={item.index}>
                    {item.name ?? `Item ${item.index + 1}`}: {item.result}
                    {item.error ? ` — ${item.error}` : ""}
                  </li>
                ))}
              </ul>
            ) : null}
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button className="k-btn" type="button" onClick={() => setUploadOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

    </div>
  );
}

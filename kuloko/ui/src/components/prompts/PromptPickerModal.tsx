"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  listPrompts,
  recordPromptUse,
  type PromptScope,
  type PromptTemplateRecord,
  type PromptVariableDef
} from "@/lib/api/promptClient";
import { SCOPE_LABEL } from "@/lib/prompts/scope";
import {
  chunkPromptTemplate,
  extractPromptTokens,
  renderPromptTemplate
} from "@/lib/prompts/template";
import { useDirtyState } from "@/lib/useDirtyState";
import { UnsavedBadge } from "@/components/ui/UnsavedBadge";

// WP-UX2.1a (β) — sites 5 and 6 share this wording. Nothing here is "saved",
// so the generic leave-without-saving line would be a lie; the mechanism is
// the same, only the noun changes.
const DISCARD_FILLED_VALUES =
  "You have filled in this prompt's variables. Switching prompts clears them. Continue?";
// PRM-20: unticking "unlock" throws the free-text edits away.
const DISCARD_UNLOCKED_EDITS =
  "Turn text editing off? Your edits to the text will be replaced by the template.";

function PromptRepresentation(props: {
  text: string;
  values?: Record<string, string>;
}) {
  // chunkPromptTemplate is the same tokenizer renderPromptTemplate uses, so
  // the highlighted preview can never disagree with the applied text (P3).
  const chunks = chunkPromptTemplate(props.text);

  return (
    <div className="promptPreview" aria-label="Prompt representation">
      {chunks.length === 0 ? (
        <span />
      ) : (
        chunks.map((chunk, index) => {
          if (chunk.type === "text") {
            return <span key={`text-${index}`}>{chunk.value}</span>;
          }
          const value = props.values?.[chunk.key];
          return value && value.trim().length > 0 ? (
            <span key={`token-${index}`}>{value}</span>
          ) : (
            <span key={`token-${index}`} className="promptVariableMarker">
              {"{"}
              {chunk.raw}
              {"}"}
            </span>
          );
        })
      )}
    </div>
  );
}

export function PromptPickerModal(props: {
  open: boolean;
  onClose: () => void;
  onApply: (promptText: string) => void;
  // PRM-07: open on this prompt (Library "Use →").
  initialPromptId?: string | null;
  // PRM-20: what is already in the composer — applying replaces it.
  composerText?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prompts, setPrompts] = useState<PromptTemplateRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedTag, setSelectedTag] = useState<string>("all");
  // PRM-21: the same scopes, with the same labels, as the Library.
  const [scopeFilter, setScopeFilter] = useState<"all" | PromptScope>("all");
  const [canCreatePersonal, setCanCreatePersonal] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [unlockText, setUnlockText] = useState(false);
  const [editedText, setEditedText] = useState("");

  // WP-UX2.1a (β) — sites 5 and 6 of six. The "work" in this modal is the
  // filled-in variable values and any unlocked/edited text; there is no save,
  // so `dirty` means "the user has typed something they would lose".
  // `editedText` counts ONLY while the text is unlocked. When it is locked it
  // is derived state — an effect below keeps it mirroring the rendered
  // template — so including it unconditionally would mark the modal dirty the
  // instant a prompt was selected, and then every close would prompt with
  // nothing to lose. That is the false-positive that gets a warning ignored.
  const { dirty, resetBaseline, confirmDiscard, dirtyRef } = useDirtyState({
    values, unlockText, editedText: unlockText ? editedText : null
  });

  const selectedPrompt = useMemo(
    () => prompts.find((prompt) => prompt.id === selectedId) ?? null,
    [prompts, selectedId]
  );
  const tokens = useMemo(
    () => extractPromptTokens(selectedPrompt?.body ?? ""),
    [selectedPrompt?.body]
  );
  // Fill-in form rows: the body's tokens, typed by the stored variable
  // definitions (Builder WP2b). Same default as the Builder grid: an
  // undeclared token is a required text field.
  const variableRows = useMemo(() => {
    const defs = new Map(
      (selectedPrompt?.variables ?? []).map((def) => [def.name, def])
    );
    return tokens.map((token) => ({
      token,
      def:
        defs.get(token.key) ??
        ({ name: token.key, type: "text", required: true } as PromptVariableDef)
    }));
  }, [tokens, selectedPrompt?.variables]);
  const missingRequired = useMemo(
    () =>
      variableRows
        .filter((row) => row.def.required !== false)
        .filter((row) => !(values[row.token.key] ?? "").trim())
        .map((row) => row.token.placeholder),
    [variableRows, values]
  );

  const renderedText = useMemo(() => {
    if (!selectedPrompt) return "";
    return renderPromptTemplate(selectedPrompt.body, values);
  }, [selectedPrompt, values]);
  const availableTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const prompt of prompts) {
      for (const tag of prompt.tags) {
        tagSet.add(tag);
      }
    }
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [prompts]);
  const filteredPrompts = useMemo(() => {
    const query = search.trim().toLowerCase();
    return prompts.filter((prompt) => {
      if (scopeFilter !== "all" && prompt.scope !== scopeFilter) return false;
      const matchesTag = selectedTag === "all" || prompt.tags.includes(selectedTag);
      if (!matchesTag) return false;
      if (!query) return true;
      const haystack = [
        prompt.name,
        prompt.description ?? "",
        prompt.tags.join(" "),
        prompt.createdByLabel
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [prompts, search, selectedTag, scopeFilter]);

  useEffect(() => {
    if (!props.open) return;
    if (!selectedId && filteredPrompts.length > 0) {
      setSelectedId(filteredPrompts[0].id);
      return;
    }
    if (selectedId && !filteredPrompts.some((prompt) => prompt.id === selectedId)) {
      // WP-UX2.1a (β) — site 5. Typing in the search box narrows the list; if
      // that filtered out the prompt the user is part-way through filling in,
      // this quietly re-selected prompts[0] and the next effect wiped their
      // values. Keep the selection when there is work to lose — the list
      // filtering is a view concern and must not destroy input. `dirtyRef`,
      // not `dirty`: this must not re-run on every keystroke.
      if (dirtyRef.current) return;
      setSelectedId(filteredPrompts[0]?.id ?? null);
    }
  }, [props.open, filteredPrompts, selectedId, dirtyRef]);

  useEffect(() => {
    if (!props.open) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const response = await listPrompts({ scope: "all" });
        if (cancelled) return;
        setPrompts(response.prompts);
        setCanCreatePersonal(Boolean(response.can?.create_personal));
        const wanted = props.initialPromptId
          ? response.prompts.find((prompt) => prompt.id === props.initialPromptId)
          : undefined;
        setSelectedId(wanted?.id ?? response.prompts[0]?.id ?? null);
      } catch (loadError) {
        if (cancelled) return;
        setError(loadError instanceof Error ? loadError.message : "Failed to load prompts.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
    // WP-UX2.1a (β) — site 5, the root cause. `search` was in this dependency
    // array, so EVERY keystroke refetched the whole prompt list and reset the
    // selection to prompts[0], which the effect below then used to wipe the
    // user's filled-in values. The fetch does not use `search` at all —
    // listPrompts({ scope: "all" }) is unfiltered and the narrowing happens
    // client-side in `filteredPrompts`. Removing it fixes the discard and
    // stops a request per keystroke. Do not put it back.
    // (PRM-07: initialPromptId is read once per open, on purpose.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open]);

  // WP-UX2.1a (β) — site 6. Unchanged in what it does: a genuine change of
  // selected prompt clears the fill-in form, because the values belong to the
  // prompt that is no longer selected. What changed is that reaching here is
  // now always either a load or a CONFIRMED user action — sites 5 and 6 above
  // stopped the selection moving on its own. The baseline is re-captured so
  // the freshly cleared form reads as clean rather than as unsaved work.
  useEffect(() => {
    setValues({});
    setUnlockText(false);
    setEditedText("");
    resetBaseline({ values: {}, unlockText: false, editedText: null });
  }, [selectedPrompt?.id, resetBaseline]);

  function setTokenValue(key: string, nextValue: string) {
    setValues((prev) => {
      const next = { ...prev };
      if (nextValue.trim().length === 0) {
        delete next[key];
      } else {
        next[key] = nextValue;
      }
      return next;
    });
  }

  function renderPromptTags(prompt: PromptTemplateRecord) {
    const MAX_VISIBLE_TAGS = 3;
    const visible = prompt.tags.slice(0, MAX_VISIBLE_TAGS);
    const overflow = prompt.tags.length - visible.length;
    const overflowText = overflow > 0 ? prompt.tags.slice(MAX_VISIBLE_TAGS).join(", ") : "";
    return (
      <div className="promptPickerTags" aria-label="Prompt tags">
        {visible.map((tag) => (
          <span key={`${prompt.id}-tag-${tag}`} className="promptPickerTag">
            {tag}
          </span>
        ))}
        {overflow > 0 ? (
          <span className="promptPickerTag promptPickerTagOverflow" title={overflowText}>
            (+{overflow})
          </span>
        ) : null}
      </div>
    );
  }

  useEffect(() => {
    if (!unlockText) {
      setEditedText(renderedText);
    }
  }, [renderedText, unlockText]);

  // PRM-20: with text unlocked the required-field check is off, so at least
  // name what is still unfilled before it goes to the model.
  const unfilledWhenUnlocked = unlockText
    ? Array.from(new Set(extractPromptTokens(editedText).map((t) => `{${t.placeholder}}`)))
    : [];
  const replacing = Boolean(props.composerText && props.composerText.trim());

  if (!props.open) return null;

  // WP-UX2.1a (β): "close" is one of the three destructive routes β names
  // (cancel, close, navigate away). Backdrop click, ✕ and Cancel all go
  // through the one guard rather than each growing its own.
  const closeGuarded = () => {
    if (confirmDiscard(DISCARD_FILLED_VALUES)) props.onClose();
  };

  return (
    <div className="overlayBackdrop" onClick={closeGuarded}>
      <div className="workspaceModal promptPickerModal" onClick={(event) => event.stopPropagation()}>
        <div className="workspaceModalHeader">
          <h3>Choose a prompt</h3>
          <UnsavedBadge dirty={dirty} />{/* WP-UX2.1a (β): indicator half */}
          <button type="button" onClick={closeGuarded}>
            ✕
          </button>
        </div>

        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search prompts"
        />
        <select
          value={selectedTag}
          onChange={(event) => setSelectedTag(event.target.value)}
          className="promptTagFilter"
        >
          <option value="all">All tags</option>
          {availableTags.map((tag) => (
            <option key={`tag-filter-${tag}`} value={tag}>
              {tag}
            </option>
          ))}
        </select>
        <div className="gap-prm-scope-chips" role="group" aria-label="Scope">
          {(["all", "system", "org", "personal"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={scopeFilter === value}
              className={`gap-prm-scope-chip ${scopeFilter === value ? "active" : ""}`}
              onClick={() => setScopeFilter(value)}
            >
              {value === "all" ? "All" : SCOPE_LABEL[value]}
            </button>
          ))}
        </div>

        <div className="promptPickerLayout">
          <div className="promptPickerList">
            {loading ? <p className="mutedText smallText">Loading prompts...</p> : null}
            {error ? <p className="errorText">{error}</p> : null}
            {!loading && !error && filteredPrompts.length === 0 ? (
              prompts.length > 0 ? (
                <p className="mutedText smallText">No prompts match.</p>
              ) : canCreatePersonal ? (
                // PRM-21: give a next step instead of a dead end.
                <p className="mutedText smallText">
                  No prompts yet — <Link href="/prompts">create one in Prompt Library →</Link>
                </p>
              ) : (
                <p className="mutedText smallText">No prompts available.</p>
              )
            ) : null}
            {filteredPrompts.map((prompt) => (
              <button
                key={prompt.id}
                type="button"
                className={`promptPickerItem ${selectedId === prompt.id ? "active" : ""}`}
                // WP-UX2.1a (β) — site 6's destructive route: changing prompt
                // clears whatever has been filled in for this one.
                onClick={() => {
                  if (prompt.id === selectedId) return;
                  if (!confirmDiscard(DISCARD_FILLED_VALUES)) return;
                  setSelectedId(prompt.id);
                }}
              >
                <strong>{prompt.name}</strong>
                <span className="smallText mutedText">{prompt.description ?? "No description"}</span>
                {renderPromptTags(prompt)}
                <span className="smallText mutedText">
                  {SCOPE_LABEL[prompt.scope]} · {prompt.classification.display_label} · {prompt.createdByLabel}
                </span>
              </button>
            ))}
          </div>

          <div className="promptPickerEditor">
            {!selectedPrompt ? (
              <p className="mutedText">Select a prompt to continue.</p>
            ) : (
              <>
                <h4 style={{ margin: "0 0 8px" }}>{selectedPrompt.name}</h4>
                <label className="promptUnlockToggle">
                  <input
                    type="checkbox"
                    checked={unlockText}
                    onChange={(event) => {
                      const next = event.target.checked;
                      // PRM-20: unticking used to drop the edits silently.
                      if (!next && editedText !== renderedText && !window.confirm(DISCARD_UNLOCKED_EDITS)) {
                        return;
                      }
                      setUnlockText(next);
                      if (next) {
                        setEditedText(renderedText);
                      }
                    }}
                  />
                  Unlock template text editing
                </label>

                {unlockText ? (
                  <>
                    <PromptRepresentation text={editedText} values={values} />
                    <textarea
                      className="promptBodyArea"
                      value={editedText}
                      onChange={(event) => setEditedText(event.target.value)}
                    />
                  </>
                ) : (
                  <>
                    <PromptRepresentation text={selectedPrompt.body} values={values} />
                    {variableRows.length > 0 ? (
                      <div className="promptTokenInputs">
                        {variableRows.map(({ token, def }) => (
                          <div key={`${selectedPrompt.id}-${token.key}`}>
                            <label className="label">
                              {token.placeholder}
                              {def.required !== false ? " *" : ""}
                            </label>
                            {def.type === "select" ? (
                              <select
                                value={values[token.key] ?? ""}
                                onChange={(event) => setTokenValue(token.key, event.target.value)}
                              >
                                <option value="">Select {token.placeholder}…</option>
                                {(def.options ?? []).map((option) => (
                                  <option key={`${token.key}-${option}`} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type={def.type === "date" ? "date" : "text"}
                                value={values[token.key] ?? ""}
                                onChange={(event) => setTokenValue(token.key, event.target.value)}
                                placeholder={`Enter ${token.placeholder}`}
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mutedText smallText">This prompt has no variable fields.</p>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>

        <div className="adminModalActions">
          {selectedPrompt && !unlockText && missingRequired.length > 0 ? (
            <span className="mutedText smallText">
              Required: {missingRequired.join(", ")}
            </span>
          ) : null}
          {selectedPrompt && unfilledWhenUnlocked.length > 0 ? (
            <span className="gap-prm-warn smallText" data-testid="picker-unfilled">
              Unfilled: {unfilledWhenUnlocked.join(", ")}
            </span>
          ) : null}
          {selectedPrompt && replacing ? (
            <span className="mutedText smallText">This replaces what you have typed in the message box.</span>
          ) : null}
          <button type="button" onClick={closeGuarded}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!selectedPrompt || (!unlockText && missingRequired.length > 0)}
            onClick={() => {
              if (!selectedPrompt) return;
              const text = unlockText ? editedText : renderedText;
              // P5 bookkeeping only (used_count/last_used_at) — grants
              // nothing and must never block applying the text; the query
              // itself is gated and audited at /api/query.
              recordPromptUse(selectedPrompt.id).catch(() => {});
              props.onApply(text);
              props.onClose();
            }}
          >
            {replacing ? "Replace message with prompt" : "Apply to Chat"}
          </button>
        </div>
      </div>
    </div>
  );
}

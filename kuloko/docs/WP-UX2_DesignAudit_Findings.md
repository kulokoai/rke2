# WP-UX2 — Frontend design audit: findings

**Status:** complete — **evaluate only, zero code changes.**
**Branch:** `phase1b-value` · on top of `9a5ca34` · local commit only, not pushed.
**Method:** `/frontend-design-audit:evaluate` (mistyhx, MIT) — heuristic inspection of source against
15 usability principles, severity 0–4. No auto-fix mode was run; `:improve` and `:quick` were never
invoked, and the full `/frontend-design-audit` (which implements) was never invoked.
**Audited:** local source only. The tool's live-website mode was not used (§8.4) — no URL was fetched,
`query.rag.local` was never touched.

### How to read this report

Findings are rated 0–4 (**4** = users cannot complete the task or will make serious errors;
**1** = cosmetic). Each names the usability principle it violates, a file and line, the concrete user
impact, and a specific fix. Nothing here has been implemented. Triage table at the end.

Two sections are deliberately separated from the main findings:
**Escalated — security-sensitive** (§3-γ: touches a protected surface, Mub decides) and
**Rejected — dependency** (§3-ε: would need an external fetch or a new package).

---

## 1. Deliberate-by-design register (§3-δ)

These eight behaviours were given to the audit **up front as correct**. Each is an anti-oracle: the
absence of feedback *is* the security property. **None of them appears as a finding below**, and none
should ever be "fixed" by a usability pass.

| # | Behaviour | Why it is correct |
|---|---|---|
| 1 | **No feedback at all** when an upload inherits a compartment the actor cannot see | UX1-γ (`f373bc5`). A cue — any cue — makes upload a filename-probe oracle. Byte-identical to a fresh upload is the requirement. |
| 2 | The compartment picker **omits compartments without explanation** | C2-β. "Some options are hidden" would itself be the leak. |
| 3 | The register **never says "N documents hidden from you"** | C2.1: absence only. A count is a covert channel. |
| 4 | **Identical, unhelpful 404s** on purge / provenance / download refusals | WP1a-5, C6.1, C6.2. A distinguishable refusal *is* the oracle. |
| 5 | **Deploy is visible but disabled**, stating "execution not yet available" | W1's honest stub. Hiding it or faking success are both worse. |
| 6 | **"No extractable text — this document won't be searchable"** | UX1-β locked wording. Must never be reworded, and specifically must never read "failed". |
| 7 | **"No compartment change"** as the upload default | UX1-δ — deliberately not "None". |
| 8 | **No contextual help explaining compartments** near any compartment control | Explaining the model to someone outside it is an oracle by another route. |

A heuristic audit reads items 1–4 as *Visibility of System Status: no feedback on action* and item 8 as
*Help and Documentation: no contextual help*. They were excluded by instruction, not by oversight.

---

## 2. What was skipped, and why

### 2.1 Not audited — security-sensitive (§3-β, hard exclusion)

| Path | Verified present | Why excluded |
|---|---|---|
| `ui/src/components/upload/UploadCue.tsx` | yes | UX1-γ: absence of a cue **is** the security property |
| `ui/src/components/upload/IngestPanel.tsx` (1186 lines) | yes | Compartment picker + terminal-state wording, both locked. Also now the sole home of the purge / release / provenance refusal UI |
| `ui/src/components/ui/CompartmentChip.tsx` | yes | C2-β: "any compartment picker or chip" |
| `ui/src/lib/api/controlPlane.ts` | yes | UX1-ε: the single 401 interceptor |
| `ui/src/lib/api/queryStreamClient.ts` | yes | UX1-ε |
| `ui/src/lib/api/documentsClient.ts` | yes | **Added to the exclusion list.** Not named in §3-β, but D4 refusal indistinguishability for `documents.*` is enforced here |

Two §3-β entries were **categorical** and needed resolving against the current tree:

- **"The document register's filtering / empty states"** — there is no register component any more.
  `ui/src/app/documents/page.tsx` is 12 lines and renders `IngestPanel` alone; its own comment records
  that the SQLite-backed UploadShell + document state board was retired in WP6. This row collapses
  entirely into the already-excluded `IngestPanel.tsx`. Nothing additional was excluded.
- **"Any compartment picker or chip"** — resolves to `CompartmentChip.tsx` (whole file), the picker
  inside `IngestPanel.tsx`, and **two regions inside otherwise in-scope files**: the compartment
  `<select>` in `WorkflowBuilderScreen.tsx:797-818` and the source-drawer compartment chip in
  `KulokoChatShell.tsx:390`. Those two files were audited for layout, typography, focus and keyboard
  only; nothing is reported about the presence, wording, or omissions of their compartment controls.
  One mechanical accessibility defect found inside that boundary is **escalated**, not reported (§7.1).

### 2.2 Audited presentation-only

`ui/src/components/admin/CompartmentsScreen.tsx` (522 lines) is named in neither list. §3-β's IN row
says "users, groups, audit views"; compartments is absent. It was audited for **layout, label
association, focus and contrast only**; every string and every list-omission behaviour in it was
treated as locked. It contributes no findings of its own — only additional locations for systemic
findings already raised elsewhere (F5 placeholder labels, F8 chip-as-error, F16 button vocabulary,
F21 opacity-as-state, F23 native `title`, F24 `window.confirm`).

### 2.3 A scope note worth Mub's attention

§3-β points "Query workspace presentation" at `ui/src/components/query/**`. **That tree is not mounted
by any route.** `app/page.tsx` renders `components/chat/KulokoChatShell.tsx`. The live query surface is
the chat shell, which was audited in full under §3-β's global row. `components/query/**` was audited
too, and its orphan status is itself a finding (F26).

### 2.4 Known defect, noted not fixed (§5)

**W1 finding 6 — Condition branch edges.** Re-found as expected: `EdgeConfigPanel`
(`WorkflowBuilderScreen.tsx:837-839`) derives its branch options from `sourceNode.config.branches`, so
the labelled-edge round trip behaves as already documented. Left alone per §5.

---

## 3. Summary

| Severity | Count |
|---|---|
| 4 — Catastrophe | 1 |
| 3 — Major | 17 |
| 2 — Minor | 12 |
| 1 — Cosmetic | 4 |
| **Total findings** | **34** |

Escalated (security-sensitive): **3**. Rejected (dependency): **2**.

**The shape of the result.** Individual work packages are careful — permission gating, trust chips,
honest stubs, "shown once" credential panels, an audited-action vocabulary. What nobody has done is
look across them. Three problems are systemic rather than local:

1. **Keyboard and assistive-technology access was never wired up.** `outline: none` is set on inputs
   and no replacement focus style exists outside the shadcn `Button`. `onKeyDown` appears exactly
   once in the entire UI. `Escape` is handled exactly once. `aria-current` appears zero times.
2. **Three button-and-card vocabularies are live simultaneously** — legacy `.card`/`:where(button)`,
   shadcn `ui-button`, and the new `k-*` theme — and they collide visibly, most sharply where a bare
   `.k-btn` renders as a solid black button next to an identically-classed `<Link>` that renders as
   invisible borderless text.
3. **Unsaved work is discarded silently in six places.** Every builder and editor in the app loses
   state on navigation or selection change with no dirty check and no confirmation.

### Quick wins

1. **F1 — Restore focus indicators** (Severity 4). One CSS block covering `.k-btn`, `.k-input`,
   `.k-select`, `.k-login-input`, and the hand-rolled controls. Highest impact-per-line in the report.
2. **F4 — Escape + focus trap for overlays** (3). `AboutModal.tsx:17-28` already does `role="dialog"`
   + `aria-modal` + `aria-labelledby` correctly — the template exists in-repo, it just was not applied
   to the other four.
3. **F7 — Delete the `kubectl` / `git pull` instructions** from the dashboard failure text (3). They
   tell a records officer to run K3s commands against infrastructure this appliance does not have.
4. **F15 — Fix the dead guard** that makes "Save changes" claim success while writing nothing (3).
5. **F14 — Copy button on the one-time temp password and the TOTP secret** (3).

---

## 4. Findings

### [Severity 4] F1 — Focus is invisible almost everywhere, and `outline: none` removes the browser default

- **Principle:** 13 Accessibility; 11 Affordances and Signifiers; 14 Perceptibility
- **Location:** `ui/src/styles/kuloko-theme.css:226-230` and `:314-318`;
  `ui/src/app/globals.css:521`; absence of any `:focus-visible` rule in either stylesheet
- **Issue:** The only focus styling in the entire application is
  `focus-visible:ring-1 focus-visible:ring-ring` inside the shadcn `Button` variants
  (`components/ui/button.tsx:10`), `tabs.tsx:32`, and `badge.tsx:7`. `globals.css` (2396 lines)
  contains **no `:focus` or `:focus-visible` rule at all**. `kuloko-theme.css` has two, and both only
  shift `border-color` — a colour change on a 1px border that is invisible next to the unfocused
  state. Worse, three rules explicitly set `outline: none` (`globals.css:521` on the chat composer
  textarea, `kuloko-theme.css:226` on `.k-input`/`.k-select`, `:314` on `.k-login-input`), actively
  deleting the browser's own ring. Everything hand-rolled has nothing: `.k-btn` and all its variants,
  `.historyItem`, `.historyItemLabel`, `.historyRename`, `.appNavButton`, `.profileButton`,
  `.railIconButton`, `.newChatButton`, `.promptPickerItem`, `.documentsChip`, `.modelMenuItem`,
  `.carouselNav`, `.carouselDot`, `.lightboxClose`, `.k-wf-palette-node`, `.k-wf-node`, and the
  inline-styled group buttons at `GroupsScreen.tsx:284-311`.
- **User impact:** A keyboard user tabbing through any screen cannot see where they are. On the login
  form the caret is the only clue; on the sidebar, the admin tables, and the workflow palette there is
  no clue at all — you press Tab an unknown number of times and press Enter to find out what you
  activated. On this product that includes "Deactivate user", "Delete group", "Delete workflow", and
  "Remove model". For a police/airport/health-authority buyer this is also a procurement problem:
  WCAG 2.1 SC 2.4.7 (Focus Visible) is a flat fail app-wide, and EN 301 549 references it.
- **Fix:** Add one block to `kuloko-theme.css` (it loads after `globals.css`, so equal-specificity
  rules there win):
  ```css
  :focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
  .k-input:focus-visible, .k-select:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; border-color: var(--blue); }
  .k-login-input:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
  ```
  Then remove the three `outline: none` declarations rather than overriding them. Use `:focus-visible`
  (not `:focus`) so mouse clicks do not draw rings. On the navy sidebar and navy login screen the ring
  must be white or `--gold`, not `--blue`, to clear 3:1 against the background.

---

### [Severity 3] F2 — Placed workflow nodes and all edges are pointer-only: keyboard users can add nodes but never configure, connect, or delete them

- **Principle:** 13 Accessibility; 7 Flexibility and Efficiency
- **Location:** `ui/src/components/workflows/WorkflowBuilderScreen.tsx:536-546` (node `<div>`),
  `:551-557` (connect handle), `:485-496` (edge hit path)
- **Issue:** The palette is done correctly — `role="button"`, `tabIndex={0}`, and an Enter/Space
  handler at `:419-427`, with a click-to-place fallback explicitly commented as "also the accessible
  path". But once a node is on the canvas it is a bare `<div>` with `onPointerDown/Move/Up`, no
  `tabIndex`, no `role`, and no keyboard equivalent. Selection — the gate to the whole configuration
  panel — happens only in `onNodePointerDown`. Edges are worse: creating one requires a pointer drag
  from `.k-wf-handle-out` to a target, and selecting one requires clicking a 14px-wide invisible SVG
  stroke.
- **User impact:** A keyboard-only user can place nodes and then do nothing else with them. They
  cannot open the config panel, cannot name a node, cannot set a guardrail threshold, cannot draw a
  single edge, and cannot delete a mistake. The Workflow Builder is unusable without a mouse — not
  degraded, unusable. Same for anyone using switch access or voice control.
- **Fix:** Give `.k-wf-node` `tabIndex={0}` and `role="button"` with
  `aria-label={`${spec.title}: ${n.label || spec.title}`}` and `aria-pressed={selected === n.id}`;
  select on focus or Enter. Add arrow-key nudging (`e.key === "ArrowLeft"` → `updateNode(d, id, {x: n.x - 10})`)
  so position is keyboard-editable. For edges, add a "Connect to…" `<select>` in the node's config
  panel listing every other node by label — that reuses `connect(d, from, to)` unchanged and needs no
  canvas interaction at all. Rated 3 rather than 4 only because mouse users are unaffected.

---

### [Severity 3] F3 — Opening a saved workflow and expanding an audit entry are pointer-only

- **Principle:** 13 Accessibility; 11 Affordances and Signifiers
- **Location:** `ui/src/components/workflows/WorkflowBuilderScreen.tsx:130-141` (`onClick` on five
  separate `<td>`s); `ui/src/components/admin/AuditScreen.tsx:109-114` (`onClick` on `<tr>`)
- **Issue:** In the workflow library, each row's cells carry `onClick={() => onOpen(r.id)}`
  individually, with `cursor: pointer` on the `<tr>`. There is no `<button>`, no `<a>`, no `tabIndex`,
  no `role`. The Delete button is the only keyboard-reachable control in the row — so the only thing a
  keyboard user can do to a saved workflow is destroy it. The audit log has the same shape: the
  expand-to-JSON toggle is an `onClick` on the `<tr>` with no `tabIndex`, no `role="button"`, and no
  `aria-expanded`, so the detail payload is unreachable and its expanded/collapsed state is never
  announced.
- **User impact:** Keyboard and screen-reader users cannot open any existing workflow, and cannot read
  any audit event's detail JSON. In the workflow library the one reachable action is the destructive
  one, which is precisely backwards.
- **Fix:** Wrap the workflow name in a real control and let the row follow it:
  `<td><button type="button" className="k-btn k-btn-ghost" onClick={() => onOpen(r.id)}>{r.name}</button></td>`,
  dropping the per-cell handlers. In `AuditScreen`, make the time cell a `<button>` with
  `aria-expanded={expandedId === item.id}` and `aria-controls` pointing at the detail row's id. Both
  keep the click-anywhere convenience if you leave the row handler in place as an enhancement.

---

### [Severity 3] F4 — Four of five overlays have no Escape key, no focus trap, and no return focus; three have no dialog role

- **Principle:** 3 User Control and Freedom; 13 Accessibility
- **Location:** `ui/src/components/chat/KulokoChatShell.tsx:322-418` (`SourceDrawer`);
  `ui/src/components/prompts/PromptPickerModal.tsx:217-218`;
  `ui/src/components/prompts/PromptLibraryScreen.tsx:218-219` (preview) and `:238-239` (delete confirm)
- **Issue:** `Escape` is handled in exactly one place in the whole UI — the image lightbox
  (`MessageContent.tsx:36-43`). `role="dialog"` appears twice (`AboutModal.tsx:19`,
  `MessageContent.tsx:240`). Nothing anywhere implements a focus trap or returns focus to the trigger
  on close. `SourceDrawer` is the worst case: a `position: fixed`, full-height, z-index 30 panel
  (`globals.css:1115-1126`) with **no backdrop at all**, so there is no click-outside dismissal either
  — the single `✕` button is the only exit, and keyboard focus stays behind it in the message feed
  while the drawer covers the content.
- **User impact:** Users hit Escape to leave a panel — it is the most over-learned gesture in software
  — and nothing happens. Screen-reader users are never told a dialog opened, and continue reading the
  page underneath it. After closing any overlay, keyboard focus is back at the top of the document, so
  the user re-tabs from scratch each time. On the sources drawer, which citation-checking users open
  and close constantly, this repeats on every answer.
- **Fix:** `AboutModal.tsx:17-28` is already the correct template — copy its `role="dialog"`,
  `aria-modal="true"`, `aria-labelledby`, and labelled close button onto the other four. Add one
  shared `useEffect` per overlay: `if (e.key === "Escape") onClose()`. Store
  `document.activeElement` on open and `.focus()` it on close. Give `SourceDrawer` an
  `.overlayBackdrop` sibling so click-outside works there too, consistent with the other three.

---

### [Severity 3] F5 — Placeholders are used as the only label on 30+ inputs, including ones whose placeholder carries the instruction

- **Principle:** 11 Affordances and Signifiers; 13 Accessibility; 6 Recognition Over Recall
- **Location:** `ui/src/components/admin/ModelsScreen.tsx:272-324` (eight fields);
  `ui/src/components/prompts/PromptBuilderScreen.tsx:268-278` and `:293-315`;
  `ui/src/components/profile/ProfileSecurityPanel.tsx:94-114` (three password fields);
  `ui/src/components/admin/UsersScreen.tsx:143-163`;
  `ui/src/components/admin/GroupsScreen.tsx:275-280`;
  `ui/src/components/admin/AuditScreen.tsx:72-78`;
  `ui/src/components/prompts/PromptLibraryScreen.tsx:131-143`;
  `ui/src/components/prompts/PromptPickerModal.tsx:226-242`;
  `ui/src/components/chat/KulokoChatShell.tsx:919-923` and `:999-1003` (the primary composer)
- **Issue:** The pattern is near-universal outside the login form and the workflow config panel — both
  of which do it properly with `<label htmlFor>`. Everywhere else there is no `<label>` and no
  `aria-label`; the placeholder is the label. Two cases are acute. **ModelsScreen's add-a-model form
  puts the operating instruction in the placeholder**: `"Measured VRAM (MB) — leave blank until measured"`,
  `"num_ctx it was measured at"`, `"Context budget (chars) — measured grounded-recall point"`. The
  instruction disappears the instant the field is focused and typed into. And **the chat composer —
  the single most-used input in the product — has no label of any kind**, only
  `placeholder="What would you like to ask?"`.
- **User impact:** Every screen-reader user hears "edit text, blank" for eight consecutive fields on
  the model form and must guess. Sighted users lose the reference as soon as they type, so on a form
  of eight numeric fields they cannot check their own work without clearing a field to see its
  placeholder again — and on this form a wrong `num_ctx` makes a recorded VRAM figure meaningless,
  which is exactly what the screen's own copy warns about. Autofill and voice control also key off
  labels, so neither works.
- **Fix:** Wrap each field in the theme's existing pattern, already used correctly at
  `WorkflowBuilderScreen.tsx:680-691`:
  ```jsx
  <div className="k-input-group">
    <label className="k-input-label" htmlFor="model-vram">Measured VRAM (MB)</label>
    <input id="model-vram" className="k-input" type="number" … />
    <span className="k-muted">Leave blank until measured.</span>
  </div>
  ```
  Move instructions out of `placeholder` into persistent hint text with `aria-describedby`. For the
  composer, `aria-label="Ask a question"` at minimum; a visually-hidden `<label>` is better.

---

### [Severity 3] F6 — Enter does not send in the chat composer, and there is no keyboard path to Send

- **Principle:** 4 Consistency and Standards; 7 Flexibility and Efficiency
- **Location:** `ui/src/components/chat/KulokoChatShell.tsx:918-948` (hero composer) and `:998-1028`
  (bottom composer)
- **Issue:** The composer is a `<textarea>` inside a `<form onSubmit={onSend}>`. A textarea does not
  submit its form on Enter — it inserts a newline. There is no `onKeyDown` handler anywhere in the
  file; in fact `onKeyDown` appears exactly once in the entire UI, in the workflow palette. So sending
  a message requires either a mouse click on Send, or Tab past the LLM selector, the Top-K input, the
  Output selector and the Prompts button to reach it.
- **User impact:** Every user who has used any chat product expects Enter to send. Here it silently
  grows the textarea, so the first attempt produces a multi-line question and no answer. Frequent
  users pay a four-Tab or mouse-reach tax on every single turn — the highest-frequency interaction in
  the product.
- **Fix:** Add to both textareas:
  ```jsx
  onKeyDown={(e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) { e.preventDefault(); onSend(e); }
  }}
  ```
  and note the convention in the placeholder or a `k-muted` hint under the composer
  ("Enter to send · Shift+Enter for a new line"). Keep the Send button — it is the discoverable path.

---

### [Severity 3] F7 — The dashboard failure message tells end users to run `kubectl` and `git pull` against infrastructure this appliance does not have

- **Principle:** 2 Match Between System and Real World; 9 Error Recovery; 8 Aesthetic and Minimalist Design
- **Location:** `ui/src/components/chat/KulokoChatShell.tsx:453-462` and `:468-479`
- **Issue:** Three user-facing failure messages contain developer runbook text:
  `git pull && ./auto/deploy.sh`, `kubectl -n rag logs deploy/node-red --tail=80`,
  `kubectl -n rag logs deploy/ollama --tail=80`, plus "the dashboard flow may not be deployed yet" and
  a bare mention of Node-RED. These render inside the chat transcript, in the same bubble stream as
  answers. Separately from the usability problem, the instructions are **stale**: K3s is disabled on
  this appliance and the production checklist calls for removing it and the `auto/` manifests
  entirely, so a user who follows this text runs a command that cannot work.
- **User impact:** The audience is a police records officer or an airport duty manager. They are shown
  a Kubernetes command, will not run it, and cannot act on the message at all — so the failure reads
  as "the product is broken and blames me". If an operator *does* follow it, they chase a
  non-existent cluster. It also leaks the internal topology (namespace `rag`, deployment names) into a
  transcript that gets exported and printed.
- **Fix:** Replace all three with one plain sentence and a retry affordance:
  "Dashboard generation didn't finish. Try again, or ask for the answer as text instead." Keep the
  operator detail where operators actually look — the audit log and `docker compose logs` — not the
  chat stream. If a diagnostic hint is genuinely wanted in the UI, gate it behind a permission the
  end user does not hold.

---

### [Severity 3] F8 — Errors are rendered inside 11px status chips, are never announced, and are visually identical to success in two places

- **Principle:** 9 Error Recovery; 14 Perceptibility; 4 Consistency and Standards
- **Location:** `k-chip k-chip-red` used for full error sentences at
  `WorkflowBuilderScreen.tsx:119` and `:387`; `PromptLibraryScreen.tsx:110`;
  `PromptBuilderScreen.tsx:263` and `:383`; `AgentStudioScreen.tsx:87`, `:497`, `:436`;
  `UsersScreen.tsx:125`; `AuditScreen.tsx:93`; `ModelsScreen.tsx:162`; `CompartmentsScreen.tsx:278`.
  Success/error collision at `ProfileSecurityPanel.tsx:115-116` and `:154`, and
  `ModelsScreen.tsx:390`. Chip geometry: `kuloko-theme.css:132-141`
- **Issue:** `.k-chip` is an 11px pill — `border-radius: 20px`, `padding: 3px 10px`, built for one-word
  statuses like "Draft" or "enabled". Twelve call sites put whole error sentences in one, e.g.
  `Save refused: ${err.detail}` at `WorkflowBuilderScreen.tsx:387`, which renders as a stadium-shaped
  blob of tiny red text wrapping across several lines inside a rounded border. None of the twelve has
  `role="alert"` or `aria-live`, so no error in the application is announced. And in
  `ProfileSecurityPanel` the *success* messages ("Password changed. Other sessions were signed
  out.", "TOTP enabled.") and the *failure* message ("Invalid code — try again with the current code
  from your app.") are all rendered as an unstyled `<p>` with no colour, icon, or role — the same
  element, indistinguishable. `PoliciesCard` does the same: `Refused: …` and a successful
  `key → ON. Audited.` both land in one `k-muted` grey line.
- **User impact:** Errors are the smallest text on the screen at the moment the user most needs to
  read them. Screen-reader users get nothing at all — they submit a form, hear silence, and cannot
  tell whether it worked. On the Profile page a user who mistypes their TOTP code sees a plain grey
  sentence in the same position and style as the success message, and may believe 2FA is enabled when
  it is not.
- **Fix:** Add a real alert style to the theme and use it for messages rather than chips:
  ```css
  .k-alert { border-radius: 8px; padding: 8px 12px; font-size: 13px; border: 1px solid; }
  .k-alert-error   { background: var(--red-bg);   border-color: #fca5a5; color: var(--red); }
  .k-alert-success { background: var(--green-bg); border-color: #bbf7d0; color: var(--green); }
  ```
  Render errors as `<p className="k-alert k-alert-error" role="alert">` and successes as
  `role="status"`. Split `totpMessage` and `PoliciesCard`'s `notice` into separate success and error
  state variables so the two can never share a style. Keep chips for what they are for — single-word
  state. **Note:** this changes error *presentation* only. Any change to server-provided refusal
  *wording* is escalated (§7.3).

---

### [Severity 3] F9 — Unsaved work is discarded silently in four editors

- **Principle:** 15 Tolerance and Forgiveness; 3 User Control and Freedom
- **Location:** `WorkflowBuilderScreen.tsx:355-357` (`← Library`);
  `PromptBuilderScreen.tsx:238` (`← Library` is a plain `<Link>`);
  `GroupsScreen.tsx:169-179` (selection-change effect);
  `PromptBuilderScreen.tsx:422-432` ("Load into editor")
- **Issue:** No editor in the app tracks a dirty state. In the workflow canvas, `← Library` calls
  `onBack()` immediately, throwing away every node, edge, and config change since the last Save; there
  is no `beforeunload` guard either, so a browser refresh does the same. In the Prompt Builder the back
  link is an ordinary `<Link>` — one click discards the template body. In Groups & Permissions, the
  effect at `:169` rebuilds `checkedSlugs` and `memberIds` from `selected` whenever `selected` *or*
  `users` changes, so clicking a different group silently reverts every permission tick you just made —
  and because `users` is in the dependency array, any background `load()` does it too. Version history's
  "Load into editor" overwrites the current body with no confirmation, explaining what happened only
  afterwards in a `k-muted` notice.
- **User impact:** An admin ticks eight permissions, clicks another group to check something, comes
  back, and their work is gone with no message. A workflow author arranges a twelve-node graph, clicks
  `← Library` to check a name, and loses it. This is the single most expensive class of defect in the
  report because the loss is silent — users do not learn to avoid what they never saw happen.
- **Fix:** Track dirtiness (`JSON.stringify(def) !== JSON.stringify(loadedDef)`, or a boolean set in
  every mutator). Gate the back handlers behind the app's existing confirm pattern
  (`PromptLibraryScreen.tsx:237-260` is a good modal to copy) and add
  `useEffect` → `window.addEventListener("beforeunload", …)` while dirty. In `GroupsScreen`, drop
  `users` from the effect's dependencies and prompt before switching group while dirty. Give
  "Load into editor" a confirmation when the body has unsaved changes.

---

### [Severity 3] F10 — Typing in the prompt picker's search box resets your selection and wipes every variable you have filled in

- **Principle:** 15 Tolerance and Forgiveness; 1 Visibility of System Status
- **Location:** `ui/src/components/prompts/PromptPickerModal.tsx:137-161` (effect keyed on
  `[props.open, search]`, calling `setSelectedId(response.prompts[0]?.id ?? null)` at `:148`), with
  `:163-173` clearing `values` on every `selectedPrompt?.id` change
- **Issue:** The load effect re-runs on every keystroke in the search box, refetches the whole prompt
  list (with `scope: "all"` — the search term is never sent, filtering is client-side at `:108-124`),
  and then force-selects `prompts[0]`. Because a `selectedPrompt.id` change clears `values`,
  `unlockText`, and `editedText`, every character typed into search both jumps the selection back to
  the first prompt and empties the fill-in form.
- **User impact:** The natural order of use is: pick a prompt, fill in its variables, then narrow the
  list to find a second one — and that last step destroys the first two. Users experience it as the
  dialog "randomly resetting". It also fires one full list request per keystroke for data it already
  has in memory.
- **Fix:** Remove `search` from the load effect's dependency array — the list is filtered client-side,
  so it only needs fetching on open. Only default the selection when `selectedId` is null
  (`setSelectedId((prev) => prev ?? response.prompts[0]?.id ?? null)`); the effect at `:126-135`
  already handles the case where the selection falls out of the filtered set.

---

### [Severity 3] F11 — Backspace deletes the selected workflow node with no confirmation and no undo

- **Principle:** 3 User Control and Freedom; 15 Tolerance and Forgiveness; 5 Error Prevention
- **Location:** `ui/src/components/workflows/WorkflowBuilderScreen.tsx:296-312`
- **Issue:** A `window`-level `keydown` listener deletes the current selection on `Delete` **or**
  `Backspace`. It correctly skips inputs, textareas, selects and contenteditable — but nothing else.
  `removeNode` also drops every edge attached to the node, and there is no undo anywhere in the
  builder. Selection persists after a click elsewhere on the page, so a Backspace pressed while focus
  sits on the body — the reflex for "go back" in a browser — destroys a node and its wiring instantly.
- **User impact:** One stray keypress silently deletes work that took minutes to arrange, and the only
  recovery is to rebuild it or reload and lose everything since the last Save (see F9). Users who hit
  it once become cautious with the whole canvas.
- **Fix:** Drop `Backspace` from the handler and keep `Delete` only. Add a single-level undo — push
  the previous `def` onto a small stack in each mutator and bind `Ctrl/Cmd+Z` — or at minimum show a
  dismissible "Node deleted · Undo" notice that restores the captured `def`. Also mention the Delete
  key in the empty-config help text at `:614-618`, which currently says "Delete removes the selection"
  without saying it is irreversible.

---

### [Severity 3] F12 — The workflow canvas clips nodes out of existence: fixed height, `overflow: hidden`, no pan, no zoom, no scroll

- **Principle:** 3 User Control and Freedom; 12 Structure; 1 Visibility of System Status
- **Location:** `ui/src/styles/kuloko-theme.css:506-511` (`.k-wf-canvas`: `min-height: 560px;
  overflow: hidden`); placement maths at
  `ui/src/components/workflows/WorkflowBuilderScreen.tsx:239-247`
- **Issue:** `clickPlace` cascades new nodes at `x = 60 + (n % 5) * 190`, `y = 60 + floor(n / 5) * 110`.
  Inside the 1400px container, minus the 168px palette and 264px config panel and card padding, the
  canvas is roughly 920–940px wide. The fifth node therefore lands at `x = 820` with a 158px width —
  past the right edge — and the twenty-sixth lands at `y = 610`, past the 560px height. With
  `overflow: hidden` and no pan, zoom, or scrollbar, those nodes are rendered but invisible and
  unreachable. Dragging a node toward an edge does the same thing, and `updateNode` clamps only at 0,
  so there is no upper bound.
- **User impact:** An author adding a sixth step to a workflow watches it vanish. The node is real —
  it saves, it counts toward `node_count`, it appears in the definition — but cannot be seen, selected,
  configured, or deleted. The only recovery is to delete other nodes until the cascade puts it back in
  view, or to guess and drag blindly. On a laptop with the sidebar expanded the effective canvas is
  narrower still, so it happens sooner.
- **Fix:** Change `.k-wf-canvas` to `overflow: auto` and give the node layer an explicit size derived
  from the content (`width: max(100%, maxNodeX + NODE_W + 40)`, same for height) so the browser's own
  scrollbars appear. Keep the SVG edge layer sized to the same box. If a "fit to view" affordance is
  wanted later that is a UX2.1 decision — scrolling alone removes the data-loss.

---

### [Severity 3] F13 — The audit filter fires a request per keystroke and blanks the table each time

- **Principle:** 1 Visibility of System Status; 7 Flexibility and Efficiency
- **Location:** `ui/src/components/admin/AuditScreen.tsx:40-61` and `:72-78`
- **Issue:** `load` is a `useCallback` keyed on `[offset, actionFilter, successFilter]`, and
  `useEffect(load)` runs on every change, with no debounce. `load` sets `loading = true` first, and the
  render at `:94` replaces the **entire table** with `<p>Loading...</p>` while loading. Typing
  `query.run` therefore issues nine requests and makes the results disappear and reappear nine times.
  `PromptLibraryScreen.tsx:43-59` has the same undebounced-per-keystroke pattern.
- **User impact:** The screen flashes violently while you type a filter, and the content you are
  trying to read is destroyed on each character. On a slower box the table is absent more often than
  present. Users learn to type the filter elsewhere and paste it in.
- **Fix:** Debounce the text filter by ~300ms before it reaches `load` (a `useEffect` with a
  `setTimeout` on `actionFilter`, or a separate `debouncedFilter` state). Separately, stop unmounting
  the table: keep the previous rows rendered and show the loading state as a small inline indicator
  next to the filter, or overlay the table at reduced opacity. Apply the same to the prompt library.

---

### [Severity 3] F14 — Credentials shown exactly once have no copy button and are never announced

- **Principle:** 5 Error Prevention; 1 Visibility of System Status; 15 Tolerance and Forgiveness
- **Location:** `ui/src/components/admin/UsersScreen.tsx:127-140` (one-time temp password);
  `ui/src/components/profile/ProfileSecurityPanel.tsx:128-136` (TOTP secret + otpauth URI)
- **Issue:** Both panels are honest and clearly worded — the temp-password card is one of the better
  designed things in the app. But the generated value sits in a bare `<code>` with no
  copy-to-clipboard control, and neither panel has `role="alert"` or `aria-live`, so its appearance is
  never announced. The TOTP case is worse: the base32 secret is shown once alongside a raw
  `otpauth://` URI rendered as 12px `word-break: break-all` muted text, and the user must hand-type
  the secret into a phone.
- **User impact:** An admin creating a user must transcribe a generated high-entropy password by eye
  into another channel; a mistyped character means the new user cannot log in and the admin must reset
  again. A user enrolling in 2FA hand-copies a base32 secret and, if they mistype it, gets "Invalid
  code" with no way to see the secret again — the enrolment must be restarted. Screen-reader users are
  not told the value appeared at all, and it is gone on the next action.
- **Fix:** Add a Copy button beside each value using the platform clipboard API (no dependency):
  `navigator.clipboard.writeText(value)` with a transient "Copied" confirmation. Wrap both panels in
  `role="alert"` so they are announced. For the otpauth URI, render it as a labelled read-only input
  the user can select and copy rather than wrapped muted text. (A QR code is the conventional fix and
  is **rejected as a dependency** — see §8.1.)

---

### [Severity 3] F15 — "Save changes" reports success on system groups while writing nothing

- **Principle:** 1 Visibility of System Status; 9 Error Recovery
- **Location:** `ui/src/components/admin/GroupsScreen.tsx:488` (the disabled guard),
  with `:220-245` (the conditional writes) and `:247` (the notice)
- **Issue:** The guard reads
  `disabled={busy || locked && isAllUsers && isAdministrators}`. `isAdministrators` and `isAllUsers`
  compare `selected.name` against two different literals, so they can never both be true — the
  expression is always false and the button is only ever disabled while busy. Meanwhile `saveChanges`
  skips the permissions PUT when `isAdministrators` and skips the members PUT when `isAllUsers`. So on
  the Administrators group, pressing Save performs no permission write at all; on All Users, no
  membership write. Either way `:247` reports `Saved "<name>" — changes take effect immediately.`
- **User impact:** An admin adjusting the Administrators group is told their change was saved and took
  effect immediately, when nothing was written. They will believe the appliance's permission state is
  something it is not — on the one group that holds every permission. This is a false success message
  on a security-relevant surface, which is worse than an error.
- **Fix:** Two parts. Make the guard mean what it says —
  `disabled={busy || (isAdministrators && !ceilingChanged) || (isAllUsers && !permissionsChanged && !ceilingChanged)}`
  — and make the notice describe what was actually written rather than asserting a blanket save. The
  existing read-only explanation at `:331-335` is the right idea; extend the same honesty to the
  button and its confirmation.

---

### [Severity 3] F16 — Three button vocabularies collide: a bare `.k-btn` renders as a solid black button, and the same classes on a `<Link>` render as invisible text

- **Principle:** 4 Consistency and Standards; 11 Affordances and Signifiers
- **Location:** `ui/src/app/globals.css:129-138` (`:where(button):not(.ui-button)` sets
  `background: var(--accent)` = `#111827`, white text); `ui/src/styles/kuloko-theme.css:164-186`
  (`.k-btn` declares padding, radius, font, border — but **no background and no colour**). Collision
  visible at `PromptLibraryScreen.tsx:186-193` (a `<button className="k-btn k-btn-sm">Preview` beside
  a `<Link className="k-btn k-btn-sm">Edit`)
- **Issue:** `.k-btn` never sets `background` or `color`, so those fall through to the legacy
  zero-specificity `:where(button)` rule — meaning a bare `.k-btn` on a `<button>` paints **solid
  `#111827` with white text**, heavier than the blue `.k-btn-primary` that is supposed to be the
  primary action. The named variants (`-primary`, `-secondary`, `-gold`, `-ghost`, `-danger`) all set
  their own background and are unaffected. But `:where(button)` cannot reach an `<a>` — so the
  identically-classed `<Link className="k-btn k-btn-sm">Edit</Link>` gets no background and
  `border: none`, rendering as borderless unstyled text. The two sit side by side in every prompt
  card. Bare `.k-btn` also appears at `PromptLibraryScreen.tsx:125` (unselected scope filters — so the
  *unselected* filters look like heavy primary buttons), `:254` (modal Cancel),
  `PromptBuilderScreen.tsx:238`, `:283`, `:407`, `:423`, `WorkflowBuilderScreen.tsx:360`, `:381`,
  `:495`, `:501`. A fourth vocabulary exists in `GroupsScreen.tsx:284-311`, where group buttons are
  styled entirely inline from scratch, and a fifth in the shadcn `Button` used by `ProfileThemePanel`
  and `DashboardChatCard`.
- **User impact:** Users cannot tell which action on a screen is the main one, because the least
  important controls are frequently the visually heaviest. "Edit" is easy to miss entirely — it does
  not look like a control. On the prompt filter row, the *unselected* filters are the loudest thing on
  screen while the active one is merely blue, so the current filter state reads backwards.
- **Fix:** Give `.k-btn` its own explicit neutral default so it never inherits from the legacy rule:
  `.k-btn { background: var(--white); color: var(--dark); border: 1px solid var(--mid); }`, placed
  before the variants in `kuloko-theme.css`. Then audit the bare-`.k-btn` call sites and give each an
  intended variant (`k-btn-secondary` for Cancel/Preview/Edit, `k-btn-ghost` for the version-history
  toggle). Convert `GroupsScreen`'s inline group buttons to the same vocabulary. The `:where(button)`
  rule should ultimately be retired with the rest of the legacy layer (see F17).

---

### [Severity 3] F17 — Two design systems ship side by side: Profile, the prompt picker and the query panels look like a different product

- **Principle:** 4 Consistency and Standards; 12 Structure
- **Location:** Legacy vocabulary (`.container`/`.card`/`.grid`/bare `<button>`/`.label`):
  `ProfileSecurityPanel.tsx:82-158`, `PromptPickerModal.tsx:216-368`, `QueryWorkspace.tsx:52-122`,
  `DataTable.tsx:40-79`. New vocabulary (`k-card`/`k-btn`/`k-page-title`/`k-table`): every admin
  screen, both builders, the prompt library, Agent Studio. Third vocabulary (shadcn `Card`/`Button`):
  `ProfileThemePanel.tsx:31-71`, `DashboardChatCard.tsx:54-92`
- **Issue:** `kuloko-theme.css:5-16` documents this as an intentional screen-by-screen migration with
  a `k-` prefix held until every screen moves. That plan is sound; the audit's observation is that the
  migration is stalled mid-way and the seams are user-visible. `.card` is 12px radius with
  `--border: #e2e8f0`; `.k-card` is 10px radius with `--mid: #CBD5E0`. Body font differs
  (`--font-ui` vs `--font-body`), heading font differs (default vs Rajdhani), page titles differ
  (`<h1>` unstyled at 2em vs `.k-page-title` at 22px navy Rajdhani). The Profile page is the sharpest
  case: it stacks all three vocabularies in one scroll — a legacy `.card` wrapper, legacy bare buttons,
  and a nested shadcn `Card` from `ProfileThemePanel`.
- **User impact:** Moving from Groups & Permissions to Profile & Security feels like leaving the
  product. Users lose the learned mapping of "what a card looks like", "what a primary button looks
  like", and "how big a page title is", which makes the appliance read as unfinished — a real problem
  in a procurement demo for a regulated buyer.
- **Fix:** This is a WP2.1-scale decision, not a quick fix: pick the `k-*` vocabulary as the
  destination (it is the wireframe spec) and migrate the four remaining legacy screens, then delete
  the legacy `.card`/`.container`/`:where(button)` layer and drop the `k-` prefix as the theme comment
  anticipates. In the interim, the highest-value single step is Profile & Security, since it is the
  one legacy screen every user visits.

---

### [Severity 3] F18 — The Profile page shows the same identity twice, nests a card titled "Profile" inside "Profile & Security", and double-wraps its container

- **Principle:** 8 Aesthetic and Minimalist Design; 12 Structure; 13 Accessibility
- **Location:** `ui/src/components/profile/ProfileSecurityPanel.tsx:84-90` and `:156-157`;
  `ui/src/components/profile/ProfileThemePanel.tsx:30-37`
- **Issue:** `ProfileSecurityPanel` renders `<h1>Profile & Security</h1>` and
  "Signed in as **{username}** · {email} · N permissions". Under a heading `<h2>Appearance</h2>` it
  then mounts `ProfileThemePanel`, which opens its own `<div className="container">` — nested inside
  the parent's `.container`, so 24px of padding and a 1120px max-width are applied twice — and renders
  a shadcn `Card` whose `CardTitle` is "Profile" (an `<h3>`, per `card.tsx:23`) with
  `CardDescription` "Signed in as **{username}**". The heading order on the page therefore runs
  h1 → h2 (Change password) → h2 (TOTP) → h2 (Appearance) → h3 (Profile) → h2 (Theme), stepping back
  up a level after the h3.
- **User impact:** The page tells you who you are signed in as twice, and the section you opened to
  change a colour announces itself as "Profile" — inside a page already called Profile & Security,
  under a heading called Appearance. The double container visibly indents the theme card relative to
  every other section. Screen-reader users navigating by heading hit an h3 that is not a subsection of
  the h2 above it.
- **Fix:** In `ProfileThemePanel`, drop the outer `.container`, drop the `Card`/`CardHeader` wrapper
  and the duplicated "Signed in as" description, and promote "Theme" to the `<h2>` that
  `ProfileSecurityPanel` already provides — the panel should render only the swatch grid and its hint.
  Move the `Role` badge up next to the parent's identity line where it belongs.

---

### [Severity 3] F19 — Clicking "Read" on a research brief renders it above the table, off-screen

- **Principle:** 1 Visibility of System Status; 12 Structure
- **Location:** `ui/src/components/agents/AgentStudioScreen.tsx:500-502`
- **Issue:** The render order is `RunPanel`, then `{viewRunId ? <BriefViewer/> : null}`, then
  `RunHistory`. The "Read" button lives in `RunHistory` — *below* the insertion point. So activating it
  injects a tall card **above** the table the user just clicked, pushing the table down and leaving the
  brief off the top of the viewport. There is no `scrollIntoView`, no focus move, and no other
  indication that anything happened.
- **User impact:** The user clicks Read, the page jumps, and the thing they asked for is above the
  fold while the button they pressed has moved down under their cursor. The common reaction is to
  click Read again, which re-mounts the viewer and re-fetches the brief. Screen-reader users get no
  announcement that a brief loaded.
- **Fix:** Render `BriefViewer` after `RunHistory` so it appears below the trigger, and on mount call
  `ref.current?.scrollIntoView({ block: "start" })` plus move focus to its `<h2>`
  (`tabIndex={-1}` + `.focus()`). Alternatively keep the position and scroll to it — the ordering fix
  is simpler and matches the reading direction.

---

### [Severity 2] F20 — Four text colours fail WCAG contrast, three of them on the navy surfaces

- **Principle:** 13 Accessibility; 14 Perceptibility
- **Location:** `kuloko-theme.css:336-342` (`.k-login-footer`, `rgba(255,255,255,.35)` on
  `--navy` → **3.39:1**, 12px); `kuloko-theme.css:393-400` (`.sectionHeading`, same colour on the navy
  rail → **3.39:1**, 10px uppercase); `kuloko-theme.css:319` (`.k-login-input::placeholder`,
  `rgba(255,255,255,.3)` → **2.67:1**); `globals.css:1296-1299` (`.sourceRowMetaMuted`, `#94a3b8` on
  white → **2.56:1**); `kuloko-theme.css:142` (`.k-chip-blue`, `#3A7BD5` on `#EFF6FF` → **3.93:1**,
  11px). Marginal: `kuloko-theme.css:401` (`.timeframeHeader`, `.45` → 4.33:1)
- **Issue:** All measured against WCAG 1.4.3's 4.5:1 minimum for text under 18.66px. `.sourceRowMetaMuted`
  is the worst and carries real content — it renders "Pending indexing" and "Source not tracked" in the
  citation drawer at 2.56:1, italicised. `.sectionHeading` is the "Chats" label on the navy rail.
  `.k-chip-blue` at 3.93:1 affects the whole blue-chip family at 11px.
- **User impact:** Users on a bright appliance screen, users with mild low vision, and anyone over
  about 45 will lose the citation-freshness metadata and the sidebar section labels entirely. The
  login placeholder that teaches the TOTP code format is effectively invisible.
- **Fix:** Raise the navy-surface alphas to `.55` minimum (`.k-login-footer`, `.sectionHeading` →
  `rgba(255,255,255,.6)` gives ~6:1; `.timeframeHeader` → `.55`). Change `.sourceRowMetaMuted` from
  `#94a3b8` to `#64748b` (4.76:1) and keep the italic as the secondary cue. Login placeholder → `.45`.
  For `.k-chip-blue`, darken the text to `#1D4ED8` (6.9:1 on `#EFF6FF`) and leave the background
  alone. **Note:** the `k-chip` family also carries the clearance ladder and the compartment chip, so
  any token change there is escalated (§7.2) — the `.k-chip-blue` fix above should be applied only
  after that review.

---

### [Severity 2] F21 — `opacity` is used as the sole cue for inactive and disabled state, dragging text below any readable contrast

- **Principle:** 14 Perceptibility; 13 Accessibility
- **Location:** `UsersScreen.tsx:186` (`opacity: user.is_active ? 1 : 0.55` on the whole `<tr>`);
  `GroupsScreen.tsx:386` (`opacity: disabled ? 0.4 : 1` on each permission row);
  `CompartmentsScreen.tsx:315` (`opacity: comp.active ? 1 : 0.6`);
  `kuloko-theme.css:186` (`.k-btn:disabled { opacity: 0.5 }`);
  `globals.css:671-676` (`.modelMenuItem.disabled`, `opacity: .55` **and** `color: #94a3b8`)
- **Issue:** Fading a whole row multiplies down every colour inside it, including chips and 11px
  descriptions that were already near the limit. A deactivated user's row at 0.55 puts its slate
  "Deactivated" chip at roughly 2.5:1; an admin-only permission row at 0.4 puts its 11px description
  at about 2:1. In `UsersScreen` the row opacity is also the *primary* signal — the "Deactivated" chip
  is the only redundant cue, and it is faded too.
- **User impact:** The rows a user most needs to read carefully — deactivated accounts, ungrantable
  permissions, retired compartments — are the hardest to read. Users lean in, or misread a
  deactivated account as active because the distinction is a brightness difference rather than a
  stated fact.
- **Fix:** Stop fading text. Use a background tint plus an explicit label: for `UsersScreen`, drop the
  row opacity and keep the existing "Deactivated" chip at full contrast, optionally adding
  `background: var(--off-white)` to the row. For `GroupsScreen`, keep the label text at full opacity
  and let the existing "admin only" chip plus the native `disabled` checkbox carry the state — the
  chip is already there and is the better signal. Reserve `opacity` for genuinely decorative
  de-emphasis.

---

### [Severity 2] F22 — Emoji are load-bearing: as nav icons, as accessible names, and as state indicators

- **Principle:** 13 Accessibility; 4 Consistency and Standards; 11 Affordances and Signifiers
- **Location:** `AppSidebar.tsx:235-276` (nine collapsed nav links whose entire content is an emoji:
  `📚 🤖 🧩 📁 👥 🔐 🗂 🧠 📋`), `:283` (`⚙`), `:128` (`»`/`«`), `:203` (`✎`);
  `UsersScreen.tsx:190` (`🔑` as the must-change-password flag);
  `AuditScreen.tsx:122-125` (`✓`/`✗` as the entire success column);
  `PromptLibraryScreen.tsx:24-28` (`🔵 System` / `🏢 Organisation` / `👤 Personal` inside chips and
  filter labels); `WorkflowBuilderScreen.tsx:394`, `:405`; `AgentStudioScreen.tsx:492`, `:204`;
  `PromptBuilderScreen.tsx:258`, `:359`
- **Issue:** When the sidebar is collapsed, each nav item's accessible name becomes the emoji's
  Unicode name — a screen reader announces "link, open book" for Prompt Library and "link, card index
  dividers" for Compartments. None of the icon-only controls has an `aria-label`. `🔑` conveys
  "must change password" with a `title` only. The audit log's OK column is a bare `✓`/`✗` glyph
  announced as "check mark"/"cross mark". And emoji are mixed with three other icon systems in the
  same app: `lucide-react` (`DashboardChatCard.tsx:6`, `KPIWidget.tsx:3`), geometric glyphs
  (`◳` at `KulokoChatShell.tsx:264`, `‹ › × ✕ ↓ ⬇ ↩ ▸ ▾ ▴ ●`), and Rajdhani text markers.
- **User impact:** A screen-reader user cannot navigate the collapsed sidebar — the announcements do
  not name the destinations. Emoji also render differently per platform and are the single most
  visible sign of an unpolished UI in a product being demonstrated to a government buyer; the
  appliance already bundles `lucide-react`, so the inconsistency is unforced.
- **Fix:** Add `aria-label` to every icon-only control now (`aria-label="Prompt Library"` on the
  collapsed links, `aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}` on the
  toggle, `aria-label="Rename chat"` on `✎`). Wrap decorative glyphs in
  `<span aria-hidden="true">` and add visually-hidden text (`✓` → `<span className="sr-only">Success</span>`).
  Then standardise on the already-bundled `lucide-react` for the nav rail and action icons, and strip
  emoji from `SCOPE_LABEL` so chips read "System"/"Organisation"/"Personal". No new dependency needed.

---

### [Severity 2] F23 — Meaning-bearing hints use the native `title` attribute, while a proper accessible Tooltip sits unused in the codebase

- **Principle:** 10 Help and Documentation; 13 Accessibility; 11 Affordances and Signifiers
- **Location:** `TopKSelector.tsx:25` (the only explanation of Top-K);
  `WorkflowBuilderScreen.tsx:402` (the only explanation of why Deploy is disabled), `:428`, `:549`,
  `:553`; `UsersScreen.tsx:190`, `:202`; `AppSidebar.tsx:201`; `GroupsScreen.tsx:383`;
  `PromptPickerModal.tsx:200`; `MessageContent.tsx:117`, `:177`. Unused primitive:
  `ui/src/components/ui/tooltip.tsx` (a complete Radix tooltip, never imported anywhere — the
  `<Tooltip/>` uses in `ChartWidget.tsx` and `LineChartCard.tsx` are Recharts' own component)
- **Issue:** Twelve meaning-bearing hints are delivered by the native `title` attribute. `title` does
  not appear on touch devices, does not appear on keyboard focus in most browsers, takes about a
  second of hover to appear, cannot be styled, and is inconsistently announced by screen readers.
  Several of these are the *only* place the information exists: `title` is the only explanation of
  what Top-K does, and the only explanation of why the Deploy button is disabled — the visible
  `execution not yet available` text beside it (`WorkflowBuilderScreen.tsx:406`) is not
  programmatically associated with the button.
- **User impact:** Users on a touchscreen appliance panel — a realistic deployment for an airport duty
  desk — cannot reach any of these hints at all. Keyboard users cannot either. Top-K stays a mystery
  number, and the reason Deploy is greyed out is discoverable only by mouse-hovering it.
- **Fix:** Two steps, neither adding a dependency. Immediately, associate the hints properly:
  give the Top-K input `aria-describedby` pointing at a persistent `k-muted` hint, and give the
  Deploy button `aria-describedby` referencing the existing "execution not yet available" span (which
  should also lose its stray `aria-live="polite"` — it is static text, so the live region only adds
  noise). **The visible/disabled Deploy stub itself is correct per register item 5 and must not
  change.** Then, where a hover affordance is genuinely wanted, use the Radix `Tooltip` already
  present in `components/ui/tooltip.tsx` — it handles focus and touch — rather than `title`.

---

### [Severity 2] F24 — Confirmation is split between native `window.confirm` and the app's own modal, and one destructive path has neither

- **Principle:** 4 Consistency and Standards; 5 Error Prevention; 3 User Control and Freedom
- **Location:** `window.confirm`: `WorkflowBuilderScreen.tsx:94`, `UsersScreen.tsx:94`, `:104`, `:111`,
  `GroupsScreen.tsx:202`, `ModelsScreen.tsx:143`, `CompartmentsScreen.tsx:151`, `:216`, `:237`, `:260`.
  In-app modal: `PromptLibraryScreen.tsx:237-260`. Neither: `ModelsScreen.tsx:369-385`
  (`PoliciesCard.flip`), `ModelsScreen.tsx:231-237` (enable/disable), `AgentStudioScreen.tsx:333-341`
  (agent enable/disable)
- **Issue:** Ten destructive actions use `window.confirm`, which cannot be styled, appears at the top
  of the browser chrome rather than in context, and is suppressed by some kiosk configurations. One —
  prompt deletion — uses a well-built in-app modal with a clear "This cannot be undone". Meanwhile
  `PoliciesCard` flips `retrieval.exclude_expired` with a single unconfirmed checkbox click; that
  policy changes retrieval behaviour for every user of the appliance, and the only feedback is a
  `k-muted` grey line.
- **User impact:** Users cannot form a reliable expectation about which actions are guarded. The
  native dialogs look like a browser malfunction rather than part of the product, and in a kiosk build
  that suppresses them, ten confirmations would silently vanish and the actions would fire
  immediately. The appliance-wide retrieval policy is the easiest thing on the screen to change by
  accident.
- **Fix:** Promote `PromptLibraryScreen.tsx:237-260` into a shared `<ConfirmDialog>` and route all ten
  `window.confirm` sites through it — same wording, same audited-action language, plus the
  `role="dialog"`/Escape/focus handling from F4. Add a confirmation step to `PoliciesCard.flip`
  naming the policy and its effect, and give its result the `k-alert` treatment from F8 so "Refused"
  cannot look like success. **The policy remains visible and operator-controlled as locked — this adds
  a confirmation, it does not hide or reword anything.**

---

### [Severity 2] F25 — Tables have no horizontal scroll container, no `scope`, and no `<caption>`

- **Principle:** 12 Structure; 13 Accessibility
- **Location:** `ModelsScreen.tsx:165-261` (ten columns, plus nested `<details>` editors in a cell);
  `UsersScreen.tsx:172-231` (seven columns, three buttons in the last, `whiteSpace: nowrap`);
  `AuditScreen.tsx:95-140`; `WorkflowBuilderScreen.tsx:124-150`; `AgentStudioScreen.tsx:241-282`,
  `:347-388`; `PromptBuilderScreen.tsx:325-353`, `:411-437`. Table styles:
  `kuloko-theme.css:233-245`
- **Issue:** `.k-table` is `width: 100%` with no wrapper. None of the eight tables sits in an
  `overflow-x: auto` container — the codebase has exactly one such wrapper,
  `.documentDuplicatesTableWrap` (`globals.css:2379`), so the pattern is known but unapplied. The
  ten-column model catalogue plus `UsersScreen`'s `whiteSpace: nowrap` action cell therefore push the
  page itself horizontally on any window narrower than roughly 1200px, and the app's outermost
  `.chatShell` grid does not scroll. No `<th>` carries `scope="col"` and no table has a `<caption>`.
- **User impact:** On a 1366×768 laptop with the sidebar expanded, the Model Catalog's rightmost
  columns — Enabled, Default, Remove — are pushed off-screen with no scrollbar to bring them back, so
  the primary controls of the screen are unreachable. Screen-reader users navigating cells are not
  told which column they are in.
- **Fix:** Wrap each table: `<div style={{ overflowX: "auto" }}>` (or add a
  `.k-table-wrap { overflow-x: auto; }` to the theme). Add `scope="col"` to every `<th>` and a
  visually-hidden `<caption>` naming each table. On `ModelsScreen`, consider moving the
  provenance/licence column into the expandable detail to cut the width at source.

---

### [Severity 2] F26 — Six UI components are mounted by nothing and carry jargon and defects that would ship if they were ever wired up

- **Principle:** 4 Consistency and Standards; 8 Aesthetic and Minimalist Design; 2 Match Between
  System and Real World
- **Location:** `components/query/QueryWorkspace.tsx`, `components/query/AnswerPanel.tsx`,
  `components/query/SourcesPanel.tsx`, `components/data/DataTable.tsx`,
  `components/reports/ReportView.tsx`, `components/charts/LineChartCard.tsx` — none imported by any
  route or component outside their own tree and tests
- **Issue:** About 350 lines of UI that no user can reach. They are still on the legacy design
  vocabulary and they carry problems that were fixed elsewhere: `QueryWorkspace.tsx:55` shows the
  internal codename in a page title (`<h1>RAGTiny Query Workspace</h1>`), `:75` exposes the raw
  collection name `rag-docs` to end users, `:94` labels a control `top_k` with no explanation (the
  shipped `TopKSelector` at least has a hint), and `AnswerPanel.tsx:19-26` renders an error in a plain
  `<p>` visually identical to a successful answer. `DataTable.tsx:54-59` has sortable `<th onClick>`
  headers with no `aria-sort`, no keyboard access, and **no sort-direction indicator at all** — you
  cannot tell which column is sorted or in which order.
- **User impact:** None today, which is why this is severity 2 rather than higher. The risk is
  latent: these files look live, so a future work package may mount one and ship "RAGTiny", `top_k`,
  and an unkeyboardable sort header into a customer demo. They also inflate the apparent surface area
  for anyone auditing or restyling the UI, and `components/query/**` being the named "query
  workspace" in this WP's own scope table is direct evidence of that confusion.
- **Fix:** Decide per file: delete, or keep and fix. Recommended — delete `QueryWorkspace`,
  `AnswerPanel`, `SourcesPanel` (the chat shell superseded them, and git history preserves them), and
  keep `DataTable`/`LineChartCard`/`ReportView` only if a Phase 1 screen is known to need them, in
  which case fix the sort affordance before first use. Whatever the decision, record it — the point is
  that no one should have to re-derive their status.

---

### [Severity 2] F27 — A single failed query produces three simultaneous error surfaces, one of them inside the chat history list

- **Principle:** 9 Error Recovery; 8 Aesthetic and Minimalist Design; 12 Structure
- **Location:** `ui/src/components/chat/KulokoChatShell.tsx:815-825` (appends a "Request failed:"
  assistant bubble), `:1032` (`<p className="errorText">` at the very bottom of `<main>`), `:902`
  (the same string passed to `AppSidebar` as `historyError`, rendered at `AppSidebar.tsx:155`)
- **Issue:** `setError(message)` feeds all three. The failure therefore appears as a chat bubble in
  the transcript, as red text at the bottom of the page below the composer, **and** as red text inside
  the sidebar's "Chats" history panel — a component about conversation titles, which has nothing to do
  with query execution. The bottom-of-`main` copy is also positioned after the composer, far from
  anything the user was looking at, and none of the three has `role="alert"`.
- **User impact:** One problem looks like three problems. The sidebar copy is actively misleading — it
  implies the chat *history* failed to load, so users click away or reload to fix a list that is fine.
  The bottom-of-page copy is usually below the fold and never seen.
- **Fix:** Separate the state: keep `error` for the query path and give the sidebar its own
  `historyError` fed only by `listConversations` failures. Drop the `:1032` block — the assistant
  bubble is already in the right place, in the transcript where the user is looking — and give that
  bubble a distinct error style plus `role="alert"`. **Only the transport-failure text is in scope
  here; rewording server refusals is escalated (§7.3).**

---

### [Severity 2] F28 — Long-running operations cannot be cancelled

- **Principle:** 3 User Control and Freedom; 1 Visibility of System Status
- **Location:** `ui/src/components/chat/KulokoChatShell.tsx:754-830` (query stream);
  `ui/src/components/agents/AgentStudioScreen.tsx:144-160` with `POLL_MS = 5000` at `:41`
- **Issue:** While a query streams, `loading` disables the composer controls and the Send button reads
  "Thinking...", but there is no Stop control. The agent runs are worse: the panel's own copy says
  "A run takes 1–15 minutes" (`:166-169`) and there is no way to abort one. The 409 handler at `:152`
  explains that only one run per user is allowed at a time — so a user who starts the wrong research
  question is locked out of the feature until it finishes.
- **User impact:** A user who realises mid-generation that they asked the wrong question must wait it
  out. For agent runs that is up to fifteen minutes of a blocked feature, on a single-GPU appliance
  where the run is also consuming the shared GPU. The natural workaround — reload the page — leaves
  the run going server-side with no visible owner.
- **Fix:** For chat, add a Stop button that replaces Send while `loading` and aborts the stream
  (`queryStreamClient` is out of scope for edits, so this needs a UX2.1 decision on where the abort
  signal lives). For agents, add a Cancel to the active-run block at `:206-227` if the API supports it,
  or — if it does not — say so plainly next to the progress line, so the constraint is stated rather
  than discovered.

---

### [Severity 2] F29 — Assistant messages have no timestamp, so you cannot tell when an answer arrived

- **Principle:** 4 Consistency and Standards; 1 Visibility of System Status
- **Location:** `ui/src/components/chat/KulokoChatShell.tsx:985-987`
  (`message.role === "user" ? <MessageTimestamp/> : null`)
- **Issue:** Timestamps are rendered for user messages only. `MessageTimestamp` is a well-built
  component — real `<time dateTime>`, ISO in the `title`, periodic re-render for the "Today" boundary —
  and assistant messages simply do not use it. The date dividers at `:959` mark day boundaries but not
  times.
- **User impact:** In a regulated setting the question "when did the system produce this answer?" is a
  records question, and the transcript cannot answer it. On a long-running query the gap between
  question and answer is exactly the interesting number, and it is discarded. It also reads as an
  oversight rather than a decision, because the same bubble stream shows times on one side only.
- **Fix:** Render `<MessageTimestamp createdAt={message.createdAt} />` for assistant messages too;
  the CSS already handles alignment (`.messageTimestamp` is `text-align: right`, with a
  `.userMessage` override at `globals.css:2182`, so the assistant case will need
  `.assistantMessage .messageTimestamp { text-align: left; }`).

---

### [Severity 2] F30 — Disabled primary actions never say why

- **Principle:** 1 Visibility of System Status; 5 Error Prevention
- **Location:** `WorkflowBuilderScreen.tsx:392` (`name.trim().length < 2`);
  `PromptBuilderScreen.tsx:257` (`!name.trim() || !body.trim()`);
  `UsersScreen.tsx:164` (`newUsername.trim().length < 3`);
  `GroupsScreen.tsx:281` (`newGroupName.trim().length < 2`);
  `AgentStudioScreen.tsx:201` (`question.trim().length < 3`), `:432`;
  `LoginForm.tsx:159` (`code.trim().length < 6`), `:213`
- **Issue:** Eight primary buttons are disabled by a threshold that is never stated. A user who types a
  one-character workflow name sees Save greyed out with no explanation; the same for a two-character
  username, a two-character research question, or a five-digit TOTP code. `PromptPickerModal.tsx:343-347`
  is the one place that does it well — it lists the missing required fields beside the disabled button.
- **User impact:** Users conclude the feature is broken or that they lack permission, rather than that
  they are one character short. On the TOTP step this is worst: a user who has typed five digits sees a
  dead Verify button at the exact moment they are least inclined to troubleshoot.
- **Fix:** Follow the `PromptPickerModal` pattern — a `k-muted` line beside each disabled button
  stating the requirement ("Name needs at least 2 characters"), or make the constraint visible up front
  in persistent hint text. Adding `aria-describedby` to link button and reason makes it work for
  screen readers too.

---

### [Severity 2] F31 — Missing empty states where the equivalent screens have them

- **Principle:** 6 Recognition Over Recall; 4 Consistency and Standards
- **Location:** `AgentStudioScreen.tsx:237` (`if (!props.runs.length) return null;`);
  `AuditScreen.tsx:106-138` (no branch for `items.length === 0`);
  `ModelsScreen.tsx:180-260` (no branch for `models.length === 0`)
- **Issue:** The codebase generally handles empty states well — "No workflows yet — create one to open
  the canvas" (`WorkflowBuilderScreen.tsx:122`), "No agents yet." (`AgentStudioScreen.tsx:390`),
  "No prompts match." (`PromptLibraryScreen.tsx:149`), "No chats yet." (`AppSidebar.tsx:153`). Three
  places miss it. `RunHistory` returns `null` entirely, so a first-time user with `agent.run` sees the
  Run panel and then nothing at all. The audit table renders its header row with an empty body and the
  counter reads "1–0 of 0". The model catalogue renders an empty table above the add form.
- **User impact:** A blank region reads as a loading failure rather than "nothing here yet". In the
  agent case the user cannot tell whether their run was recorded, since the section that would show it
  does not exist. "1–0 of 0" looks like a bug.
- **Fix:** Render the section with a message instead of returning null: "No runs yet — start one
  above." For the audit table, add a `<tr><td colSpan={6}>No events match this filter.</td></tr>` and
  suppress the range counter when `total === 0`. For models, "No models in the catalogue yet — add one
  below." **Phrase all three as neutral statements about the current filter or list; do not report or
  imply counts of anything the viewer cannot see.**

---

### [Severity 1] F32 — No `prefers-reduced-motion` support anywhere

- **Principle:** 7 Flexibility and Efficiency; 14 Perceptibility
- **Location:** `globals.css:2242-2245` (`thinkingPulse`, an infinite animation),
  `:2285-2288` (`thinkingStageEnter`), `:753` (`scroll-behavior: smooth`),
  `KulokoChatShell.tsx:547` (`el.scrollTo({ behavior: "smooth" })`),
  `kuloko-theme.css:175` (`transition: all 0.15s` on every `.k-btn`),
  `tooltip.tsx:21` (`animate-in fade-in-0 zoom-in-95`). No `@media (prefers-reduced-motion)` block
  exists in either stylesheet
- **Issue:** The thinking indicator runs an infinite three-dot pulse animation for the entire duration
  of every query, and the message feed smooth-scrolls on each new message and each thinking-stage
  update — three separate effects at `KulokoChatShell.tsx:576-593` all call it. Users who have asked
  their OS for reduced motion get all of it anyway.
- **User impact:** For users with vestibular sensitivity, repeated smooth-scrolling plus a
  continuously pulsing indicator during a multi-second wait can cause real discomfort. Everyone else
  is unaffected, which is why this is severity 1 — but the fix is four lines.
- **Fix:** Add to `kuloko-theme.css`:
  ```css
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; }
    .messageFeed { scroll-behavior: auto; }
  }
  ```
  and pass `behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"`
  in `scrollFeedToBottom`.

---

### [Severity 1] F33 — Touch targets below 44px on controls intended for a touchscreen appliance

- **Principle:** 11 Affordances and Signifiers; 13 Accessibility
- **Location:** `globals.css:921-929` (`.carouselDot`, **7×7px**); `:289-301` (`.historyRename`,
  20×20px); `:888-901` (`.carouselNav`, 28×28px); `:1155-1163` (`.sourceDrawerHeader button`, 34×34px);
  `:966-979` (`.lightboxClose`, 32×32px); `:200-210` (`.railIconButton`, 32×32px);
  `kuloko-theme.css:185` (`.k-btn-sm`, ~26px tall); `:525-529` (`.k-wf-handle`, 12×12px)
- **Issue:** Eight interactive controls fall below the 44×44px guidance, several far below. The
  carousel dots at 7×7px are the extreme case, and they sit 6px apart. `.k-btn-sm` is the workhorse
  button across every admin screen at roughly 26px tall.
- **User impact:** On a mouse this is a precision annoyance; on a touchscreen appliance panel — an
  airport duty desk, a ward terminal — the carousel dots and the rename pencil are effectively
  un-hittable, and the workflow connect handles at 12px cannot be dragged by finger at all.
- **Fix:** Where the visual size must stay small, expand the hit area rather than the paint:
  `.carouselDot { padding: 8px; background-clip: content-box; }` keeps a 7px dot inside a 23px target;
  a `::before` pseudo-element with negative insets does the same for `.historyRename` and
  `.k-wf-handle`. Raise `.k-btn-sm` to a 32px minimum height and the icon buttons to 40px.

---

### [Severity 1] F34 — Small copy and layout residue

- **Principle:** 2 Match Between System and Real World; 8 Aesthetic and Minimalist Design
- **Location:** (a) `AboutModal.tsx:58-61`; (b) `ModelsScreen.tsx:156-161`, `:266-270`;
  (c) `ModelsScreen.tsx:326-328`; (d) `PromptLibraryScreen.tsx:210-214`;
  (e) `kuloko-theme.css:543-548`; (f) `DataTable.tsx:43`
- **Issue:**
  (a) The About dialog tells end users "The build number advances automatically with each `git push`" —
  a developer-workflow detail, on an air-gapped appliance whose operators never push.
  (b) User-facing copy cites internal repository paths — "(phase1-decisions.md D4)",
  "(docs/gpu-concurrency.md)" twice — which an operator cannot open from the UI.
  (c) The submit button reads **"Add (disabled)"**, meaning "add the model in a disabled state", but
  parsing as "this button is disabled".
  (d) A `<p className="k-muted">` renders with `null` content whenever the scope filter is not "all",
  leaving a phantom margin gap below the list.
  (e) `.k-wf-legend` is absolutely positioned over the bottom-left of the canvas, where cascade
  placement puts nodes, visually obscuring them (it is `pointer-events: none`, so they stay clickable).
  (f) "`{rowCount} row(s)`" uses parenthetical pluralisation while the rest of the app pluralises
  properly (`source{count === 1 ? "" : "s"}`).
- **User impact:** Individually trivial; collectively they are the difference between a product that
  reads as finished and one that reads as a work in progress — which matters in a procurement demo.
  (c) is the only one with real potential to confuse: an admin may believe the button is inert and give
  up on adding a model.
- **Fix:** (a) delete the sentence or replace with "Build numbers are assigned at release."
  (b) drop the parenthetical paths, keep the substance ("VRAM figures are measured at the stated
  context window"). (c) relabel to "Add model (starts disabled)". (d) render the `<p>` only when
  `scopeFilter === "all"`. (e) move the legend to the canvas's top-right, or start the cascade below
  it. (f) use the app's own pluralisation idiom.

---

## 5. Strengths

These are load-bearing and should not be "tidied" away.

1. **`AboutModal.tsx:17-28` is a correct dialog** — `role="dialog"`, `aria-modal="true"`,
   `aria-labelledby` wired to the title's id, a close button with `aria-label`, and backdrop dismissal
   via `stopPropagation`. It is the template the other four overlays need (F4), which means the fix is
   a copy, not an invention.
2. **`MessageContent.tsx` is the best-implemented component in the UI.** Escape closes the lightbox
   and arrow keys step it (`:34-43`) — the only keyboard handling in the app outside the workflow
   palette; every icon button has an `aria-label`; every `<img>` has `alt`; images use `loading="lazy"`
   and real `<figure>`/`<figcaption>`; the carousel is a `role="region"` with an accessible name.
3. **The thinking indicator is genuinely good feedback** (`ThinkingIndicator.tsx:56`): `role="status"`
   with `aria-live="polite"`, a live elapsed counter, and a rolling stage list with age-based fading,
   built from real server stage events (`KulokoChatShell.tsx:122-143`). Progress on a slow local model
   is the hardest thing to communicate on this product and it is handled with care.
4. **Honest disabled states that say why.** The classification ladder appends the reason directly to
   each unavailable option — " (above your clearance)",
   " (requires down-classification permission)" (`PromptBuilderScreen.tsx:298-309`,
   `WorkflowBuilderScreen.tsx:374-383`) — and the scope select does the same with " (no permission)" /
   " (admin only)". Users learn the rule from the UI instead of hitting a 403. This idiom is worth
   spreading to F30's silent thresholds.
5. **The one-time temp password panel** (`UsersScreen.tsx:127-140`) — gold border, amber background,
   "Shown once — hand it to the user securely", explicit Dismiss. The right amount of alarm for a
   credential that will never be shown again. It only needs a copy button (F14).
6. **Every page has exactly one `<h1>`**, and `<main>` wraps content in both shells
   (`AppSidebarShell.tsx:95`, `KulokoChatShell.tsx:913`). Landmark and heading basics are in place, so
   F22's nav-landmark gap is the exception rather than the rule.
7. **Redundant coding for status, not colour alone.** `KPIWidget.tsx:9-24` pairs each trend with an
   icon *and* a text label *and* a colour; agent and user state chips always carry words
   ("enabled"/"disabled", "Active"/"Deactivated"); the policy toggle shows "ON"/"OFF (default)". This
   is the WCAG 1.4.1 discipline done properly, and the `✓`/`✗` audit column (F22) is the one lapse.
8. **Correct destructive-action wording where it exists** — "and its version history will be removed.
   This cannot be undone." (`PromptLibraryScreen.tsx:241-244`), "Their sessions end immediately."
   (`UsersScreen.tsx:94`), "Members lose its permissions immediately."
   (`GroupsScreen.tsx:202`). Consequences are stated in the user's terms, not the system's.
9. **Print survives.** `kuloko-theme.css:155-161` forces `print-color-adjust: exact` across the whole
   `k-chip` family with `break-inside: avoid`, so classification and freshness chips keep their colour
   on paper — a real requirement handled deliberately, with a comment explaining why.
10. **Self-hosted fonts with no build-time fetch** (`kuloko-theme.css:19-90`, `layout.tsx:3-8`). The
    `next/font/google` egress was found and removed, and the comment records that the replacement was
    pixel-identical. This is the discipline that makes §3-ε enforceable.
11. **`PromptPickerModal.tsx:343-347`** lists exactly which required fields are missing beside the
    disabled Apply button — the pattern F30 asks for everywhere else.
12. **The empty-state habit is mostly there** — "No workflows yet — create one to open the canvas",
    "No prompts match.", "No agents yet.", "No chats yet.", and the workflow config panel's
    instructional empty state (`WorkflowBuilderScreen.tsx:614-618`), which explains the drag-to-connect
    gesture rather than leaving a blank panel.

---

## 6. Principle coverage

All 15 were assessed. Recorded here so gaps are visible rather than implied.

| # | Principle | Findings | Strengths |
|---|---|---|---|
| 1 | Visibility of System Status | F8, F13, F15, F19, F27, F28, F30, F31 | 3, 5 |
| 2 | Match Between System and Real World | F7, F26, F34 | 4, 8 |
| 3 | User Control and Freedom | F4, F9, F11, F12, F24, F28 | 2, 8 |
| 4 | Consistency and Standards | F6, F16, F17, F22, F24, F26, F29, F31 | 7, 9 |
| 5 | Error Prevention | F14, F24, F30 | 4, 5 |
| 6 | Recognition Over Recall | F5, F31 | 12 |
| 7 | Flexibility and Efficiency | F2, F6, F13, F32 | 3 |
| 8 | Aesthetic and Minimalist Design | F7, F18, F26, F27, F34 | 6 |
| 9 | Error Recovery | F7, F8, F15, F27 | 8 |
| 10 | Help and Documentation | F23 | 4, 12 |
| 11 | Affordances and Signifiers | F1, F3, F5, F16, F22, F23, F33 | 11 |
| 12 | Structure | F12, F18, F19, F25, F27 | 6 |
| 13 | Accessibility | F1, F2, F3, F4, F5, F18, F20, F21, F22, F23, F25, F33 | 2, 6, 7 |
| 14 | Perceptibility | F8, F20, F21, F32 | 7, 9 |
| 15 | Tolerance and Forgiveness | F9, F10, F11, F14 | 5 |

---

## 7. Escalated — security-sensitive (Mub decides)

Per §3-γ these are **not** in the findings list and must not be actioned in this WP or in UX2.1
without an explicit decision. Each names the property it would affect.

### 7.1 A broken label association inside the compartment picker

- **Location:** `ui/src/components/workflows/WorkflowBuilderScreen.tsx:797-818`
- **Observation:** When `compartments.length === 0`, the `<label htmlFor={`cfg-${node.id}-comp`}>` at
  `:798` points at a `<p>` (`:814`), because the `<select>` is not rendered in that branch and the `id`
  is reused on the paragraph. A `<p>` is not a labelable element, so the association is inert and the
  label is orphaned for assistive technology.
- **Property affected:** **C2-β — the picker shows only assignable compartments; the omission is the
  point.** The fix is mechanical (move the `id` off the `<p>`, or drop the `htmlFor` in that branch),
  but it edits the compartment-picker markup and sits directly beside the "No compartments available
  to you." string, which is adjacent to register items 2 and 8. No wording change is proposed or
  implied.
- **Recommendation:** allow the mechanical `id`/`htmlFor` correction in UX2.1 **with the string
  untouched**, or defer entirely. Mub's call.

### 7.2 Contrast remediation to the `k-chip` family would restyle trust signals

- **Location:** `ui/src/styles/kuloko-theme.css:132-148`
- **Observation:** F20 recommends darkening `.k-chip-blue`'s text from `#3A7BD5` to `#1D4ED8` to clear
  4.5:1 at 11px. That class is not cosmetic: the `k-chip` family is the shared clearance ladder
  (`lib/chips.ts` → `clearanceChipClass`), the freshness badges, **and** the compartment chip. A token
  change repaints every classification and compartment badge on citations, in the source drawer, on
  workflow nodes, and in print.
- **Property affected:** **WP-C5 / WPA-3 / WP1a-3 trust-signal presentation** — classification and
  compartment chips are security-relevant display, asserted to render "identically" across screens,
  with a locked print behaviour and existing regression tests
  (`__tests__/source-drawer-compartment.test.tsx`).
- **Recommendation:** treat any `k-chip` token change as a security-visual change: decide deliberately,
  re-run the citation-chip and compartment tests, and re-check the print path. The accessibility case
  for the change is sound; the blast radius is the issue.

### 7.3 Plain-language error mapping would touch refusal text

- **Location:** `ui/src/components/chat/KulokoChatShell.tsx:816-824`;
  `WorkflowBuilderScreen.tsx:331-335`; `PromptBuilderScreen.tsx:188-190`;
  `AgentStudioScreen.tsx:155-158`; `ModelsScreen.tsx:378-382`
- **Observation:** These handlers surface `err.detail ?? err.message` verbatim to the user. F8 and F27
  address only *presentation* (alert styling, `role="alert"`, where the message appears). The obvious
  next step a usability audit would recommend — mapping technical strings to plain language — cannot be
  taken here, because the same code paths carry server refusals whose wording is deliberately
  uninformative and deliberately identical.
- **Property affected:** **D4 / WP1a-5 / C6.1 / C6.2 — refusals are deliberately indistinguishable**,
  and the workflow save path's own comment at `:332-333` records that C2-β "compartment not found" and
  "classification not available" wording is preserved on purpose.
- **Recommendation:** if UX2.1 wants friendlier errors, the only safe shape is to map **transport and
  stream failures only** (network unreachable, stream ended, timeout) and pass every `ApiError.detail`
  through untouched. That distinction must be made explicitly and reviewed, not assumed.

---

## 8. Rejected — dependency (§3-ε)

The appliance is air-gap-capable. Anything requiring an external fetch or a new package is rejected
here rather than proposed as a fix.

### 8.1 QR code for TOTP enrolment — REJECTED as a dependency

The conventional fix for F14's hand-typed base32 secret is a QR code rendered from the existing
`otpauth_uri`. Every practical route is a new runtime dependency (`qrcode.react`, `qrcode`,
`react-qr-code`) or a hosted generator, and hosted generators are an outright non-starter: they would
transmit the TOTP secret to a third party. **Rejected.** F14's accepted fix is therefore
copy-to-clipboard plus a selectable read-only field for the URI — no dependency, and it removes most
of the transcription risk. If a QR code is genuinely wanted, vendoring a small MIT-licensed encoder
into `ui/src/lib/` and rendering inline SVG is a WP-UX2.1 decision with its own licence and audit
review, not a fix this WP may assume.

### 8.2 The tool's own icon-library pattern — REJECTED on sight

`references/patterns.md` in the audit plugin demonstrates icon consolidation using
`<script src="https://unpkg.com/lucide@latest">`. That pattern is rejected outright, as anticipated by
§3-ε. F22's icon-consolidation recommendation therefore targets **`lucide-react`, which is already a
bundled dependency** (`DashboardChatCard.tsx:6`, `KPIWidget.tsx:3`) — no CDN, no new package, no
build-time fetch. No hosted fonts were proposed anywhere in this report; the self-hosted `@font-face`
setup at `kuloko-theme.css:19-90` is recorded as a strength and must stay.

---

## 9. Triage table

Owner key: **UX2.1** = implement in the follow-up WP · **backlog** = real but not next ·
**won't-fix** = leave as is · **Mub** = decision required before anyone touches it.

| # | Finding | Sev | Suggested owner |
|---|---|---|---|
| F1 | Focus invisible app-wide; `outline: none` removes the default | 4 | **UX2.1** — do first |
| F2 | Workflow canvas nodes/edges pointer-only | 3 | UX2.1 |
| F3 | Workflow-library and audit rows pointer-only | 3 | **UX2.1** — small fix, big unblock |
| F4 | Overlays: no Escape, no focus trap, no dialog role | 3 | **UX2.1** — template exists in AboutModal |
| F5 | Placeholder-as-label on 30+ inputs | 3 | UX2.1 (start with ModelsScreen + composer) |
| F6 | No Enter-to-send in the chat composer | 3 | **UX2.1** — highest frequency-per-line |
| F7 | `kubectl`/`git pull` in end-user error text | 3 | **UX2.1** — also removes stale K3s guidance |
| F8 | Errors in 11px chips; never announced; success≡error | 3 | UX2.1 (presentation only — see §7.3) |
| F9 | Unsaved work discarded in four editors | 3 | UX2.1 |
| F10 | Prompt-picker search resets selection and variables | 3 | **UX2.1** — two-line fix |
| F11 | Backspace deletes a node, no confirm, no undo | 3 | UX2.1 |
| F12 | Canvas clips nodes out of reach | 3 | UX2.1 |
| F13 | Audit filter: request per keystroke, table blanks | 3 | UX2.1 |
| F14 | One-time credentials: no copy, not announced | 3 | **UX2.1** (QR rejected — §8.1) |
| F15 | "Save changes" claims success while writing nothing | 3 | **UX2.1** — false success on a security surface |
| F16 | Bare `.k-btn` renders black; same classes on `<Link>` invisible | 3 | UX2.1 |
| F17 | Two design systems ship side by side | 3 | backlog — scoped migration, not a fix |
| F18 | Profile page: duplicated identity, nested card, double container | 3 | UX2.1 |
| F19 | Brief renders above the table that launched it | 3 | UX2.1 |
| F20 | Four contrast failures (worst 2.56:1) | 2 | UX2.1 for non-chip colours; **Mub** for `k-chip` (§7.2) |
| F21 | `opacity` as sole disabled/inactive cue | 2 | UX2.1 |
| F22 | Emoji as nav icons, accessible names, state | 2 | UX2.1 for `aria-label`s; backlog for icon consolidation |
| F23 | Native `title` for meaning; Radix Tooltip unused | 2 | UX2.1 for `aria-describedby`; backlog for the swap |
| F24 | `window.confirm` × 10 vs one in-app modal; policy unguarded | 2 | UX2.1 |
| F25 | Tables: no scroll container, no `scope`, no caption | 2 | UX2.1 |
| F26 | Six orphaned components carrying jargon and defects | 2 | UX2.1 — decide delete-or-keep and record it |
| F27 | One failure shows as three errors, one in the chat list | 2 | UX2.1 (presentation only — see §7.3) |
| F28 | No cancel for query or 1–15 min agent runs | 2 | backlog — needs an API/abort decision |
| F29 | Assistant messages have no timestamp | 2 | UX2.1 |
| F30 | Disabled buttons never say why | 2 | UX2.1 |
| F31 | Missing empty states in three places | 2 | UX2.1 |
| F32 | No `prefers-reduced-motion` | 1 | UX2.1 — four lines |
| F33 | Touch targets below 44px (worst 7×7) | 1 | backlog unless a touch panel is a target deployment |
| F34 | Copy and layout residue (a–f) | 1 | UX2.1 for (b)(c); backlog for the rest |
| §7.1 | Label association inside the compartment picker | — | **Mub** — C2-β |
| §7.2 | `k-chip` contrast change repaints trust signals | — | **Mub** — WP-C5 / WPA-3 / WP1a-3 |
| §7.3 | Plain-language error mapping touches refusal text | — | **Mub** — D4 / C6.1 / C6.2 |
| §8.1 | QR code for TOTP | — | **won't-fix** (dependency) |
| §8.2 | CDN icon library | — | **won't-fix** (dependency) |

### Suggested sequencing for a WP-UX2.1

One coherent slice at a time, cheapest-first within each:

1. **Keyboard and focus** — F1, F3, F6, F22's `aria-label`s. Small, mechanical, and it converts the
   app from unusable-without-a-mouse to usable.
2. **Don't lose the user's work** — F9, F10, F11, F15. All data-loss or false-success.
3. **Say what happened** — F4, F8, F14, F27, F30, F31.
4. **One visual vocabulary** — F16, F20, F21, F25, then F17 as a scoped migration.
5. **The rest** — F2, F12, F13, F18, F19, F23, F24, F26, F29, F32, F34.

Nothing in §7 moves until Mub decides.

---

*Audit performed 2026-08-10 against `9a5ca34` on `phase1b-value`. Evaluate-only: no file under*
*`ui/`, `backend/`, or `tests/` was modified. This report is the only artefact.*

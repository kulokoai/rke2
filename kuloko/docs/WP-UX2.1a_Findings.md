# WP-UX2.1a — findings and implementation record

**Branch** `phase1b-value` · on top of `c2781f1` (the W1 step-42 fixture) ·
**local commits only, never pushed.**
**Brief:** `docs/WP-UX2.1a_HonestSignals2_Kickoff.md`, with the two dated corrections in its §1 and §6.4.
**Prior art:** `docs/WP-UX2.1a_Assumptions_Confirmed.md` (the §8 confirmations, 2026-08-11) and
`docs/WP-UX2.1a-0_Findings.md` (`a7f79df`, the server-side security fix).

---

## 0. What was already true before this WP started

**α's server half shipped separately, as `a7f79df` (WP-UX2.1a-0).** The brief's §1 premise — *"the guard
is doing its job, correctly"* — was **false**: `PUT /api/groups/{All Users}/permissions` returned **200
and wrote**. Assumptions §8.1 measured it, Mub split the WP, and the guard landed as a security fix.
Every group writer now calls `reject_system_group` / `reject_everyone_group`.

**So this WP is smaller than briefed.** Acceptance lines 1 and 2 are asserted here as **non-regression**,
not built. They are covered for real by `tests/wp4_rbac.py` (409 + no row + no audit row, each with a
non-system positive control), which runs inside the acceptance suite's Part 1.

---

## 1. What was built

### α — the UI half only: a system group refuses *visibly*, not just really

`GroupsScreen` presented `All Users` and `Administrators` as fully editable and then reported
`Saved "<group>"`. Since `a7f79df` the server refuses, so the same click now surfaces a **raw 409** —
still not an honest signal, just a differently-shaped one.

**The one-line cause, and it is worth recording.** The screen already computed a `locked` flag. Its only
consumer was:

```tsx
disabled={busy || locked && isAllUsers && isAdministrators}
```

`isAllUsers && isAdministrators` can **never** be true — a group is one or the other. So Save was never
disabled on that path. The flag existed, the intent existed, and the expression negated both.

**Fixed:**
- `locked` is now `Boolean(selected?.is_system)` — the server's own column, the same predicate
  `reject_system_group` uses, so the UI cannot drift by learning a new group name. (It was a pair of
  name comparisons.)
- Permission checkboxes, the clearance-ceiling select, the user-member and agent-member checkboxes and
  **Save** are all disabled for a system group, each with the reason on hover.
- One visible reason, stated once, next to the controls: **"System groups can't be modified."** plus
  which rule applies (Administrators hold everything by definition; All Users holds nothing by seed).
- `saveChanges()` returns early when `locked` — belt to the server's braces.

### β — one dirty-state mechanism, six sites

`ui/src/lib/useDirtyState.ts` + `ui/src/components/ui/UnsavedBadge.tsx`. Assumptions §8.3 established
there was **nothing to reuse** (zero hits for `isDirty`/`dirty`/`unsaved`/`beforeunload`/`hasChanges`
outside tests; the workflow builder's `loaded` is a load-completion flag, not a dirty flag).

Shape, and why:
- `dirty` is a **diff against a captured baseline**, not a "user touched something" flag. Type a
  character and delete it and the form is clean again. A flag that cries wolf gets ignored.
- `confirmDiscard()` guards **destructive navigation only** — cancel, close, navigate away, overwrite.
  Never every interaction. Returns `true` when it is safe to proceed.
- **No `beforeunload`**, per β. Asserted by test.
- `stableStringify` is Set-aware and key-order independent, because `GroupsScreen` holds `Set`s of ids
  and the workflow definition's key order is not stable. A naive `JSON.stringify` would report those as
  changed when they are not — false dirty is the failure mode that kills the whole feature.

The six sites, per Assumptions §8.2:

| # | Site | File | What changed |
|---|---|---|---|
| 1 | canvas `← Library` | `WorkflowBuilderScreen.tsx` | guarded; baseline captured on load, re-captured on save |
| 2 | builder `← Library` | `PromptBuilderScreen.tsx` | still a real `<Link>`; the confirm cancels navigation via `preventDefault` |
| 3 | groups selection change | `GroupsScreen.tsx` | guarded; **and** the sync effect no longer clobbers unsaved edits on a background `users` refresh |
| 4 | version "Load into editor" | `PromptBuilderScreen.tsx` | guarded, with its own wording — "leave" is the wrong verb for an overwrite in place |
| 5 | picker search resets selection | `PromptPickerModal.tsx` | **root cause removed** — see below |
| 6 | picker clears filled values | `PromptPickerModal.tsx` | guarded on user-initiated prompt change and on close |

**Site 5 had a root cause worth naming.** `search` was in the load effect's dependency array, so **every
keystroke refetched the entire prompt list** and reset the selection to `prompts[0]`, which effect 6 then
used to wipe the user's filled-in values. The fetch does not use `search` at all —
`listPrompts({ scope: "all" })` is unfiltered and the narrowing happens client-side in `filteredPrompts`.
Removing it fixes the discard *and* stops a request per keystroke. A test pins it so it cannot come back.

Sites 3 and 5 both needed a dependency-array correction as a **prerequisite** to the guard: a confirm is
useless if a background effect discards the work without a click. Assumptions §8.3 predicted this for
site 3.

### γ — the dashboard failure copy

Two blocks in `KulokoChatShell.tsx` told **any** user who picked Output → Dashboard to run
`git pull && ./auto/deploy.sh` and two `kubectl -n rag logs …` invocations. §8.4 confirmed the surface is
genuinely end-user-facing — an ordinary assistant bubble, no permission gate, no admin branch.

Replaced with copy that names **no infrastructure at all** — not the orchestrator, not the model runner,
not `docker compose` either (the brief's explicit trap: do not swap one stale runbook for another):

> Dashboard output is unavailable at the moment. Your question was not lost — switch Output back to Text
> to see the answer. If dashboards keep failing, contact your Kuloko administrator.

The operational detail did not vanish; it moved off the user's screen to a `console.warn` breadcrumb
(message id, model, parse error) — the only place a browser-side component can put it, and terse enough
to be a pointer to the container logs and audit trail rather than a runbook.

### δ — untouched, and pinned

The locked wordings and the §3-δ deliberate-by-design register were not modified. Both UX1 strings are
now asserted **byte-identical** by test, and there is a tripwire asserting β never grows into
`IngestPanel.tsx` / `UploadCue.tsx` — where the **absent** upload cue is the security property.

---

## 2. Finding: `WP-UX2.1a_Assumptions_Confirmed.md` §8.4 was wrong about the γ grep 🚩

§8.4 states:

> `grep -rniE "kubectl|deploy\.sh|namespace rag|-n rag" ui/src/` currently returns these two blocks and
> nothing else, so §6.6 is achievable as a clean scripted line.

**It returns two more files.** Measured at `c2781f1`:

| File | Line | User-facing? |
|---|---|---|
| `lib/chat/historyLimits.ts` | 1 | **No** — a header comment describing where a build-time constant comes from |
| `lib/api/queryStreamClient.ts` | 187 | **Yes** — *"…Node-RED flows may need redeploying (`git pull && ./auto/deploy.sh`). Check node-red and ollama pod logs…"* |
| `lib/api/queryStreamClient.ts` | 196 | **Yes** — *"…Redeploy with `git pull && ./auto/deploy.sh` and check node-red / ollama logs."* |

**Not stale — wrong when written.** `queryStreamClient.ts` last changed at `f373bc5` (2026-08-02), nine
days *before* §8.4. The likely cause is that the grep was eyeballed for `kubectl` hits and the
`deploy\.sh` alternation was not carried through.

### 🚩 ESCALATED, NOT FIXED — Mub's call

Those two strings are the **same defect class as γ** and are shown to end users. But
`ui/src/lib/api/queryStreamClient.ts` is on `WP-UX2_DesignAudit_Kickoff.md` §3-β's **out-of-scope** list
("UX1-ε: the single 401 interceptor"), and §3's **UX2-γ** rule is explicit: *a finding that touches an
out-of-scope surface is ESCALATED, never implemented.* So it was left alone.

The carve-out's stated *reason* is the 401 interceptor, which these two strings do not touch — so this
may well be a case where the register names a file more broadly than the property it protects. **That is
a scope decision, not an implementation one.**

**It is not hidden.** `ui/src/__tests__/honest-copy.test.ts` carries a named, single-entry allowlist and
a second test asserting **the allowlist has not grown** — so acceptance line 6 passes honestly, states
what it is excluding, and fails the moment anything else acquires an ops string. An invisible allowlist
is how "we grepped and it was clean" becomes untrue.

---

## 3. Where each acceptance line is asserted

`docs/checkpoint_wp_ux2_1a.sh` delegates rather than duplicates (CLAUDE.md §6 step 4: extend the right
existing test rather than add a script that rots unrun).

| §6 line | Asserted in | Status |
|---|---|---|
| 1 — α server refusal, no rows, audited denial | `tests/wp4_rbac.py` (suite Part 1) | non-regression, shipped `a7f79df` |
| 2 — α positive control (non-system writes) | `tests/wp4_rbac.py` | non-regression |
| 3 — α UI disabled + visible reason, no enabled Save | `ui/src/__tests__/system-group-locked.test.tsx` (9) | **new** |
| 4 — system-group invariants unmodified | `tests/smoke_phase0.sh:168-171` *(not `checkpoint_wp_c0.sh` — it carries none)* | non-regression |
| 5 — β one mechanism, six sites | `ui/src/__tests__/dirty-state.test.tsx` (17) | **new** |
| 6 — γ scripted grep | `ui/src/__tests__/honest-copy.test.ts` | **new**, with the escalation named |
| 7 — δ locked strings byte-identical | `ui/src/__tests__/honest-copy.test.ts` | **new** |
| 8 — full regression | CLAUDE.md §4, recorded in handoff §9a | see §9a |

**Positive control discipline.** `system-group-locked.test.tsx`'s first test proves a **non-system**
group is still fully editable and still saves — without it every "disabled" assertion below it could
pass because the screen was broken outright. The α UI tests were additionally **negative-controlled**:
restoring the original `disabled={busy || locked && isAllUsers && isAdministrators}` expression makes
2 of the 9 fail, so they demonstrably catch the defect rather than merely agreeing with the fix.

---

## 4. Hand check — REQUIRED, and short

No script can assert the thing the whole finding was about: a success message appearing where nothing
happened. `docs/WP-UX2.1a_HandCheck.md`.

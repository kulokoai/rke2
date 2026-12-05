# WP-UX2.1a-1 §8 — assumptions confirmed against HEAD (`3100f75`), 2026-08-17

**Brief:** `docs/WP-UX2.1a-1_Remediation_Kickoff.md` · **Source of findings:**
`docs/WP-UX2.1a_HandCheck_Findings.md` F1, F2, F4.

**Verdict: the WP is justified and was built — but F1 and F2's EVIDENCE is invalid, and F1's fix is
needed for the opposite reason to the one recorded.** Details in §8.0, which is a stop-and-report item
that changes how the sheet's ✅ marks should be read.

Preamble state: branch `phase1b-value` at **`3100f75`**, level with `origin/phase1b-value`, 16 containers
up (13 healthy + caddy/qdrant/static-files, which carry no healthcheck by design). Nothing pushed.

---

## 8.0 🚩 STOP AND REPORT — the hand check ran against a UI bundle built BEFORE `3100f75`

**None of WP-UX2.1a's UI changes were in the running app when the sheet was worked through.** So the
2026-08-17 session did not test WP-UX2.1a. It tested WP-UX2.

### How it was caught

F1 quotes the on-screen reason as:

> *"Administrators hold every permission by definition; the checklist is read-only."*

That string was **deleted** by `3100f75`. It is the `isAdministrators ? <p className="k-muted">` block
that α replaced with *"System groups can't be modified. …"*. A tester cannot quote a string that is not
in the build.

### The proof, three independent ways

| Evidence | Result |
|---|---|
| `ragtiny-ui:latest` image created | **2026-08-14 13:39 PDT** |
| `kuloko-rag-ui` container created | 2026-08-14 20:39 UTC |
| `3100f75` committed | **2026-08-15 17:02 PDT** — *a day after the image* |

And grepping the **served** bundle inside the container (`/app/.next`):

| String | Belongs to | Present in served bundle? |
|---|---|---|
| `System groups can't be modified` | UX2.1a α | **NO** |
| `Unsaved changes` | UX2.1a β (`UnsavedBadge`) | **NO** |
| `Dashboard output is unavailable` | UX2.1a γ | **NO** |
| `checklist is read-only` | **pre-UX2.1a** α wording | **YES** (3 files) |
| `kubectl -n rag logs` | **pre-UX2.1a** γ copy | **YES** (3 files) |

The old strings are present and every new one is absent. Conclusive.

### What this invalidates, and what it does not

- **INVALID: the sheet's ✅ on Part A steps 5–6** (*"checklist is correctly disabled with a good
  reason"*). That describes the **old** behaviour. Whether α's *new* disabled state and its new reason
  render correctly is **still unverified at pixels.**
- **INVALID as evidence: F1's symptom** (an enabled Save producing `Saved "Administrators" — changes take
  effect immediately.`). That is the pre-`3100f75` screen exactly. In current source Save is
  `disabled={busy || locked}` and `saveChanges()` returns early on `locked`, so neither the enabled
  button nor the banner is reachable.
- **INVALID as evidence: F2's symptoms** (no badge anywhere, Prompt Library showing no indicator). The
  bundle contains no `UnsavedBadge` at all, so nothing could have shown.
- **STILL VALID: F1's and F2's CONCLUSIONS**, for reasons that survive the stale build — see §8.1 and
  §8.3. This is why the WP was built rather than returned.
- **STILL VALID: Part B / W1 step 42.** It exercises the compartment picker's *data*
  (`GET /api/compartments` → `assignable_compartments`) on `IngestPanel`, which neither `3100f75` nor
  `c2781f1` modified. The build is irrelevant to it. **Step 42 stays closed.**
- **STILL VALID: F4, F5, F6, F7, F8.** None depends on the UI build (F5–F7 are about the *old* bundle's
  markup, but the same markup is still in source — `3100f75` did not touch the row grid, the slug
  catalogue or the agent roster).

### Action taken

**The UI was rebuilt as part of this WP** so the re-run tests real code. Recorded in §9a. **The sheet's
Part A must be re-run from scratch** — not "re-run the failed steps", because the passed ones were
measured against different code.

---

## 8.1 What does Save currently submit for a system group? **Nothing at all — and that is the real defect.**

Measured in source at `3100f75`, `GroupsScreen.tsx`:

```tsx
disabled={busy || locked}          // Save button
if (locked) return;                // first line of saveChanges()
```

So the answer to the brief's question — *"all three payloads, or some?"* — is **none**. F1's symptom is
unreachable in current code.

**But the brief's α′ is still right, and my `3100f75` was wrong in the opposite direction.** The server
permits exactly one of the three writers on `Administrators`:

| Writer | `Administrators` | `All Users` | Guard |
|---|---|---|---|
| `PUT /members`, `user_ids` **populated** | **200, WRITES** | 409 | `reject_everyone_group` only |
| `PUT /members`, `user_ids` **empty** | 409 *"cannot be emptied"* | 409 | explicit |
| `PUT /members`, `agent_ids` present | 409 | 409 | `reject_system_group` (WP-A1 δ) |
| `PUT /permissions` | 409 | 409 | `reject_system_group` |
| `PUT /ceiling` | 409 | 409 | `reject_system_group` |

`groups.py:180-182` says so in as many words: *"a populated PUT against Administrators is the intended
admin-management path (enumeration writer #4, 'as designed')"*.

**`tests/wp4_rbac.py:221` does not contradict this** — it sends `{"user_ids": []}` and is labelled
*"emptying Administrators → 409"*. Nothing in the suite ever tested a **populated** members PUT against a
system group, which is why over-blocking it in the UI passed 384 assertions.

**So `3100f75` removed a legitimate, server-supported capability** — editing `Administrators`'
membership. That is exactly what the tester's note protested:

> *"There has to be a 'Save' button here otherwise how would you change the permission for any users."*

α′ as briefed is therefore correct and is what was built: keep Save, submit **only** the members payload
on a system group, and report per writer.

## 8.2 Where does the per-writer result come from? **The UI already knows. No API change needed.**

The three writers are **three separate `PUT`s** issued sequentially by `saveChanges()` —
`/permissions`, `/members`, `/ceiling`. There is no combined endpoint and no aggregate response, so
nothing needs to "say more": the UI decides which calls to make and can therefore report each
truthfully without inferring anything.

This is the good outcome of the brief's §8.2 fork — no client-side faking, and no API surface change.

## 8.3 How does the left nav navigate? **All `next/link`. Interception must be at the anchor, not per screen.**

`AppSidebar.tsx` uses `<Link>` (from `next/link`) for **every** destination — 10 nav buttons
(`/prompts`, `/agents`, `/workflows`, `/documents`, `/admin/users`, `/admin/groups`,
`/admin/compartments`, `/admin/models`, `/admin/audit`, `/profile`) plus per-conversation history links.
No plain anchors, no `router.push` in the nav itself.

Programmatic navigation exists in exactly two places, and they must be treated differently:

| Site | Call | Guard? |
|---|---|---|
| `AppSidebarShell.tsx:60` — New chat | `router.push` | **yes** — it is a nav action on a button, not an anchor |
| `PromptBuilderScreen.tsx:240` — after create | `router.replace` | **NO** — this is the screen's own save path; blocking it would prompt on success |

**F2's diagnosis is confirmed:** nothing in `3100f75` intercepts a route change. `useDirtyState`'s
`confirmDiscard` is wired only into in-component handlers (`← Library`, group switch, modal close). A
`<Link>` click bypasses all of it.

**Interception point chosen: `AppSidebarShell`**, which wraps `{children}` on all 12 screen routes and is
the only component every nav-reachable screen has in common. One capture-phase document click listener
plus a blocker registry; `useDirtyState` registers itself, so **all six existing sites inherit the guard
with no per-screen code** — the UX1-ε single-interceptor discipline the brief asks for.

*Known limitation, deliberately not half-implemented:* the browser **back button** is not intercepted.
Doing it without `beforeunload` (forbidden by β) means reacting to `popstate` after history has already
moved and pushing a compensating entry, which produces a visibly broken history stack. Logged rather
than faked.

## 8.4 Which sites use `useDirtyState`, and do all of them leave via the nav? **Four files, six locations. All six are nav-reachable.**

| # | Site | File | Nav-reachable route |
|---|---|---|---|
| 1 | workflow canvas `← Library` | `WorkflowBuilderScreen.tsx` | `/workflows` |
| 2 | prompt builder `← Library` | `PromptBuilderScreen.tsx` | `/prompts/builder` |
| 3 | groups selection change | `GroupsScreen.tsx` | `/admin/groups` |
| 4 | version "Load into editor" | `PromptBuilderScreen.tsx` | `/prompts/builder` |
| 5 | picker search resets selection | `PromptPickerModal.tsx` | `/` (chat) |
| 6 | picker clears filled values | `PromptPickerModal.tsx` | `/` (chat) |

All six sit on a route with the sidebar, so all six are covered by the single interception point.

**One correction to F2.** Its second bullet — *"Prompt Library: no unsaved indicator at all"* — is a
true observation but **not a defect. `PromptLibraryScreen` has nothing unsaved-able**: its state is
`scopeFilter`, `category`, `search`, `preview`, `confirmDelete`, `busy` — filters and a preview, no
editable record. A list screen with no pending work correctly shows no indicator; adding one would be
the false-positive β explicitly avoids. The screen reached *from* the library — the **Prompt Builder** —
is site 2 and is guarded. Acceptance line 8 is satisfied that way, and this is flagged rather than
silently reinterpreted.

## 8.5 Is a genuinely text-free document available for γ′? **The 15 rows exist; the FILES are gone. A fixture had to be created.**

`SELECT status, count(*) FROM ingest_files GROUP BY status` → `finalized` 429, **`skipped_empty` 15**.
So F4's "15 documents already known to be `skipped_empty`" is accurate as a *record*.

But the paths those rows carry no longer resolve:

```
ls: /mnt/data/shared/rag-files/pending/wcglp_E-page-003.pdf: No such file or directory
ls: /mnt/data/shared/rag-files/pending/wcglp_E-page-004.pdf: No such file or directory
```

`ingest_files.filepath` is a historical record of where a file *was*; the files were swept. None of the
15 has a `document_classifications` row either, so they are not in the register and cannot be
re-uploaded from the box.

**So γ′ needs a purpose-built fixture, which is arguably better:** `tests/fixtures/no-content-fixture.pdf`
is a hand-constructed, single-page PDF containing **one vector rectangle and no text operators and no
raster image** — so it yields nothing whether or not OCR runs. Generated by a committed script
(`tests/make_no_content_fixture.py`) so it is reproducible rather than an opaque binary. Verified below
to reach `skipped_empty`.

---

## Summary — what each finding turned out to be

| Finding | Evidence | Conclusion | Built? |
|---|---|---|---|
| F1 | **invalid** (stale build; symptom unreachable in source) | **valid, inverted** — `3100f75` over-blocked and removed permitted members editing | **yes**, α′ |
| F2 | **invalid** (stale build; no badge existed to see) | **valid** — no route-change interception exists in source | **yes**, β′ |
| F4 | valid | valid; the named fixtures are gone, a new one was made | **yes**, γ′ |
| Part B / step 42 | valid — build-independent | **stays closed** | n/a |

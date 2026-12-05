# WP-UX2.1a-1 — findings and implementation record

**Branch** `phase1b-value` · on top of **`3100f75`** · **local commits only, never pushed.**
**Brief:** `docs/WP-UX2.1a-1_Remediation_Kickoff.md` ·
**Assumptions:** `docs/WP-UX2.1a-1_Assumptions_Confirmed.md` (read §8.0 first) ·
**Source findings:** `docs/WP-UX2.1a_HandCheck_Findings.md` F1, F2, F4.

---

## 0. 🚩 The headline finding, and it is not in the brief

**The 2026-08-17 hand check tested a UI bundle built on 2026-08-14 — a day before `3100f75`.** It did
not test WP-UX2.1a at all. Full proof in `_Assumptions_Confirmed.md` §8.0; the short version is that the
served bundle contained the **old** strings (`checklist is read-only`, `kubectl -n rag logs`) and **none**
of WP-UX2.1a's, and F1 quotes the old reason string verbatim — which is only possible if it was on screen.

**Why this is worth more than the three code fixes:** the project's standing lesson is *"scripts assert
what the API returns; only a person sees what the screen says."* This session adds a second one, which
is sharper: **a hand check is only evidence about the build it ran against, and nothing in the process
verified which build that was.** Five sessions of hand checks have been trusted without that check.

**Consequences, stated precisely:**

| | Status |
|---|---|
| F1's **symptom** (enabled Save + `Saved "Administrators" …`) | **invalid as evidence** — unreachable in `3100f75` source |
| F1's **conclusion** (Save must stay, report per writer) | **VALID — and `3100f75` was wrong in the opposite direction.** See §1 |
| F2's **symptoms** (no badge anywhere) | **invalid as evidence** — no `UnsavedBadge` existed in that bundle |
| F2's **conclusion** (no route-change interception) | **VALID** — confirmed absent in source. See §2 |
| Sheet Part A steps 5–6, marked ✅ | **invalid** — they described the *old* behaviour; α's new state was never seen |
| F4 (`no-content` fixture invalid) | **valid**, build-independent. See §3 |
| Part B / W1 step 42 | **VALID and stays closed** — build-independent (server-side picker data) |
| F5, F6, F7 | valid; the same markup is still in source, unchanged by either commit |

**Mitigations shipped:** the UI was rebuilt and the served bundle verified string-by-string (§4); the
hand-check sheet now opens with a bundle-freshness check and a one-command way to run it.

---

## 1. α′ — `3100f75` removed a capability the server supports

**This is the important correction, and no test caught it.**

The server permits exactly one of Save's three writers on a system group:

| Writer | `Administrators` | `All Users` | Guard |
|---|---|---|---|
| `PUT /members`, `user_ids` **populated** | **200, WRITES** | 409 | `reject_everyone_group` only |
| `PUT /members`, `user_ids` **empty** | 409 *"cannot be emptied"* | 409 | explicit |
| `PUT /members`, `agent_ids` present | 409 | 409 | `reject_system_group` (WP-A1 δ) |
| `PUT /permissions` | 409 | 409 | `reject_system_group` |
| `PUT /ceiling` | 409 | 409 | `reject_system_group` |

`groups.py:180-182` states it outright: *"a populated PUT against Administrators is the intended
admin-management path (enumeration writer #4, 'as designed')"*.

`3100f75` did `disabled={busy || locked}` on Save and `if (locked) return;` in `saveChanges()`. **That
blocked all three, including the permitted one** — so an administrator could no longer add or remove an
administrator through the product. The tester's protest was exactly right.

**Why 384 suite assertions and 12 green checkpoints missed it:** `tests/wp4_rbac.py:221` sends
`{"user_ids": []}` and asserts *"emptying Administrators → 409"*. **Nothing in the suite has ever sent a
POPULATED members PUT against a system group.** Over-blocking it in the UI was invisible to every gate.
This is the same shape as WP-UX2.1a-0's original hole — *the guard was missing precisely where the test
was absent* — inverted: **the UI over-guarded precisely where the test was absent.**

### What was built

- One predicate per writer, named after it, mirroring `group_guards.py`: `canWritePermissions`,
  `canWriteCeiling`, `canWriteMembers` (`!isAllUsers` — Administrators IS editable), `canWriteAgentMembers`.
- **Save is not hidden and not disabled on `Administrators`.** It is disabled only on `All Users`, where
  every writer really is refused.
- The permission and ceiling payloads are **not sent at all** on a system group — asserted on the
  *request*, not the outcome.
- `agent_ids` is gated on `canWriteAgentMembers` rather than relying on the checkbox being disabled,
  because it rides the same PUT and a 409 would take the permitted members write down with it.
- **Per-writer reporting:** *"Members updated for "Administrators". permissions unchanged — system
  group."* The old blanket sentence is asserted **absent** by test.
- The on-screen reason no longer claims a system group is wholly immutable — it says what is fixed
  (permissions, ceiling) and that membership is editable. Claiming "can't be modified" next to a working
  members editor was the half of F1 that misled the tester.

## 2. β′ — the mechanism existed and nothing invoked it

The nav is `next/link` end to end (10 destinations plus conversation links). A `<Link>` click never
reaches an in-component handler, so `confirmDiscard` was never called on the way people actually leave.

**Built:** `ui/src/lib/navigationGuard.tsx` — one capture-phase document click listener plus a blocker
registry, mounted once in `AppSidebarShell` (the only component all 12 nav-reachable routes share).

**The design decision that matters:** `useDirtyState` registers **itself** with the guard. So all six
existing sites inherited route protection with **zero per-screen changes**, and site seven will too. A
`<GuardedLink>` wrapper would have meant editing every call site and being forgotten at the eleventh —
the same argument that made the hook shared in the first place.

Care taken: modified clicks (open-in-new-tab), non-primary buttons, downloads, `target`, external
origins and same-URL clicks are all passed through; blockers are registered **only while dirty**, so a
clean form costs nothing and never prompts; unmount unregisters. `router.push` cannot be seen by a click
listener, so the sidebar's **New chat** asks explicitly — *before* creating the conversation, so
declining leaves no orphan row.

**Still no `beforeunload`**, per UX2.1a-β, asserted by test in two places.

**Known limitation, deliberately not half-built:** the browser **back button** is not intercepted.
Without `beforeunload` that means reacting to `popstate` after history has already moved and pushing a
compensating entry, which leaves a visibly broken history stack. Logged rather than faked.

### The test gap that let F2 ship, and how it is closed

WP-UX2.1a added 38 specs; all passed while both real paths failed. They asserted the **hook** and the
**badge** — nothing asserted **navigation**. `navigation-guard.test.tsx` therefore drives a real anchor
click inside the real provider rather than calling `confirmDiscard()`, because asserting the hook's
return value would reproduce exactly the blind spot being fixed.

`checkpoint_wp_ux2_1a_1.sh` **runs the negative control every time**: it strips the registration line
from a copy of the hook, re-runs the β′ specs, requires them to go red, restores, and then re-asserts
green. `3100f75` did this by hand once; now it cannot rot.

## 3. γ′ — already automated; the gap was only pixels

**No fixture was committed, because a better one already exists.** `checkpoint_wp_ux1.sh:112-127` and
`:175-196` already generate a genuinely text-free PDF and assert the terminal state (`no_content 0`), the
register status (`no-content`), the locked wording verbatim, **and** the warning treatment (⚠ + amber,
not error, not ✓). That checkpoint was green in the `3100f75` sweep and is green again here.

Its fixture is better than the one drafted for this WP, and the reason is recorded in its own comment: a
**partial**-coverage image reads as a *figure*, so Docling emits a `![Image](...)` placeholder that the
chunker counts as text — a **full-page** raster is what a real scanned page is. That was learned by
measurement on that checkpoint's first run. A hand-rolled fixture was written, compared, and **deleted**
rather than committed (CLAUDE.md §6 step 4 — do not add a script that duplicates and rots).

**F4's residue is genuinely a hand check:** the checkpoint greps the locked string out of
`IngestPanel.tsx`; it cannot see whether that string is *rendered* for that document. Part C of the sheet
carries the generator command inline so the tester cannot repeat the `ScrabbleJo.pdf` mistake.

## 4. Bundle-freshness verification (the mitigation for §0)

After rebuilding `ragtiny-ui:latest` and recreating the container, the **served** tree was checked
string-by-string:

| String | Expected | Result |
|---|---|---|
| `Fixed by seed` | present | ✅ 4 files |
| `Membership IS editable` | present | ✅ 4 files |
| `Unsaved changes` | present | ✅ 10 files |
| `Dashboard output is unavailable` | present | ✅ 4 files |
| `checklist is read-only` | **gone** | ✅ 0 |
| `System groups can't be modified` (superseded by α′) | **gone** | ✅ 0 |
| `kubectl` in `.next/server` + `.next/static` | **gone** | ✅ 0 |

Two apparent anomalies, both resolved and neither a defect:

- **`kubectl` still appears in `/app/.next/cache/webpack/*.pack`** — webpack's *build cache*, not served
  code. Its source is the code **comment** in `KulokoChatShell.tsx` recording what γ removed. Served
  dirs are clean, which is the question that matters.
- **`Members updated` is absent as a literal** — correct. It is assembled at runtime from
  `wrote.push("Members")` and `" updated"`, which are both present.

- **`auto/deploy.sh` IS present in served code** — that is `lib/api/queryStreamClient.ts`, the
  **escalated, out-of-scope** file from WP-UX2.1a (§3-β carve-out; UX2-γ says escalate, never
  implement). Still named in `honest-copy.test.ts`'s single-entry allowlist, with a second test asserting
  the allowlist has not grown. **Unchanged and still awaiting Mub's decision.**

---

## 5. Where each acceptance line is asserted

| §6 line | Asserted in | New? |
|---|---|---|
| 1 — no permission/ceiling payload on a system group (on the **request**) | `system-group-locked.test.tsx` | **rewritten** |
| 2 — per-writer reporting, no blanket `Saved …` | same | **new** |
| 3 — members on a system group still save | same | **new** |
| 4 — non-system group unchanged (all three writers) | same (positive control) | **strengthened** |
| 5 — route change warns / stays / discards | `navigation-guard.test.tsx` | **new** |
| 6 — new-group path (sheet step 10) | same | **new** |
| 7 — clean form never warns | same | **new** |
| 8 — all six sites inherit it via the hook | `dirty-state.test.tsx` | **new** |
| 9 — negative control | `checkpoint_wp_ux2_1a_1.sh`, run every time | **new** |
| 10 — γ′ locked wording as a warning | `checkpoint_wp_ux1.sh:175-196` (pre-existing) + hand check Part C | non-regression |
| 11 — full regression | CLAUDE.md §4, recorded in handoff §9a | — |

**Superseded assertions carry a header**, per the C6.1 convention: `system-group-locked.test.tsx` opens
with a boxed supersession note explaining that four of its assertions were correct about `3100f75`'s code
and wrong about the appliance, and why.

---

## 6. Findings NOT addressed here (unchanged from the disposition table)

| # | Why not |
|---|---|
| F3 — user whole-set semantics on member save | Needs a guard-shape decision; `user_ids` is required so A1's absent-field fix does not transfer. **Note it is now more reachable, not less:** α′ deliberately re-enables the members editor on `Administrators`, which is the surface F3 describes. The `cannot be emptied` guard still holds, so the floor is one administrator. |
| F5 — seven slugs absent from the UI | Groups & Permissions screen WP |
| F6 — retired agents offered | same |
| F7 — broken row grid | same |
| F8 — single group-managing account | Mub, operational — and §0 makes it sharper: `admin` is now the only account that can perform Part A |

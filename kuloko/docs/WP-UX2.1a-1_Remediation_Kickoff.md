# WP-UX2.1a-1 — Finish α, land β on route changes

**Status:** **PROPOSED** — awaiting Mub lock.
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `3100f75`.
**Source:** `docs/WP-UX2.1a_HandCheck_Findings.md` F1, F2, F4 — found by hand check, all three invisible to
the 384 suite assertions and 12 green checkpoints that passed at `3100f75`.

---

## 1. Why this exists

WP-UX2.1a fixed the disabled state and built the dirty-state mechanism. The hand check found that **neither
reaches the user**:

- **α:** the checklist is correctly greyed, but an enabled **"Save changes"** remains and produced
  **`Saved "Administrators" — changes take effect immediately.`** The false attestation α exists to remove
  is still on screen.
- **β:** `useDirtyState` and `UnsavedBadge` exist and are unit-tested, but navigating away via the **left
  nav** discards work silently — including on the new-group path, where an admin ticked permissions on
  `UX2 Test`, left, and returned to `0 permissions` with no warning.

**Why the tests passed anyway:** 38 new vitest specs assert the hook and the badge. **Nothing asserts
navigation.** The mechanism works; it is never invoked by the way people actually leave a screen.

## 2. Objective

Make α's honesty and β's warning reach the user. **No enforcement change** — `a7f79df`'s server-side
refusals are correct and untouched.

## 3. Design decisions — PROPOSED

**α′ — one Save, two writers, honest about each. Do NOT hide Save. (RECOMMENDED.)**

The hand check established that Save on a system group is **legitimately needed** — it was used to edit
`Administrators`' membership, which is permitted and which worked. The defect is that the **same button
also submits permissions** (refused, 409) and reports **one blanket success**.

| Writer on a system group | Permitted? | What must happen |
|---|---|---|
| members | **yes** | submit, and report *"Members updated."* |
| permissions | **no** (409 since `a7f79df`) | **do not submit at all** — the controls are already disabled, so the payload must not carry them |
| ceiling | **no** (409) | same |

**Report per-writer, not once.** E.g. *"Members updated. Permissions unchanged — system group."* A single
`Saved …` covering a refused write is the defect.

*Rejected: hiding Save on system groups.* It would remove a capability that is legitimately used, and the
tester's own note — *"There has to be a Save button here"* — is the argument against it.

**β′ — intercept ROUTE CHANGES, not just in-component Cancel/Close. (RECOMMENDED.)**
The dirty-state confirm must fire when the user clicks the **left nav**, because that is how they leave.
Wire it at the navigation boundary so every screen using `useDirtyState` inherits it — **one interception
point, not one per screen**, the same discipline as UX1-ε's single 401 interceptor.

**Still no `beforeunload` prompt** (UX2.1a-β): unstyleable, fires on legitimate navigation, and users learn
to dismiss it.

**Cover the new-group path explicitly.** `+` creates the group immediately, then permission ticks are a
*separate* write — so a new group is the case most likely to lose work, and the one a new administrator
hits first.

**γ′ — retest `no-content` with a valid fixture. No code. (RECOMMENDED.)**
`ScrabbleJo.pdf` returned `Indexed — 2 chunks, searchable`, so step 18 never exercised the path. Use the
register's status filter (UX1-ζ, confirmed working) → **No content** → re-upload one of the 15 known
`skipped_empty` documents, and confirm the row reads **"No extractable text — this document won't be
searchable."** — a **warning**, never "failed", never a bare ✓.

## 4. What to build

- α′: strip the permission and ceiling payloads for system groups; per-writer result reporting.
- β′: route-change interception at the navigation boundary; verified on the new-group path.
- γ′: no code — a valid fixture and a retest.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| The seven missing slugs, the row grid, retired agents in the picker | The **Groups & Permissions screen WP** — larger, and F5 is functional not cosmetic |
| F3 — user whole-set semantics on member save | Needs a decision on the guard shape first; `user_ids` is required, so A1's absent-field fix does not transfer |
| F8 — the single group-managing account | Operational, Mub's |
| Any enforcement change | `a7f79df` is correct |

## 6. Acceptance criteria

1. **α′, the core assertion:** a Save on a **system** group sends **no** permission or ceiling payload —
   assert on the request, not just the outcome.
2. **α′ reporting:** the result names each writer's outcome; **no blanket `Saved …`** appears where a
   writer was refused.
3. **α′ members still work:** membership on a system group still saves (the capability the tester used).
4. **α′ non-regression:** a **non-system** group saves permissions, ceiling and members exactly as now.
5. **β′ route change:** with a dirty form, clicking the **left nav** warns; staying preserves the edit;
   confirming discards it. **Assert the navigation, not the hook** — that gap is why F2 shipped.
6. **β′ new-group path:** create a group via `+`, tick permissions, navigate away → warned. Sheet step
   10's exact failure.
7. **β′ clean form:** no warning when nothing is pending.
8. **β′ Prompt Library** covered by the same interception.
9. **Negative control:** removing the interception makes 5–8 fail. Prove the tests are not vacuous, as you
   did for α in `3100f75`.
10. **γ′:** a genuinely text-free document reads the locked `no-content` wording as a warning.
11. **Regression:** the full sweep per `CLAUDE.md` §4, compared against the handoff §9a; **append the new
    record to §9a.**

**Hand check required — Part A of `docs/HandCheck_UX2.1a_and_W1_Step42.md`, re-run as `admin`.** Cassie no
longer holds `groups.manage` (removed from `Administrators` during the last session) and cannot perform
Part A. **Part B does not need re-running** — step 42 passed validly and is closed.

## 7. Commit

```
WP-UX2.1a-1: finish alpha, land beta on route changes

- a Save on a system group no longer submits the permission or ceiling payload at
  all, and the result reports per writer. It previously showed one blanket
  'Saved "Administrators" - changes take effect immediately.' that was true about
  members and misleading about permissions in the same breath: one button, two
  writers, only one of them permitted
- Save is deliberately NOT hidden - membership on a system group is legitimately
  editable and was used that way during the hand check
- the unsaved-changes confirm now intercepts route changes, not just in-component
  Cancel/Close. The mechanism existed and was unit-tested; nothing asserted
  navigation, so clicking the left nav still discarded work silently - including
  on the new-group path, where ticked permissions vanished with no warning
- no-content retested with a valid fixture: the previous test document yielded
  extractable text and never exercised the path
- no enforcement change; a7f79df's refusals are correct and untouched
```

**Stop after the checkpoint is green and committed. Report back. Do not push.**

## 8. Assumptions to confirm before coding

1. **What does the Save handler currently submit** for a system group — all three payloads, or some? α′
   depends on the answer, and the fix may be smaller than it looks.
2. **Where does the per-writer result come from** — does the API already return per-writer outcomes, or
   does the UI infer success from a single status? If the latter, α′ needs the API to say more, and that is
   worth stating rather than faking in the client.
3. **How the left nav navigates** — Next.js `<Link>`, `router.push`, or plain anchors. The interception
   point differs, and mixed usage is likely; find them all.
4. **Which six sites use `useDirtyState`**, and whether all six leave via the nav. Report the list —
   β′ must cover every one, not just the two the hand check happened to try.
5. **Is there a genuinely text-free document available** for γ′? The register's `no-content` filter should
   list 15. Confirm one can be re-uploaded without disturbing the standing corpus.

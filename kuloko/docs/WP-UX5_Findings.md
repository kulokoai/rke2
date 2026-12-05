# WP-UX5 — Findings

**Branch:** `phase1b-value` · **On top of:** `ab37fd5` (ε landed separately at `d9eb8c6`)
**Date:** 2026-08-24
**Brief:** `docs/WP-UX5_AdminFloor_Kickoff.md` (revision 2 — α amended, see its §0)
**Assumptions:** `docs/WP-UX5_Assumptions_Confirmed.md`
**Source:** `docs/F8_AdminLockout_Incident.md` · `docs/Kuloko_Emergency_Admin_Access_Procedure.md`
**Checkpoint:** `docs/checkpoint_wp_ux5.sh` (21 checks) · `tests/ux5_floor_predicate.py` (12 cases) ·
`ui/src/__tests__/admin-floor-ui.test.tsx` (12 specs)

---

## 1. The correction that shaped the WP

Revision 1's α — *"fewer than two **and fewer than there are now**"* — **would not have prevented the
2026-08-22 incident.** Reconstructed from the audit log rather than from the brief's prose: the write
immediately before the incident (id 23104) and the incident itself (id 25842) both left
`Administrators` with `member_count: 1`, and nothing sits between them. It was a **1 → 1 swap**,
`{admin} → {Alba}`, which satisfies the count clause and passes.

Amended by Mub, 2026-08-24, to:

> refuse if `|A| < 2` **and** ( `|A| < |B|` **or** `B ⊄ A` )

**At the floor a current holder may never lose capability: keep or add, never swap or remove.** Every
other row of the decision table is unchanged, and nothing bricks — at one administrator you may still
add a second, which is also `add-before-remove`, the order the incident got wrong.

The `1 | 1 | allowed` row had been written down, reviewed and locked while the sentence directly
beneath it said *"at one administrator you can therefore only add"*. **A decision table is not a
proof.**

---

## 2. What shipped

| | |
|---|---|
| **α** | `backend/kuloko_api/admin_floor.py` — one predicate, one guard, **four** call sites. Counts active human principals holding `groups.manage`, appliance-wide. |
| **β** | `confirmMemberRemovals()` in `GroupsScreen` — one code path, three thresholds, count diffed from the loaded baseline. |
| **γ** | `StandingBanner` / `AdminFloorBanner`, mounted once in `AppSidebarShell`; count served on `GET /api/auth/me`, gated on `groups.manage`. |
| **ε** | Landed separately at **`d9eb8c6`** — it was independent of α. |
| **δ** | **Not built.** Held pending Mike. |

**No change to `group_guards.py`'s existing predicates.** α is additive and sits beside them.

### α's four call sites, all four now guarded

`WP-UX5_Assumptions_Confirmed.md` §1 enumerated these by probing the live API; the brief named three
and **group deletion was the fourth**.

| Route | Why it reaches the floor | Checkpoint line |
|---|---|---|
| `PUT /groups/{id}/members` | the incident's own route | 5a |
| `POST /users/{id}/deactivate` | guarded **self**-deactivation only | 5b |
| `PUT /groups/{id}/permissions` | strips `groups.manage` from a granting group | 5c |
| `DELETE /groups/{id}` | `group_members` **CASCADEs** | 5d |

**5c and 5d were not deferred, and should not have been.** They look safe today only because
`reject_system_group` protects `Administrators`, so the sole granting group cannot be stripped or
deleted. The moment a customer creates their own group holding `groups.manage` — **exactly what δ
proposes** — both routes remove administrators silently. Guarding them after δ would be guarding them
after the exposure.

**5b deserves its own note:** `deactivate_user` refused only *self*-deactivation. `users.manage` is a
separate delegable slug, and **WP-UX4 made it grantable through the UI**, so a principal holding
`users.manage` **without** `groups.manage` could deactivate the appliance's last administrator. The
checkpoint drives that route with a fixture actor holding exactly that combination.

### The guard observes the write rather than modelling it

Each call site snapshots the principals **before**, performs its write, and enforces **after**, inside
one transaction — so `after` is the real resulting state and the 409 aborts the transaction. This is
WP-A1 (A1-β)'s discipline applied to a guard: a check that models the write can drift from the write;
one that observes it cannot. Every refusal line asserts the rollback as well as the status code.

---

## 3. Why the arithmetic is unit-tested and the wiring is not

The floor counts appliance-wide, so **whether any given call crosses it depends on the ambient
population**. Measured on this box: **three** administrators, not one (§4 below). At three, no single
removal is refused, every route returns 200, and a checkpoint watching only for refusals would report
*"no refusal produced"* as a pass — the vacuous shape this project keeps hitting.

So:

- **`tests/ux5_floor_predicate.py`** pins the rule as arithmetic against injected before/after sets —
  no database, no ambient state, 12 cases including all six rows of the decision table. It also
  asserts the table is **two-sided** (6 refused / 6 allowed), so a guard stuck in either position
  fails it.
- **`docs/checkpoint_wp_ux5.sh`** pins the wiring — that each route calls the guard at all — by
  **parking** the fixture holders it does not want counted (deactivating `zz-smoke-*` accounts only,
  never `admin`) and restoring every one in its EXIT trap. It prints the parked list and the holder
  set before each phase.

### One case that cannot be tested end-to-end, stated rather than faked

**The 1 → 1 swap — the incident itself — is not reachable through the API on this box.** `admin` is
permanently active and must never be touched, so the only sub-two state reachable is exactly
`{admin}`; landing there while losing a holder is always `|A| < |B|`, which the count clause already
catches. **`B ⊄ A` only bites when `|A| == |B| == 1`, which requires `admin` not to be a holder.**

That case is carried by the predicate file, where it belongs. The checkpoint says so in its header
rather than asserting something weaker and calling it the incident.

---

## 4. REPORTED, NOT FIXED — the appliance has three administrators, and two are test residue

`Administrators` holds one member. **Capability-wise there are three**, and the extra two are
checkpoint fixtures that hold `groups.manage` through non-system groups:

| Principal | Granting group | Origin |
|---|---|---|
| `admin` | `Administrators` (system) | the real one |
| `zz-smoke-c4mgr-c4chk` | `zz-smoke-c4mgrgrp-c4chk` | `tests/wpc4_agent_setup.py` (WP-C4) |
| `zz-smoke-c4mgr-c51chk` | `zz-smoke-c4mgrgrp-c51chk` | `tests/wpc4_agent_setup.py` (WP-C5.1) |

**Why it matters beyond tidiness:**

1. **It changes γ's visible behaviour.** The banner keys on the capability count, correctly — so on
   this box it does **not** render, even though `Administrators` has a single member. On a customer
   appliance the count is a stable 1 and the banner shows.
2. **They are real administrative principals.** Their password is the published smoke password. On a
   dev box that is acceptable; the shape is worth seeing clearly.
3. **They come back.** `wp_teardown` sweeps `zz-smoke-*` and the acceptance suite's Part 1 teardown
   removes them, but the checkpoint sweep re-seeds them — so the count oscillates with the test cycle.

**Decision for Mub**, deliberately not taken here: whether the C4/C5.1 fixtures need `groups.manage`
at all, or whether a narrower slug would serve them. It changes γ's behaviour on this host and it is
not this WP's build.

**§5 answers the "need it at all" half: they do, today.** The fixtures are not over-granted — the API
offers no smaller grant that can place an agent in a group.

---

## 5. The ROOT CAUSE of §4 — agent membership has no slug of its own

**Mub, 2026-08-27.** §4 reported the symptom. This is why it happens, and it is not fixture sloppiness.

`PUT /api/groups/{id}/members` handles `user_ids` **and** `agent_ids` in one handler behind one
`groups.manage` gate (`groups.py:229-231`). There is no narrower permission for placing an agent in a
group, so **any fixture or service that needs to do it must be granted full group administration.**

Verified, not taken on trust:

| Claim | Evidence |
|---|---|
| one handler, one gate, both branches | `groups.py:229` `put_members(... Depends(require("groups.manage")))` |
| the fixture grants it for exactly this reason | `wpc4_agent_setup.py:16` — *"groups.manage (agent membership PUT)"*; the grant itself at line 55 |
| **there is no other write path** | the only writes to `agent_group_members` are `groups.py:301` (DELETE) and `:307` (INSERT), both inside `put_members` |
| why ONE file yields TWO administrators | `checkpoint_wp_c5_1.sh:14` re-runs `wpc4_agent_setup.py` under a second rid (`c51chk`) |

So the two smoke fixtures holding the published password become administrators **whenever the sweep
runs** — not because someone over-granted, but because the API offers no way to grant less.

**Candidate fix: a narrower `agents.membership` slug gating the `agent_ids` branch only.** The branch
is already separated for a different reason — WP-A1's δ applies `reject_system_group` to it alone
(`groups.py:252-256`) — so the seam exists; what is missing is a distinct capability behind it.

**This belongs with δ, and is deliberately not built here.** δ's open question is whether
`groups.manage` should remain `admin_only` and the single administrative capability; this is direct
evidence on that question, because it shows the slug is currently doing two unrelated jobs —
administering the appliance, and wiring an agent into a group. Splitting it narrows what δ has to
widen.

**Not urgent while the fixtures are dev-only.** On a customer appliance no such fixture exists, so
today this costs a misleading administrator count on MUBAI and a slug that is coarser than it needs
to be. It is a design note for δ, not a defect to chase.

---

## 6. Two implementation notes worth keeping

**`useOptionalAuth`.** β needs to know who you are to recognise that *you* are among the members being
removed. Switching `GroupsScreen` to `useAuth()` — which throws outside a provider — broke **28
specs across four files** at once, because they render the screen bare. Rather than rewrite four other
WPs' render trees, the provider gained a non-throwing accessor. The degradation is deliberately
one-directional: without `me` the screen cannot single out self-removal and falls back to the ordinary
confirmation — **it never skips a confirmation it would otherwise have shown.**

**β's count comes from the baseline, and that is load-bearing.** Negative control: replacing
`baseline − payload` with a count taken from the payload reddens **four** of the six β specs. The
payload is the *after* state, so a payload-derived count reports "removing 0" for the save that
removed everyone — which is precisely the 2026-08-22 shape, where the submitted checkbox state simply
became the membership and nothing said what had gone. The baseline is recomputed from `users` the same
way `agentMembersChanged` recomputes the agent baseline; `useDirtyState`'s baseline is unusable for
this because it is stored as an opaque `stableStringify()` string.

---

## 7. α is a targeted mitigation, not a cure — as §5 of the brief requires be said

**F3's general whole-set problem remains.** `PUT /members` still replaces the membership with whatever
the checkboxes said, and `user_ids` is a *required* field so WP-A1's absent-means-leave-alone idiom
does not transfer. α guards the **dangerous** case — the one where administrative capability would
fall below the floor — and β makes the rest **visible** by naming what is about to be removed before
it happens.

A save that removes nine ordinary members by mistake is still a save that removes nine ordinary
members. It now says so first.

---

## 8. Carried forward

- **δ — the second administrative principal.** Held pending Mike: does the bootstrap offer to create
  two administrators, and should `groups.manage` remain `admin_only`. **Not designed around here.**
- **A narrower `agents.membership` slug (§5), which belongs WITH δ.** `groups.manage` currently does
  two unrelated jobs — administering the appliance, and wiring an agent into a group — so it is
  evidence on δ's own question. Splitting it narrows what δ has to widen. Not urgent while the only
  affected principals are dev fixtures.
- **F3** — the general whole-set fix; needs a guard-shape decision.
- **The stale admin credential.** `ADMIN_SEED_PASSWORD` in `compose/.env` still returns 401. α makes a
  lockout much harder to cause; it does nothing about the recorded recovery credential being wrong.
- **Cache invalidation on direct database writes** — expected behaviour, documented in the emergency
  procedure §0/§3. A correct SQL recovery still looks like a failed one until the account
  re-authenticates.

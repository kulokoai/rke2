# WP-UX2.1a-0 — The missing system-group guard

**Status:** **PROPOSED** — awaiting Mub lock. **Security fix; small and self-contained.**
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `ce6fcb5`.
**Source:** `docs/WP-UX2.1a_Assumptions_Confirmed.md` §8.1 — found while confirming assumptions for
WP-UX2.1a, which is **blocked until this lands.**

---

## 1. Why this exists

`PUT /api/groups/{All Users}/permissions` **returns 200 and writes.** Proven by direct API call, not by
reading the handler:

```
BEFORE: []   PUT /api/groups/…/permissions {"slugs":["query.run"]}
HTTP 200     {"status":"ok","granted":["query.run"]}
AFTER : [query.run]
audit 20450 | group.permissions.updated | success=t | All Users | is_system=t
```

The guard exists — but only on three of five cells:

| Group | Writer | Today | Asserted by `wp4_rbac.py`? |
|---|---|---|---|
| Administrators | permissions | **409** ✅ | ✅ |
| Administrators | members | **409** ✅ | ✅ |
| All Users | members | **409** ✅ | ✅ |
| **All Users** | **permissions** | **200, WRITES** 🔴 | **❌ never** |
| **All Users** | **ceiling** | **200** 🔴 | **❌ never** |

**The hole in the suite predicted the hole in the guard.** The two cells never asserted are exactly the
two unguarded. That is the finding worth carrying beyond this WP.

**Why it is material.** `All Users` is real membership — 4 rows, 4 active users, every account on the
appliance. `admin_only` slugs are separately blocked, which bounds it, but the grantable set still
includes **`compartments.manage`, `documents.compartment`, `classification.downgrade`,
`documents.purge`, `documents.govern`, `documents.legalhold`.** An actor holding `groups.manage` can
therefore grant *every account on the box* the ability to create and retire compartments, retag
documents, down-classify, purge, and release legal holds — **logged as a routine success**, on the model
the handoff calls the spine of the product.

Not privilege escalation from an unprivileged position, and not a leak. **A missing enforcement guard on
the security-administration surface.**

*Two corrections recorded honestly:* WP-UX2's finding F15 says "the guard is doing its job, correctly" —
true for `Administrators`, false for `All Users`. UX2 was evaluate-only and UI-scoped, so it never called
the API; that reassurance was unfounded. `WP-UX2.1a`'s brief inherited it, and its §1/§2/§5 all rest on
"no enforcement change" — which is why this is split out rather than folded in.

## 2. Objective

Make **every** writer that can target a system group refuse, uniformly and audibly, and add the missing
assertions so the gap cannot reopen. Nothing else.

## 3. Design decisions — PROPOSED

**α — one guard, applied uniformly; reuse the existing refusal shape. (RECOMMENDED.)**
The three guarded cells already return **409**. Do not invent a new status, a new message, or a new
audit action for the two unguarded ones — find the existing check, extract it to a single helper
(e.g. `_system_group_or_409`), and apply it to **every** writer. One predicate, reused everywhere: the
discipline Phase C ran on, and the reason a fourth writer added next year inherits the guard for free.

**β — enumerate ALL writers first; the two found may not be all there are. (RECOMMENDED — do this before
writing code.)** §8.1 found permissions and ceiling by probing the two the UI exposes. **Grep for every
route that mutates a group or its relationships**, and test each against both system groups.

**Specifically and urgently: `PUT /api/compartments/{compartment_id}/groups/{group_id}`.** If a
compartment can be granted to `All Users`, then **every account on the appliance covers that
compartment** — a total bypass of the need-to-know model, achieved through a routine, audited grant.
That endpoint refuses on a deactivated compartment (C3, 409) but it is **not established that it refuses
a system group.** Check it first; if it is unguarded, this WP's severity rises and Mub should know
immediately.

**γ — the ceiling writer is guarded BEFORE it is tested. (RECOMMENDED.)**
§8.1 could only probe it idempotently (`{"code":null}` on an already-null ceiling), because a real write
would raise **every account's clearance ceiling**. So: implement the guard, *then* assert it returns 409.
**Never test the unguarded write path against `All Users`.** Test-after-fix is the only safe order here.

**δ — the assertions go in `wp4_rbac.py`, not a new checkpoint script. (RECOMMENDED.)**
`wp4_rbac.py:214–226` already asserts the three correct 409s. The two missing cells belong beside their
siblings — which also means they run inside `tests/acceptance_phase1.sh` **forever**, rather than in a
WP-scoped script nobody runs again. No new checkpoint file.

**ε — audit assertions use an ID WATERMARK, never a `ts` window. (RECOMMENDED — this is a harness
hazard, not a style preference.)** `audit_log.ts` is **app-stamped, not DB-defaulted, and runs ~2h54m
behind the DB's `now()`**. A query filtering `ts > now() - interval '15 minutes'` returns zero rows and
would "prove" a write was unaudited — precisely the vacuous-pass trap. Capture `max(id)` before the
action and filter `id > watermark`.

*Also in scope because of this:* **grep the existing checkpoints and test scripts for `ts >` or
`interval` audit windows** and report any found. If other scripts carry the same latent bug, that is
worth knowing now.

## 4. What to build

- The shared system-group guard helper, applied to **all** group writers found by β (α).
- The compartment→group grant check, and a guard if it is missing (β).
- Two new assertions in `wp4_rbac.py` for the previously untested cells (δ).
- A reported list of any `ts`-windowed audit assertions found elsewhere (ε).

## 5. Out of scope

| Not this WP | Why |
|---|---|
| The UI disabled state and reason text | `WP-UX2.1a`-α's client half — that WP resumes after this one |
| Unsaved-work warnings, stale `kubectl` copy | `WP-UX2.1a`-β/γ |
| Accessibility, visual consistency | `WP-UX2.1b` / `WP-UX2.1c` |
| Changing **which** slugs are `admin_only` | A separate policy question; the bound it provides is noted, not altered |
| Removing `audit_log` row 20450 | **Append-only by design.** The probe is disclosed, not hidden |

## 6. Acceptance criteria — assertions land in `wp4_rbac.py`

1. **`All Users` + permissions → 409**, no rows written to `group_permissions`, audited denial.
2. **`All Users` + ceiling → 409**, no write, audited denial. *(Guard first, then assert — γ.)*
3. **Compartment→group grant against a system group → refused** (β). If it was already guarded, assert
   that; if this WP added the guard, say so in the commit.
4. **Non-regression on the three already-correct cells:** Administrators/permissions,
   Administrators/members, All Users/members all still 409.
5. **POSITIVE CONTROL, non-vacuous:** the same permissions PUT against a **non-system** group returns
   **200 and writes**. Without this, lines 1–4 pass whenever auth or the fixture is broken.
6. **Invariants intact:** `tests/smoke_phase0.sh:168–171` — `All Users` holds **0** slugs, `Administrators`
   holds **29** — still pass. *(Note: `checkpoint_wp_c0.sh` has no system-group assertion; the
   `WP-UX2.1a` brief's §6.4 points at the wrong file and should be corrected.)*
7. **ε:** every audit assertion added uses an id watermark; no `ts` window anywhere in the new code.
8. **Regression:** C0–C6.2 + W1 + UX1 checkpoints green; `tests/acceptance_phase1.sh` green (it now
   carries the two new assertions); retrieval eval `--gate` GREEN with the C1 leak gate armed; tsc clean;
   vitest green apart from the known `query-workspace.test.tsx` failure.

## 7. Commit

```
WP-UX2.1a-0: the missing system-group guard (security fix)

- PUT /api/groups/{All Users}/permissions returned 200 and WROTE: an actor with
  groups.manage could grant every account on the appliance compartments.manage,
  documents.compartment, classification.downgrade, documents.purge,
  documents.govern and documents.legalhold, logged as a routine success. The
  ceiling writer was likewise unguarded. Administrators was correctly refused on
  both writers, and All Users on members — three of five cells
- one shared guard now applied to every group writer, reusing the existing 409
  shape rather than inventing a second refusal
- wp4_rbac.py gains the two assertions that were never written. The hole in the
  suite predicted the hole in the guard: the two untested cells were the two
  unguarded ones
- audit assertions use an id watermark, never a ts window: audit_log.ts is
  app-stamped and runs ~2h54m behind the DB clock, so a ts-windowed query
  returns nothing and "proves" a write was unaudited
```

**Stop after the suite is green and committed. Report back. Do not push. Do not resume WP-UX2.1a.**

## 8. Assumptions to confirm before coding

1. **β first — enumerate every group writer**, and test the compartment→group grant against `All Users`
   before anything else. **If a compartment can be granted to `All Users`, stop and report immediately**:
   that is a need-to-know bypass and Mub decides the response before code is written.
2. **What the existing 409 path audits** — action name, detail shape — so the two new refusals match it
   exactly rather than inventing a parallel vocabulary.
3. **Whether `is_system` is a column or derived** from the group name. If derived by name, that is its own
   fragility worth reporting: a group renamed to `All Users` would inherit protection it should not, and
   the real one renamed would lose it.
4. **Whether the ceiling writer actually writes** when unguarded — still unproven, and it must stay
   unproven on `All Users`. If a safe determination is possible on a fixture group, make it; otherwise
   guard and move on.
5. **Any other `ts`-windowed audit assertion** in the existing scripts (ε). Report the list; fixing them
   is a follow-up, not this WP.

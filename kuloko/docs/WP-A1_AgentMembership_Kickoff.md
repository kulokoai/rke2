# WP-A1 — Agent membership: stop the silent eviction, clear the residue, guard the system group

**Status:** **PROPOSED** — awaiting Mub lock. α is ratified in principle (Mub, 2026-08-12: the
absent-field idiom).
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `eca7a36`.
**Source:** `docs/WP-Agent_Coverage_Probe.md` findings 4a and 4b, plus W1 hand-check finding 5.

---

## 1. Why this exists

**`PUT /api/groups/{id}/members` has whole-set semantics for agents**, so any request that populates
`agent_ids` **silently evicts every agent the group previously held** — and **`GroupsScreen` sends
`agent_ids` on every save.** An administrator editing group *users* through the ordinary UI can therefore
unassign agents without touching them, without malice, without a system group, and **with a success
message**.

It has already happened. During the coverage probe, a single call removed `checkpoint-desk` from
`Administrators` — a real, enabled agent — **while the response reported `agent_member_count: 1`.** So
the count lies as well as the write. `added_by`/`added_at` on the restored row are **not faithfully
recoverable**; that provenance is permanently lost.

This is the same defect class as WP-UX2.1a-0's — an operation reporting success while doing something
other than what the caller intended — but on **data** rather than permissions, and reachable through
completely normal use rather than a deliberate API call.

Two smaller items ride along because they touch the same rows and are cheaper together than apart:
**residual test agents** (**seven**, from July hand-verification rounds), and the **missing
system-group guard** on the `agent_ids` branch.

> **CORRECTED 2026-08-14.** §1, §4 and §6.8 each said **six**; **§3-γ's own table itemises seven** and
> gives all seven a disposition. The database holds exactly **seven** agents and **every one of them is
> residue** — none is referenced by any checkpoint or test. Resolved in favour of the itemised table:
> **all seven were retired** by `141b895`, so acceptance line 8 is satisfied with one more than it
> asked for. The §7 commit-message block is deliberately **left saying "six"** — it is the record of
> the message actually committed, and that commit's own footer carries the correction.

## 2. Objective

Make agent membership impossible to change by accident; remove the test residue; and guard the
`agent_ids` branch against system groups — **in that order**, because the guard strands nothing once
`checkpoint-desk` is out of `Administrators`.

## 3. Design decisions

**A1-α [RATIFIED 2026-08-12, Mub] — an omitted `agent_ids` means "leave agents alone".**

| Request | Behaviour |
|---|---|
| `agent_ids` **absent** | agents untouched |
| `agent_ids: []` | explicitly empty the agent list |
| `agent_ids: [...]` | set the agent list to exactly that |

This is **the D8 absent-field idiom the project already uses** — the same distinction
`_resolve_upload_compartment` draws between an absent compartment (*"the upload is uncompartmented and
byte-identical to today; an existing tag on a re-uploaded name is left untouched"*) and an explicit one.
An absent field means *no change*; it has never meant *clear*.

**`GroupsScreen` must then stop sending `agent_ids` unless it is actually changing them.** Both halves
are required — the server-side idiom alone leaves the UI still sending the field on every save.

*Rejected: splitting into separate user- and agent-membership routes.* Cleaner conceptually, but it is a
**new surface**, and the C2.1 lesson is to prefer a parameter on the one consolidated endpoint over a new
route.

**A1-β — the response count must match what was written. (RECOMMENDED.)** `agent_member_count: 1` while
deleting a row is its own defect, independent of α. Whatever the response reports must be **read back
from the resulting state**, not computed from the request body. Assert it.

**A1-γ — retire the residual agents. (RECOMMENDED.)** Seven agents exist; **none is referenced by any
checkpoint or test** (`grep -rn "checkpoint-desk" docs/checkpoint_*.sh tests/` returns nothing):

| Agent | Enabled | Groups | Runs | Disposition |
|---|---|---|---|---|
| `checkpoint-desk` | yes | Administrators, Manager, Secret Agent Test Group | 3, last **2026-07-22** | **remove from `Administrators`**; then retire |
| `Indiana Jones` | yes | **none** | 0 | retire — W1 hand-check debris, scopeless so harmless |
| `hv-desk-a`, `hv-desk-b`, `hv-alba-own`, `hv2-research-desk`, `hv3-research-desk` | no | Manager, Secret Agent Test Group | 0–2, July | retire |

**Do not hard-delete.** `agent_runs` and `agent_run_briefs` reference these agents, and C6's evidentiary
posture says derivative works are the artifacts that exist only here. **Disable and unassign from groups;
leave the runs and briefs intact.** If a retirement mechanism exists for agents, use it; if not, say so
rather than inventing one — that would be scope creep.

*Also retire, from the same hand check:* the `Test Suite Cassie` and `Indiana Jones` **workflows**
(W1 finding 5). Same rule — no hard delete if anything references them.

**A1-δ — guard the `agent_ids` branch against system groups. (RECOMMENDED — Mub to confirm the intent.)**
Apply `reject_system_group` (from `backend/kuloko_api/group_guards.py`, built in WP-UX2.1a-0) to the
`agent_ids` branch of `PUT /api/groups/{id}/members`, **leaving `user_ids` alone.** Add one assertion
beside `wp4_rbac.py:221-226`.

*Why guard rather than assert the current behaviour:* an agent in `Administrators` inherits **admin-level
compartment coverage**, and `Administrators` accrues grants over time — so a non-human principal's scope
would grow silently as a side effect of unrelated admin work. The intersection rule bounds it only to what
the **invoker** also covers, so an admin invoking it gets the full set. A dedicated group makes an agent's
scope explicit and stable; `Administrators` makes it a moving target.

**This costs nothing today**: `checkpoint-desk` is the only agent ever placed in a system group, it is
residue, nothing references it, and γ removes it anyway.

*Note what this does NOT change:* group membership remains the **only** route to agent compartment
coverage — `agent_compartment_set` resolves solely via `agent_group_members → group_compartments`, there
is no agent-grant table, and `checkpoint_wp_c4.sh` **asserts this as correct** (`wpc4_agent_setup.py:23-26`,
*"proves agent group membership feeds compartment resolution ONLY"*). The probe's alarming reading was
**disproved**; δ narrows *which groups* qualify, not the mechanism.

## 4. What to build

- α: absent/empty/populated semantics on `agent_ids` server-side, **and** `GroupsScreen` stops sending the
  field unless it is changing agents.
- β: the response count read back from resulting state.
- γ: disable and unassign the **seven** residual agents (corrected — see §1) plus the two leftover
  workflows; **no hard deletes**.
- δ: `reject_system_group` on the `agent_ids` branch; one assertion in `wp4_rbac.py`.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| Splitting user/agent membership into separate routes | A new surface; C2.1 says prefer the consolidated endpoint (α) |
| Hard-deleting agents, runs, or briefs | C6 §3a: derivative works exist only here |
| Inventing an agent-retirement mechanism if none exists | Report it; that is its own WP |
| WP-UX2.1a's UI work (disabled state, unsaved-work, `kubectl` copy) | Resumes after this |
| Refusals being unaudited API-wide | Logged; a consistent decision across all refusals, not this WP |
| An `is_everyone` column | Migration-sized; noted in `WP-UX2.1a-0_Findings.md` finding 4 |

## 6. Acceptance criteria — assertions in `wp4_rbac.py`

1. **α absent, the core assertion:** a PUT with **no** `agent_ids` field changes `user_ids` and leaves
   `agent_group_members` **byte-identical** for that group.
2. **α explicit empty:** `agent_ids: []` **does** empty the agent list.
3. **α populated:** `agent_ids: [X]` sets exactly `[X]`.
4. **α UI:** `GroupsScreen` does not send `agent_ids` on a save that changes only users (vitest).
5. **β:** the response count equals the actual row count after the write, in all three α cases —
   including the case that previously reported 1 while deleting a row.
6. **δ:** `agent_ids` against a **system group** → 409, no row written, no audit row (consistent with
   ruling 2). `user_ids` against the same group behaves **exactly as before** — the three pre-existing
   409s and their semantics unchanged.
7. **POSITIVE CONTROL, non-vacuous, written first:** `agent_ids` against a **non-system** group returns
   200 and writes. Without it, 6 passes whenever auth or the fixture is broken.
8. **γ:** the **seven** agents (corrected — see §1) are disabled and hold **zero** group rows; their `agent_runs` and
   `agent_run_briefs` are **intact and countable**; the two leftover workflows are retired.
9. **Non-regression:** `checkpoint_wp_c4.sh` and `checkpoint_wp_c5_1.sh` pass **unmodified** — C4 asserts
   the agent-group-membership coverage path, and γ removes agents it may reference by shape. If C4's
   fixtures collide with γ, **stop and report** rather than editing C4.
10. **Regression:** C0–C6.2 + W1 + UX1 checkpoints green; `tests/acceptance_phase1.sh` green with the new
    assertions; retrieval eval `--gate` GREEN with the C1 leak gate armed; tsc clean; vitest green apart
    from the known `query-workspace.test.tsx` failure.

## 7. Commit

```
WP-A1: agent membership — stop the silent eviction, clear the residue, guard the system group

- PUT /api/groups/{id}/members had whole-set semantics for agents, so any request
  populating agent_ids silently evicted every agent the group held - and
  GroupsScreen sent it on every save. An absent agent_ids now means "leave agents
  alone" (the D8 absent-field idiom); [] still empties explicitly. The UI no
  longer sends the field unless it is changing agents
- the response count is read back from resulting state: it previously reported
  agent_member_count 1 while deleting a row
- six residual agents from July hand-verification rounds disabled and unassigned
  from all groups, and two leftover W1 hand-check workflows retired. No hard
  deletes: agent_runs and agent_run_briefs are derivative works that exist only
  here (C6 3a)
- reject_system_group applied to the agent_ids branch only, leaving user_ids
  untouched. Group membership remains the ONLY route to agent compartment
  coverage - checkpoint_wp_c4.sh asserts that as correct - this narrows which
  groups qualify, not the mechanism
```

**Stop after the suite is green and committed. Report back. Do not push. Do not resume WP-UX2.1a.**

## 8. Assumptions to confirm before coding

1. **How does `GroupsScreen` currently build its PUT?** If it always sends the full membership set, α's UI
   half is "omit `agent_ids` when unchanged"; if it sends a diff, the change may be smaller. Report before
   editing.
2. **Is there an existing agent-retirement mechanism** (an `enabled` flag alone, or something richer like
   C6's `retired_at` for compartments)? γ uses what exists; **do not invent one.**
3. **Do `agent_runs` / `agent_run_briefs` have FK constraints** that make disabling safe but deleting
   impossible? Confirm — it is the reason γ disables rather than deletes, and worth stating in the record.
4. **Does anything reference the `Test Suite Cassie` or `Indiana Jones` workflows** — a schedule, a
   deploy record, an audit target? W1's Deploy is stubbed at 501, so probably not, but check.
5. **Does `checkpoint_wp_c4.sh` build its own agents**, or rely on any of the six? Its setup script creates
   its own group and compartment; confirm it creates its own **agents** too. **If γ would break C4, stop.**
6. **Any other writer with whole-set semantics on a sub-collection?** α fixes `agent_ids`; the same shape
   may exist elsewhere (group permissions, compartment grants, workflow nodes). Grep and report — fixing
   them is a follow-up, not this WP.

# WP-A1 §8 — assumptions confirmed against HEAD (`eca7a36`), 2026-08-14

Branch `phase1b-value` at `eca7a36`, level with `origin/phase1b-value` and `origin/main`, tree clean
apart from the two new brief files. Baseline healthy: 16 containers up, 13 healthy +
caddy/qdrant/static-files (no healthcheck by design). `CLAUDE.md` (refreshed at `76c49db`) re-read and
**accurate**; one observation on it in §0c below.

**§8.5, the stop condition, did NOT fire.** Details in §8.5. Nothing about γ collides with
`checkpoint_wp_c4.sh`.

**Two of the four decisions need restating before code is written.** Neither is a blocker and neither
changes the WP's value, but building them as literally written would produce one no-op and one change
that does not fix what it is said to fix. Both are recorded here and reflected in what was built.

---

## 0a. α's server-side half is ALREADY IMPLEMENTED and correct — measured, not read

The brief presents the absent/empty/populated table as something to build. `groups.py:192-193` and
`:221` already do exactly that: `unique_agent_ids` is `None` when `body.agent_ids` is absent, and the
`DELETE … agent_group_members` + re-INSERT block is gated on `if unique_agent_ids is not None`.

Probed on run-scoped fixtures (`zz-smoke-a1p-*`, removed afterwards), against a group seeded with one
agent member:

| Case | Request | HTTP | agent rows before → after | Verdict |
|---|---|---|---|---|
| 1 | `{"user_ids":[U]}` — **absent** | 200 | **1 → 1** | agents untouched ✅ already correct |
| 2 | `{"user_ids":[U],"agent_ids":[]}` | 200 | 1 → **0** | explicit empty works ✅ |
| 3 | `{"user_ids":[U],"agent_ids":[X]}` | 200 | 0 → **1** | populated sets exactly ✅ |

**So α's server half is a no-op.** The D8 absent-field idiom the brief cites is already the
implemented behaviour, and `models.py:209` (`if body.group_ids is not None: await _set_groups(...)`)
is the same idiom applied to `model_catalog_groups` — an in-repo precedent, not a pattern to invent.

**The entire 4b defect is therefore the UI half.** `GroupsScreen` sends `agent_ids` unconditionally, so
the field is never absent in practice and the correct server behaviour is never reached. That is the
one thing that actually needs changing, and it is what was changed.

**Acceptance lines 1–3 are still worth writing** — they pin behaviour that currently has *zero* test
coverage. The absent case is one line away from silent regression, and nothing today would catch it.

## 0b. β's premise does not hold: the count never lied

The brief says *"`agent_member_count: 1` while deleting a row is its own defect"* and *"the count lies
as well as the write."* It does not. The response reports `len(unique_agent_ids)` — the number of rows
it wrote — and during the coverage probe it wrote exactly one row and reported **1**. That was
**accurate about the resulting state**. Confirmed above: in all three cases the reported count equalled
the actual post-write row count.

Reading the count back from resulting state therefore produces **the same number** and would not have
revealed the eviction. β as specified does not fix what §1 says it fixes.

What the response actually failed to do was **disclose that a row was removed**. The probe document said
this precisely — *"the response … cheerfully reported `agent_member_count: 1`"* and recommended *"have
the response/audit detail name the agents actually removed so an accidental eviction is visible."* The
brief's §1 escalated that into "the count lies", which is a misreading of the probe's own finding.

**Built anyway, as specified**, because it is harmless and a genuine robustness improvement: the counts
now come from `SELECT count(*)` on resulting state rather than from `len()` of the request body, so the
response can no longer diverge from the database even if the write path changes later. Acceptance line 5
passes literally.

**NOT built, reported as the follow-up that closes the real gap:** naming the removed agents in the
response/audit detail. It is outside the brief's four decisions, and the brief is explicit that
inventing beyond scope is scope creep. See §Follow-ups.

## 0c. One observation on `CLAUDE.md`

Accurate as written. The only friction: §12 says *"confirm branch and HEAD against the handoff"*, but
`docs/Kuloko_Project_State_Handoff.md` still records HEAD as `3b315a8` (its header says "refreshed
2026-08-10 to `3b315a8`") and five commits have landed since. The instruction is right in principle;
the handoff simply lags between refreshes. Worth a handoff refresh soon — not this WP's job, and not a
CLAUDE.md defect.

---

## 8.1 — How `GroupsScreen` builds its PUT: **always the full set, both fields. Never a diff.**

`ui/src/components/admin/GroupsScreen.tsx:230-236`:

```js
await cp(`/api/groups/${selected.id}/members`, {
  method: "PUT",
  body: JSON.stringify({
    user_ids: Array.from(memberIds),
    agent_ids: Array.from(agentMemberIds)
  })
});
```

Both are whole sets built from local state, sent on every save. So α's UI half is exactly *"omit
`agent_ids` when the agent set has not changed"* — the larger of the two readings the assumption
offered. No diffing logic is needed: the screen already loads the full agent roster
(`agentRows`, `:127-134`) and the current membership (`agentMemberIds`, `:177`), so a comparison
against the loaded baseline is sufficient and local.

Worth noting the screen is only *accidentally* safe today: it works because it always loads the full
roster first. Any code path that populated `agentMemberIds` partially would evict the remainder.

## 8.2 — Agent retirement mechanism: **`enabled` only. Nothing richer exists.**

`agents` is `(id, name, description, clearance_id, model_tag, bounds, created_by, enabled, created_at,
updated_at)`. There is **no `retired_at`/`retired_by`** — unlike `compartments`, which gained exactly
that pair in WP-C6 for the dormant-vs-retired distinction.

So γ uses **`enabled = false` + removal of `agent_group_members` rows**, and this doc is the place the
brief asked me to say so. **No retirement mechanism was invented.** An agent-level equivalent of C6's
terminal retirement would be its own migration-sized WP; recorded as a follow-up, not built.

For the two **workflows**, a retirement state *does* exist:
`ck_workflows_status CHECK (status = ANY (ARRAY['draft','deployed','disabled']))`. γ uses
`status = 'disabled'` — schema-supported, reversible, no hard delete.

## 8.3 — FK constraints: **`agent_runs` is `ON DELETE RESTRICT`. Hard-deleting an agent with runs is impossible at the database level.**

| Constraint | Rule |
|---|---|
| `agent_group_members.agent_id → agents(id)` | **ON DELETE CASCADE** |
| `agent_runs.agent_id → agents(id)` | **ON DELETE RESTRICT** |
| `agent_run_briefs.run_id → agent_runs(id)` | ON DELETE CASCADE |

`RESTRICT` on `agent_runs.agent_id` is the operative one: five of the seven agents hold runs, so
Postgres itself refuses to delete them. This is not merely a policy choice — **the schema enforces C6's
evidentiary posture**, and it is the concrete reason γ disables rather than deletes. Worth stating in
the record exactly as the assumption asked.

The `CASCADE` on `agent_group_members` is also why γ's unassignment is safe and reversible: removing
membership rows touches no runs and no briefs.

## 8.4 — Nothing references the two workflows beyond audit history

`workflows` has **no inbound foreign keys at all** (no "Referenced by" section). Both rows are
`status = 'draft'`, and `draft` is the only status value present anywhere in the table.

Audit rows targeting the two: `workflow.created` ×2, `workflow.updated` ×6. **No `workflow.deployed`,
no schedule, no deploy record** — consistent with W1's Deploy being a 501 stub. Audit `target_id` is a
plain text column with no FK, so the append-only history is unaffected by a status change.

Setting `status = 'disabled'` is therefore safe and reversible.

## 8.5 — STOP CONDITION: **did not fire.** C4 builds its own agents; C6.2's mention is a printed note

`checkpoint_wp_c4.sh` and its setup are self-sufficient. `tests/wpc4_agent_setup.py:58-62,156-167`
creates its **own** agents — `zz-smoke-c4ag-granted-<rid>` and `zz-smoke-c4ag-plain-<rid>` — with its
own group (`zz-smoke-c4aggrp-<rid>`) and the standing kestrel compartment. It references **none** of the
seven residual agents.

Name-by-name grep across `docs/checkpoint_wp_*.sh` and `tests/`:

| Entity | Referenced by |
|---|---|
| `checkpoint-desk` | nothing |
| `hv-desk-a`, `hv-desk-b`, `hv-alba-own`, `hv2-research-desk`, `hv3-research-desk` | nothing |
| `Test Suite Cassie` | nothing |
| `Indiana Jones` | **`docs/checkpoint_wp_c6_2.sh:220`** — investigated below |

**The C6.2 hit is not a dependency.** Line 220 is a `note` (a printed comment, not an assertion):

> `note "anyone, covering member or not: this is why the live 'Indiana Jones.docx -> cassie' orphan"`

It refers to **`Indiana Jones.docx`, a document** — the one that ever lived in the `cassie` compartment,
purged 2026-08-01 (audit `16888`), whose surviving orphan tag motivated C6.2-γ. Three entities share
the name and must not be conflated:

| Entity | Exists? | γ's action |
|---|---|---|
| agent `Indiana Jones` | yes, `enabled = true`, 0 groups, 0 runs | retire |
| workflow `Indiana Jones` | yes, `draft` | retire |
| document `Indiana Jones.docx` | **no** — purged; 0 rows in `document_compartments` / `ingest_files` | nothing to do |

So γ touches neither the document nor anything C6.2 asserts. **No stop condition. C4 and C6.2 need no
edits, and none were made.**

### Count discrepancy in the brief: seven agents, not six

§3-γ opens *"Seven agents exist"* and its table gives all seven a disposition
(`checkpoint-desk` · `Indiana Jones` · the five `hv-*`). §1, §4 and §6.8 say **six**. The database has
exactly seven agents and **all seven are residual** — none is referenced by any checkpoint or test.

Resolved in favour of the itemised table: **all seven retired.** Acceptance line 8's "six" is satisfied
with one more than it asks for. Flagging rather than silently reinterpreting.

Full state before γ:

| Agent | Enabled | Group rows | Groups | Runs | Briefs |
|---|---|---|---|---|---|
| `checkpoint-desk` | yes | 3 | Administrators, Manager, Secret Agent Test Group | 3 | 3 |
| `Indiana Jones` | yes | 0 | — | 0 | 0 |
| `hv-alba-own` | no | 2 | Manager, Secret Agent Test Group | 0 | 0 |
| `hv-desk-a` | no | 2 | Manager, Secret Agent Test Group | 1 | 1 |
| `hv-desk-b` | no | 2 | Manager, Secret Agent Test Group | 2 | 2 |
| `hv2-research-desk` | no | 2 | Manager, Secret Agent Test Group | 2 | 2 |
| `hv3-research-desk` | no | 2 | Manager, Secret Agent Test Group | 1 | 1 |

Nine runs and nine briefs in total must survive γ intact, and acceptance line 8 asserts it.

## 8.6 — Other whole-set writers: **the shape recurs, but `agent_ids` was the only unsafe instance**

Every `DELETE`-then-reinsert sub-collection writer, and whether the field is optional (the shape that
makes an absent field destructive):

| Writer | Sub-collection | Field | Optional? | Verdict |
|---|---|---|---|---|
| `groups.py:221` | `agent_group_members` | `agent_ids` | **yes** (`default=None`) | **the α case — already guarded on `is not None`; the UI defeated it** |
| `groups.py:214` | `group_members` | `user_ids` | no — required | whole-set by contract; absent is impossible |
| `groups.py:291` | `group_permissions` | `slugs` | no — required | whole-set by contract; absent is impossible |
| `groups.py:340` | `group_classifications` | `code` | single-valued | `null` explicitly clears — documented |
| `models.py:99` via `:209` | `model_catalog_groups` | `group_ids` | **yes** | **correct** — `if body.group_ids is not None`, the precedent α cites |
| `documents.py:420`, `compartments.py:570/637` | `document_compartments` | — | n/a | deliberate bulk retag/release, per-document |
| `finalize.py:296/495` | `ingest_file_chunks` | — | n/a | internal pipeline, re-derived per finalize |
| `workflows.py` | `definition` (nodes/edges) | required | no | whole JSON blob by design |

**One nit found, reported not fixed:** `models.py:174` uses a **truthy** check on the *create* path
(`if body.group_ids:`) where the patch path at `:209` correctly uses `is not None`. On create the
difference is harmless — a model with no `model_catalog_groups` rows is visible to everyone, which is
also what `[]` means there (`models.py:37`) — so `[]` and absent genuinely coincide. Worth aligning for
consistency; not a defect.

**So `agent_ids` was not one instance of a widespread bug.** The server already handled it correctly and
`models.py` shows the idiom was understood. The defect was entirely that one client sent the field
unconditionally — which is why α's UI half is the whole fix.

---

## Follow-ups (reported, not built)

1. **Removals are still not disclosed** (the real §0b gap). A members PUT that legitimately replaces the
   agent set reports only the resulting count; nothing in the response or the audit detail names the
   agents that were removed. Adding `agents_removed: [...]` to the audit detail would make an accidental
   eviction visible after the fact. Small, but outside the brief's four decisions.
2. **No terminal retirement for agents.** γ uses `enabled = false`, the only mechanism that exists. If
   agents should have C6's dormant-vs-retired distinction, that is a migration and its own WP (§8.2).
3. **δ's asymmetry with the UX2.1a-0 precedent.** As specified, δ refuses *any* present `agent_ids` on a
   system group — which blocks **removing** an agent from `Administrators` through the API as well as
   adding one. WP-UX2.1a-0 deliberately left compartment *revoke* unguarded on the grounds that
   narrowing is always safe. Built as the brief specifies; flagged because the two decisions treat
   narrowing differently. Moot today: after γ no agent is in a system group, and `GroupsScreen` no
   longer sends the field.
4. **`models.py:174`** truthy-vs-`is not None` on the create path (§8.6).
5. **The handoff lags HEAD** by five commits (§0c).

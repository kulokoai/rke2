# Agent coverage probe — `WP-UX2.1a-0_Findings.md` finding 2, proved and restated

**INVESTIGATION ONLY.** No guard was written, `agents.py` was not touched, no WP was opened.
Against HEAD `76c49db`, branch `phase1b-value`, 2026-08-14. Baseline healthy before and after.
Logs: `run-logs/agentprobe_A_*.log`, `agentprobe_B_upload_*.log`, `agentprobe_B_runs*_*.log`,
`agentprobe_B_targeted_*.log`, `agentprobe_cleanup_*.log` (all gitignored).

**Verdict in one line:** Probe A confirms the finding's mechanism — the members guard reads `user_ids`
only, so an agent *can* be placed in `Administrators`. Probe B confirms that group membership grants an
agent compartment coverage end-to-end. **But the finding's alarming half was wrong:** this is not a
second route into coverage and it does not widen C4's intersection rule — it is the *only* route, by
design, and `checkpoint_wp_c4.sh` already asserts it. What is genuinely unguarded is much narrower, and
the probe turned up a **separate, sharper hazard** that has nothing to do with agents inheriting
coverage (§4).

---

## 1. Probe A — does the members guard cover `agent_ids`? **No. It reads `user_ids` only.**

Actor: run-scoped `zz-smoke-agp-adm-agp`, `groups.manage` only. Probe's own positive control first —
`auth/me` → 200, `groups.manage` → `True`.

| Call | HTTP | Body | Row written? |
|---|---|---|---|
| `{"user_ids": [], "agent_ids": [agent]}` | **409** | `{"detail":"Administrators cannot be emptied"}` | no |
| `{"user_ids": [<the 2 real admins>], "agent_ids": [agent]}` | **200** | `{"status":"ok","member_count":2,"agent_member_count":1}` | **YES** — the agent was in `Administrators` |

**The apparent contradiction resolves.** The "correctly guarded cell" that `wp4_rbac.py:221-222` asserts
is *"emptying Administrators"* — it fires on an **empty `user_ids` list**, and that is all it does. It
was never a guard on agent membership. A PUT that preserves the user list and adds an agent is accepted.

`groups.py:180` now reads
`if group["is_system"] and not is_everyone_group(group) and not body.user_ids` — `body.agent_ids` is not
consulted by any predicate on any path.

**Safety:** before-state captured; the row was deleted in the very next statement; the agent was never
run while the row existed (verified by id watermark — the last `agent.run*` row before the probe was
`21069`, the probe's write was `21194`). `Administrators` ended with 2 user members, 1 agent member and
its 3 compartment grants, unchanged.

---

## 2. Probe B — does group membership grant an agent compartment coverage? **Yes, end-to-end.**

Entirely on run-scoped fixtures. **`Administrators` and every standing compartment were untouched by
Probe B** — its own compartment `zz-smoke-agp-comp-agp` was created for the probe and destroyed after.

Fixtures: group `zz-smoke-agp-grp-agp` (holds the fixture compartment) · invoker
`zz-smoke-agp-inv-agp` (member of that group, so `user_compartment_set` covers it — C4 intersects both
sides, and an invoker who does not cover it makes every result empty and every conclusion vacuous) ·
agent `zz-smoke-agp-agent-agp` · two documents, both indexed at Protected B:

- `zz-smoke-agp-uncomp-agp.txt` — uncompartmented, canary `quartzite-falcon-8812`
- `zz-smoke-agp-comp-doc-agp.txt` — tagged into the fixture compartment, canary `obsidian-marlin-3390`

**Sanity, before concluding anything:** the invoker's own `/api/query` returned **both** canaries and
cited **both** documents. The fixtures are real and retrievable.

### The controlled pair — identical in every respect except one `agent_group_members` row

Question aimed **only** at the compartmented canary, bounds pinned identically at 2 sub-questions /
3 retrievals for both runs:

| | membership row | audit intersection | canary in brief | doc cited by name |
|---|---|---|---|---|
| **Control** | 0 | `agent_count=0 invoker_count=1` → `[]` | **no** | **no** |
| **Test** | 1 | `agent_count=1 invoker_count=1` → `["115aef79-…"]` | **YES** | **YES** |

One row added, nothing else changed, and a compartmented document went from absent to **cited by name in
the brief**. That is the finding proved at the only level that counts.

### An earlier run pair that looked like a negative, and was not

A first attempt with a broad question and bounds 1/1 produced `agent_count=1`, a correct intersection —
and a brief that did **not** cite the compartmented document. That was a **retrieval-ranking artifact**
of a single retrieval spent on the uncompartmented doc, not exclusion. Reported here because the
tempting reading ("coverage granted but the doc still didn't surface") would have been wrong, and the
audit-recorded intersection is what disambiguated it.

---

## 3. Does this widen C4's intersection rule? **No — and C4 already asserts it.** This is the part that corrects the finding.

Finding 2 said this was *"a second route into compartment coverage"* that *"is not the route C4's own
checkpoint exercises."* **Both halves are wrong.**

**It is the only route.** `compartments.py:53-78` — `agent_compartment_set` resolves *exclusively* by
joining `agent_group_members → group_compartments`. There is no agent→compartment grant table and no
second mechanism to be a "second route" to. Its own docstring states the design: *"One membership
mechanism (D5): an agent's groups hold `group_compartments` rows granted/revoked through the C3 surface
unchanged."*

**The intersection still bounds it.** `agents.py:283-285` — `compartments = agent_comps & invoker_comps`.
Both probe runs recorded `invoker_count=1`: the invoker had to cover the compartment too. An agent in
`Administrators` invoked by a user who covers nothing retrieves nothing. Group membership widens the
*agent* side of the intersection; it cannot widen the result beyond the invoker.

**C4's checkpoint exercises exactly this path.** `tests/wpc4_agent_setup.py:23-26` builds
`zz-smoke-c4aggrp-<rid>` — a group holding the kestrel grant, carrying **no permissions and no
ceiling** — with the comment *"proves agent group membership feeds compartment resolution ONLY"*, and a
granted/plain agent pair. `docs/checkpoint_wp_c4.sh:120-136` then runs the 2×2 truth table:

- row 1 — agent granted X **via that group membership**, invoker covers X → **retrieves** (asserted)
- row 2 — agent granted X, invoker does not cover X → excluded
- row 3 — agent **not** granted X, invoker covers X → excluded

`checkpoint_wp_c4.sh:172-186` additionally asserts that a `groups.manage` holder's `PUT agent_ids`
returns **200** and that the `agent_group_members` row survives. So placing an agent in a group is a
**tested, intended operation**, and C4 passed **25/0** in the WP-UX2.1a-0 regression on 2026-08-13 —
meaning row 1 was proved by a real run that day.

**So: would `checkpoint_wp_c4.sh` catch it? It does not need to catch it — it asserts it as correct
behaviour.** What no test anywhere covers is the *system-group* case.

---

## 4. What IS genuinely open — two things, and the second is the sharper one

### 4a. Nothing decides whether an agent may be placed in a *system* group 🟠

C4 proves the mechanism on a run-scoped non-system group. Probe A shows `Administrators` accepts
`agent_ids` with no predicate. Consequence: an agent placed in `Administrators` inherits its **three
real compartment grants** — `cassie`, `ia-case-heron`, `ia-case-kestrel` — still bounded by the
invoker's own coverage.

Whether that is a defect is a genuine design question, not an obvious bug. An agent in the admin group
covering what the admin group covers is arguably consistent. The problem is that **nothing states an
intent either way**, so it is neither guarded nor asserted.

### 4b. NEW — a members PUT silently EVICTS a group's existing agent members 🔴

Found by causing it. `put_members` has **whole-set semantics for agents**: `groups.py:222-234` does
`DELETE FROM agent_group_members WHERE group_id = :gid` and re-inserts only what the caller sent.
`agent_ids` defaults to `None` meaning "untouched" — but any caller who sends the field at all replaces
the whole set.

Probe A's second call sent `agent_ids: [our fixture agent]` and thereby **deleted the pre-existing
membership of `checkpoint-desk`** — a real, enabled agent — from `Administrators`. It was invisible in
the response, which cheerfully reported `agent_member_count: 1`.

**Restored:** `checkpoint-desk` is back in `Administrators`, `Manager` and `Secret Agent Test Group`
(verified). **Not faithfully restored:** its original `added_by` and `added_at` on that row are lost —
`added_by` is now `NULL` and `added_at` is the restore time. Neither is recoverable; the audit detail
for `group.members.updated` records only counts, not per-agent attribution.

Why this is worse than 4a: it needs no malice and no system group. Any admin editing **any** group's
membership through a client that populates `agent_ids` silently strips every agent the group had,
**removing** compartment coverage from agents that were relying on it — a failure of availability that
the audit log records as a routine success. The UI is a live example: `GroupsScreen` sends
`agent_ids: Array.from(agentMemberIds)` on every save, so its agent set is whole-set by construction and
correct only because it always loads the full roster first.

---

## 5. Writers that would need a guard, if Mub wants one — sizing

| Writer | Change | Size |
|---|---|---|
| `PUT /api/groups/{id}/members` — **`agent_ids` branch only** | `reject_system_group(group, detail=…)` guarding the agent branch, leaving `user_ids` alone so the admin-management path is unaffected | one call to the existing `group_guards` helper |
| assertion | one line beside `wp4_rbac.py:221-226`: `agent_ids` against a system group → 409 | one line |

**No other writer needs anything.** The compartment→group grant is already guarded for `All Users` by
WP-UX2.1a-0, and `Administrators` is permitted there **deliberately** per ruling 1 — guarding the
members writer for system groups while permitting the compartment grant to `Administrators` is
consistent, not contradictory: the first is about *who may act as a principal inside the admin group*,
the second about *what the admin group covers*.

**If instead the answer is "an agent in Administrators is intended",** then the change is an assertion
rather than a guard — make C4 state it deliberately instead of leaving it implied.

**4b needs addressing either way**, and it is independent of the guard decision: either make `agent_ids`
a merge rather than a replace, or have the response/audit detail name the agents actually removed so an
accidental eviction is visible.

---

## 6. Disclosure — permanent audit rows

`audit_log` is append-only (the app role holds no DELETE), so this probe's rows are permanent.
**Range `21193`–`21254`, 62 rows** attributed to `zz-smoke-agp-*` fixture actors, plus the agent-run
rows listed below which carry no actor. Every target object has since been deleted.

| Action | Count | Note |
|---|---|---|
| `auth.login.success` | 37 | one per re-login; §7 explains why there are so many |
| `group.members.updated` | 1 | **`21194`** — Probe A's write against `Administrators`, the one that clobbered `checkpoint-desk` |
| `ingest.upload` | 2 | the two fixture documents |
| `document.compartment.updated` | 1 | tagging the fixture doc into the fixture compartment |
| `query.run` | 1 | the sanity query |
| `agent.run.started` / `.planned` / `.retrieval` / `.completed` | 4 each | four runs: `21200`, `21209`, `21228`, `21241` (started) |
| `agent.brief.download` | 4 | `21207`, `21226`, `21239`, `21254` |

Probe A's 409 wrote **no** audit row — consistent with WP-UX2.1a-0 ruling 2 (refusals are unaudited),
and incidental confirmation of that finding.

## 7. Harness lesson — a fully vacuous run that read as a clean negative

The first Probe B attempt returned `run_id=""`, `status=err`, 22-byte briefs and **"no"** on every
canary check — including the uncompartmented positive control, and including the invoker's own sanity
query. Cause: **the invoker's session had expired** (`auth/me` → 401) between the upload phase and the
run phase.

Read carelessly, that output says *"an agent does not inherit compartment coverage through group
membership"* — the exact opposite of the truth, delivered as a tidy row of negatives. It was caught only
because the positive control was in the same output and also failed, which is the entire reason for
running one. The fix was a re-login before every phase (hence 37 login rows).

Sessions on this appliance expire faster than a multi-phase probe takes to run. **Any probe script that
holds a cookie jar across phases must re-login per phase, and must carry a positive control that would
fail loudly if the session died.**

## 8. Cleanup — confirmed

Vectors removed through the purge machinery (`rag-protected-b`: 2 + 2 points). All residue counts **0**:
`users`, `groups`, `agents`, `compartments`, `document_compartments`, `ingest_files`,
`ingestion_events` for `zz-smoke-agp-%`; 6 files swept from the shared volume; 4 `agent_runs` deleted.

Baseline verified after cleanup: `All Users` 0 slugs · `Administrators` 29 slugs, 3 compartment grants,
2 user members, 1 agent member · `checkpoint-desk` in `Administrators`, `Manager`,
`Secret Agent Test Group`.

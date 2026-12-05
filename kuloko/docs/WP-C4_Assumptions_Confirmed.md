# WP-C4 §0 pre-flight + §7 — confirmed against HEAD (0884c65), 2026-07-26

## §0 Pre-flight — confirmed in writing

**(a) `query.history.admin` stays UNWIRED.** The slug appears in exactly one
place in the backend: `kuloko_api/seeds.py:27` (the seed row). No router, no
dependency, no endpoint references it — there is no cross-user history path.
WP-C4 touches `routers/agents.py` (run start), `routers/groups.py` (agent
membership), `compartments.py` (agent resolver), `agent.py` (pass-through) and
adds migration 0017 — none of which read, wire, or gate on the slug. It
remains seeded-but-unreferenced (the Part-11 drift-pin wireframe-stub
pattern). **Confirmed: C4 leaves it unwired.**

**(b) Agent-run briefs remain PER-INVOKER (C3 residual decision).**
`agent_run_briefs` is keyed by `run_id`; every read path is owner-scoped
against the caller's session: `list_runs` filters
`WHERE r.invoked_by = :caller` (`routers/agents.py:359`), `get_run` and
`download_brief` 404 unless `invoked_by == ctx.user.id` (`agents.py:407,
455`) — the no-oracle idiom. The brief is additionally clearance-re-checked
on EVERY fetch (`agents.py:413-415, 459-469`). C4 does not modify any of
these routes; it changes only what a run can retrieve (narrower, via the
intersection). A revoked invoker keeps only their own frozen record — no new
surface exposes any run, citation, or compartment name to anyone else, and
because retrieval itself is intersection-filtered, a post-C4 brief can never
contain a doc or name the run's effective set didn't cover at run time.
**Confirmed: per-invoker, no cross-user or post-revocation leak introduced.**

## §7 Assumptions

1. **Agent principal identity — FAILS; gap-closure is the first task.**
   Agents are first-class rows in `agents` (migration 0015) — NOT users.
   `group_members` is `(group_id, user_id NOT NULL FK users)` — an agent
   cannot hold group membership today, so the C1 resolver cannot resolve an
   agent's set. Closure (within locked C4-β, group-based per D5):
   - Migration **0017 `agent_group_members`** `(group_id FK groups CASCADE,
     agent_id FK agents CASCADE, PK(group_id, agent_id), added_by FK users
     SET NULL, added_at)` — the exact `group_members` shape, agent-keyed.
   - `compartments.agent_compartment_set(agent_id)` — the same query as
     `user_compartment_set` with `agent_group_members` in place of
     `group_members`; active-only, uncached, per-run fresh.
   - Membership managed on the existing groups surface: `PUT
     /api/groups/{id}/members` gains optional `agent_ids` (None = agent
     memberships untouched, so existing UI callers change nothing);
     `groups.manage`-gated, audited (`group.members.updated`), same guards.
   Compartment grant/revoke for agents then rides the C3
   `compartments.manage` surface UNCHANGED: grant/revoke the compartment
   to/from a group the agent is a member of — one membership mechanism,
   no bespoke agent-only grant path, resolver identical in shape.

2. **The seam — CONFIRMED.** The C2.1 empty-set stub is
   `agent.py:176-177`: `classified_retrieve(question, effective_rank,
   compartments=frozenset())` inside `_grounded_answer`, with the
   per-retrieval audit recording `"compartments": []` (`agent.py:194-195`).
   That is where the intersected set goes. It is resolved ONCE per run in
   `start_run` (mirroring clearance enforcement point 2, `agents.py:269-272`)
   and handed to the core loop — "live per run": the next run re-resolves.

3. **Resolver reusable for two independent sets — CONFIRMED.**
   `user_compartment_set` is a standalone per-principal lookup;
   `agent_compartment_set` mirrors it. Intersection is plain in-app
   `frozenset &` in `start_run`, before the retrieve call.
   `classified_retrieve` already documents this contract
   (`retrieval.py:344-346`: "WP-C4 agents: the intersected set") — it is
   NOT modified.

4. **Brief/history persistence per-invoker — CONFIRMED** (see §0(b)).

5. **Agent-authoring source picker — DOES NOT EXIST.** `AgentBody`
   (`routers/agents.py:47-52`) carries name/description/clearance/model/
   bounds only — no document or source selection; `AgentStudioScreen.tsx`
   offers agent/ceiling/model pickers only. There is nothing to route
   through C2-β, and the requirement holds vacuously. Agent citations and
   briefs get the no-oracle property from the intersection-filtered
   retrieval itself: a non-covered doc is never retrieved, hence never
   cited, named, or counted (checkpoint §5.3 proves this on output).

6. **Clearance vs compartment ordering — CONFIRMED.**
   `classified_retrieve` fans out by clearance
   (`allowed_collections(clearance_rank)`) and crosses the compartment
   filter on top of the merged pool (D2). The agent path passes
   `effective_rank = min(agent ceiling, invoker clearance)` exactly as
   before (untouched) plus the intersection — both gates hold; compartment
   is the narrower, additional filter.

**C4-α and C4-β are confirmed as locked — no adjustment. C4-β's stated
dependency does not hold on HEAD; migration 0017 + resolver + membership
surface close it as the first build task.**

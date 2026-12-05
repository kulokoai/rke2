# WP-AC3 — Assumptions confirmed (levels as tags; hide unused levels)

**Status:** step 2 of the CLAUDE.md §6 rhythm. **No code written.** Read against
`temilson/access-control` @ `47f9e33` (2026-11-04).
**Brief:** `docs/WP-AC3_LevelsAsTags_Kickoff.md` (DRAFT, awaiting Tery's go-ahead).
**Scope source:** `WP-AC0_AccessControl_Design.md` §3.1, §3.2 (the rank-comparison list), §3.3
(`group_levels`), §8 row "Levels → tags", §14 row AC3; decisions **Q-3** (tags, not a ladder),
**Q-25** (upload level rule), **Q-26** (hide unused levels); tests T-19, T-20.
**Evidence:** one read-only sweep of backend, migrations, flow, init scripts, web UI, desktop and
tests (every `file:line` below), spot-checked by hand where marked ✔.

**Verdict: no STOP condition.** The locked scope can be built. Four assumptions fail as worded
(A-6, A-9, A-11, A-14); each is a decision or a test consequence the brief must state, not a
contradiction. Two observations outside scope are recorded at the end.

---

## How levels work today

- **One number per person.** `rbac.effective_clearance` (`rbac.py:56-92`) returns the single
  highest rank across the user's groups' ceilings (`ORDER BY c.rank DESC LIMIT 1`, `:76`), falling
  back to the lowest level. It is cached in Redis under the permissions version key.
- **One ceiling per group.** `group_classifications` has PK `(group_id)` alone since `0004:66-72`.
  The only writer is `PUT /api/groups/{id}/ceiling` (`routers/groups.py:430-486`), an
  `ON CONFLICT (group_id)` upsert ✔.
- **Document chunks carry no level.** Search reaches a level by **which collection** it queries
  (one collection per level, `retrieval.allowed_collections`, `WHERE rank <= :r`,
  `retrieval.py:99` ✔). Only the two face collections filter on a payload field
  (`classification_rank lte`, `faces.py:163` ✔).
- **Four levels are seeded** (`seeds.py:119-146`): UNCLASSIFIED 0, PROTECTED_A 1, PROTECTED_B 2,
  PROTECTED_C 3, each with its own collection. Rank, code and collection are immutable: the app
  role holds `UPDATE (display_label, description)` only (`0004:102-106`). **No hide flag exists.**
- **Rename** is `PATCH /api/classifications/{code}` (`routers/classifications.py:57-125`), writing
  `display_label`/`description` only.

## The assumptions

| # | Assumption AC3 depends on | Verdict | Evidence |
|---|---|---|---|
| A-1 | **A set of levels can be stored without touching existing tables' meaning.** A new `group_levels (group_id, classification_id)` table, backfilled from each ceiling as "every level at or below it", gives every user exactly today's visible set | **CONFIRMED** | Today's rule is `doc.rank <= max(ceiling ranks)`. The union over groups of `{v : v.rank <= ceiling_g}` is `{v : v.rank <= max_g ceiling_g}`, the same set. The lowest level is implicit for everyone today (fallback at `rbac.py:85-86`) and stays implicit (design §3.2) |
| A-2 | **The flow needs no change** | **CONFIRMED** | `appliance/ragtiny.json` only routes by `classification_collection`, which the gateway picks. No rank logic in the flow |
| A-3 | **Search can switch from "rank ≤" to "collection of a held level" in one place** | **CONFIRMED** | `classified_retrieve` fans out over `allowed_collections(clearance_rank)` only (`retrieval.py:360-390`, scroll `:431`, hybrid `:463`). Agents and the query route both enter there. Legacy collections (`rag-docs` under UNCLASSIFIED) ride the level that owns them |
| A-4 | **Every rank comparison is known** (design §3.2 asks for all of them, switched together, with a grep pin) | **CONFIRMED, longer than the design's list** | **Reads/visibility:** `rbac.effective_clearance`; `users.list_users` (a second copy of the MAX rule in SQL, `users.py:62-70`); `auth.me`; `retrieval.allowed_collections`; `query_filters.resolve_allowed_sources` (`:188`); `documents.download` (`:160-171`), `_governance_gate` (`:305-316`), `list_documents` (`:726`, `:739`, `:813`), `_visible_gate` (`:975-990`, which also gates replace and retry); `purge.purge_document` (`:196-207`); `ingestion.visible_events_where` (`:90-93`); `document_identity.visible_matches` (`:251`); `compartments.visible_names` (`:224-254`); `legal_holds.document_provenance` (`:255-264`) and `_names_caller_may_see` (`:471-481`); `routers/compartments._visible_and_hidden` (`:554-578`); `prompts.prompt_visible` (`:51-71`); `agents.get_run` / `download_brief` (`:515-517`, `:562-572`); `classifications.list_classifications`. **Assignment:** `gateway._resolve_upload_classification` (`:632-684`); `prep.bootstrap` (`:244-246`) and `_resolve_choice`; `prompts._resolve_classification` (`:155-196`); `workflows._resolve_classification` (`:121-153`) and `_validate_scoping` (`:156-203`); `agents._resolve_ceiling` (`:98-117`). **Agents:** run-start `min()` (`agents.py:291-294` ✔); brief level `max(cited_ranks)` (`agent.py:371-377` ✔). **Faces:** `access_filter` (`faces.py:143-169` ✔), `video_source_visible` (`:705-717`). Full inventory with every line: the sweep report, reproduced in the brief §4 |
| A-5 | **The desktop app is unaffected if rank stays the wire identity of a level** | **CONFIRMED** | The desktop compares ranks only for equality and membership (`prep/model.ts:423-440`, `commands/mod.rs:741`, `session/mod.rs:76`) and trusts the server's `assignable_classifications`. A Prep bootstrap that returns the held set needs no desktop change |
| A-6 | **Agents carry over unchanged** | **FAILS as worded** | An agent stores **one** `clearance_id` (`0015:48`); a run stores one `effective_clearance_id` (`:72`); a brief stores one `classification_id` (`:101`). The design's rule is `Lv(run) = Lv(agent) ∩ Lv(invoker)` (§3.2), which needs the agent's level **set**, and a brief that cites A and B material has two levels. **Decision for Tery (brief γ, δ)** |
| A-7 | **Faces can filter on a held set** | **CONFIRMED, needs an index** | Every face point already carries `classification_code` (`faces.py:575-599`; `reindex_faces.py:29-32` refuses a point without it). There is **no payload index on `classification_code`** (indexes: `compose/init/qdrant-faces-init.sh:79-85`, `auto/purgefaces.sh:174-178`; only `classification_rank integer`). The filter becomes `classification_code match any <held codes>`; the index is added by the appliance's Qdrant init job (`auto/`), online, no re-embed |
| A-8 | **The migration preserves access exactly (T-20)** | **CONFIRMED by construction; provable** | A-1. The proof is a SQL equivalence in the checkpoint: for every active user, the levels from `group_levels` equal `{v : v.rank <= the old MAX rank from the frozen group_classifications}`, plus the visible-document set per fixture account before and after |
| A-9 | **`group_classifications` can simply be frozen** (design §3.3: the app role loses write access) | **FAILS as worded; needs a check** | Groups are **hard-deleted** (`routers/groups.py:230`, `DELETE FROM groups`), and both tables cascade on the group FK. Whether an `ON DELETE CASCADE` still works once `kuloko_api` loses DELETE on `group_classifications` must be **measured** on the stack, not assumed (Postgres runs RI actions as the table owner, which should make it work). If it does not, the freeze keeps DELETE. Brief §4 step 1 states the check |
| A-10 | **Hide unused levels (Q-26) fits the immutable-ladder grant** | **CONFIRMED, needs a column** | Add `classifications.hidden boolean NOT NULL DEFAULT false` and grant `UPDATE (hidden)`. Rank, code and collection stay immutable. "Unused" is checkable: no `document_classifications` row at the level and no `group_levels` grant of it (Q-26), plus prompts, workflows and agents that reference it (they hold a `classification_id`) |
| A-11 | **About 20 test fixtures keep working** | **FAILS** | Roughly 20 setup scripts write `group_classifications` directly as a single-row upsert (`tests/wp*_setup.py`, `wpc*_setup.py`, `wpux*_setup.py`, `wpac1_setup.py`, `step42_actor_setup.py`, `retrieval-eval/eval_setup.py`, `docs/checkpoint_wp_ac2.sh:270`). After AC3 nothing reads that table, so those fixtures would grant nothing. **Each must write `group_levels` (the ≤-set) instead.** Mechanical, like AC2's helper change. A small SQL function `grant_levels_up_to(group, code)` keeps each change one line |
| A-12 | **Unmapped documents stay at the lowest level** | **CONFIRMED** | `document_rank` (`documents.py:141`), `visible_events_where` (`min(rank)`), `legal_holds` (`else 0`) all fall back to the lowest level, which every user holds implicitly. Unchanged |
| A-13 | **The UI computes nothing that enforces** | **CONFIRMED** | Every web rank comparison is a picker convenience; the server enforces: `IngestPanel.tsx:1590-1592, 2674-2675`, `PromptBuilderScreen.tsx:480-481`, `WorkflowBuilderScreen.tsx:605-608, 1129-1133`, `lib/agents/runProgress.ts:80-86`, `lib/dashboard/marking.ts:21`. They switch to "in the held set" with the server |
| A-14 | **The C-series checkpoints, suite and eval run unmodified after AC3** (design §8: "identical on the day of migration") | **FAILS for the ones that pin the mechanism, holds for the ones that pin access** | Access assertions stay identical (that is T-20). But some assert the **mechanism**: `acceptance_phase1.sh:104` (PK `group_id` alone), `:124-126` (`/me` rank), `:195-230` (`/api/classifications` `ceiling`), `:392, 412-418, 504-525` (`PUT /ceiling`), `:1923-1985` (the agent `min()` rule); `run_eval.py:79-91, 274-288` (`CLEARANCE_RANK`, `r <= rank`); `wpac1_starvation_probe.py:102-106, 199-201` (passes a rank to `classified_retrieve`); backend `test_faces.py:27`, `test_sface.py:92, 447`, `test_access_pushdown.py:96-97, 184`; UI `agent-studio.test.tsx:93-107`, `gap-audit-users-groups.test.tsx:163`, `gap-workflows-dashboard.test.tsx:44-50`. Each changes on purpose and is recorded in its header |
| A-15 | **Rename keeps working** | **CONFIRMED** | It writes `display_label` by code (`classifications.py:111`) and is independent of how levels are granted |

## Observations outside scope

- **O-1. `face_records_for_answer` has no hidden-set pushdown.** `faces.py:973` calls
  `model_access_filter(clearance_rank, compartment_ids)` without `hidden`; the other face paths pass
  it. Compartment coverage still applies through the payload `compartment_id` clause, so this is
  not a known leak, but it is the one face path AC1's pushdown did not reach. Logged for a later WP.
- **O-2. Some display code assumes ranks 0..3** (`brief._RANK_COLOURS` `brief.py:214-215, 265`;
  `lib/chips.ts:3-10`; `ClassificationBadge.tsx:14`; `GeneratedDashboardPage.tsx:121, 187`). With
  hide unused levels they still work (ranks do not change). Noted so AC5F's industry sets do not
  assume they can reseed ranks.

## What this means for the brief

- **No STOP.**
- **Must decide (Tery):** agents' level set (A-6), a brief's level when it cites several (A-6),
  whether to split AC3 into an engine half and a screen half (brief ζ).
- **Must state:** the cascade check before freezing (A-9), the fixture change (A-11), the
  mechanism assertions that change on purpose (A-14), the faces index in `auto/` (A-7).

---

## What the AC3a build found (2026-11-04; decisions locked "all as recommended")

1. **One predicate, `levels.py`.** `rbac.effective_levels` returns a `Levels` set (cached under the
   permissions version key, `kuloko:levels:v{ver}:{uid}`). `effective_clearance` survives only as
   "the most sensitive held level", for display and audit. Every site in A-4 now asks
   `holds_rank`/`holds_code`, or uses `rank = ANY(:ranks)` in SQL.
2. **Five rank comparisons stay, marked `# level-order:`.** None decides access. Each works out a
   document's or object's own level: `document_rank` (a page takes the most sensitive of its own
   and its parent's mapping), the register roll-up (two lines), the events feed's level for a page,
   and a workflow step's level relative to its own workflow. The pin excludes `levels.py` and lines
   carrying that marker.
3. **The A-9 freeze needs no measurement in AC3a.** Migration 0028 revokes only INSERT and UPDATE
   on `group_classifications`. The app role keeps SELECT (the T-20 check reads it) and DELETE (so a
   group delete cascades either way). The checkpoint still deletes a group as a check.
4. **The agent level picker keeps one value in AC3a.** It writes "that level and below, limited to
   the levels the editor holds" into `agent_levels`, so an agent never holds a level its editor
   doesn't. AC3b may turn it into chips like the role screen.
5. **For AC3b: a workflow step's level is still checked against the workflow's own level, not
   against the author's held set.** The old rule (step ≤ workflow ≤ author ceiling) implied the
   author held the step's level. With non-nested sets that no longer follows. AC3b's level chips
   are what first make such sets possible, so AC3b must add "the step's level is held by the
   author". Behaviour in AC3a is unchanged.
6. **The users list stopped duplicating the MAX rule in SQL.** It now calls `effective_levels` per
   user (cached; fine at appliance scale).
7. **The face index is created by `compose/init/qdrant-faces-init.sh`.** The appliance deploy
   builds its `qdrant-faces-init` ConfigMap from that file (`auto/lib/kuloko-control-plane.sh:319-328`),
   so it is the appliance path, not a Compose-only edit. `auto/purgefaces.sh` creates the same
   index (and the `source` index it was missing).

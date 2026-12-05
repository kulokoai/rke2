# WP-AC3 — Levels become tags; a company can hide the levels it doesn't use

**Status:** **LOCKED — Tery 2026-11-04: "all as recommended"; AC3a and AC3b BUILT (handoff §9a)** (γ, δ, ε, ζ and the two extra hide
conditions, §10). Assumptions confirmed in `docs/WP-AC3_LevelsAsTags_Assumptions_Confirmed.md`
(cited as **A-n**): no STOP condition. **Split into AC3a then AC3b (ζ).** Coding still waits on
AC2's checkpoint record (**Depends on**).
This is the third build WP of the WP-AC0 design (**LOCKED**, ratified by Mub 2026-11-03).
**Standing direction (Tery, 2026-11-03): backwards compatibility is not a goal.** No shims for old
API shapes or old clients. **The data rules still hold** (CLAUDE.md §6, §7.5): never hard-delete;
freeze, don't drop.
**Branch:** `temilson/access-control`. Local commits only unless Tery says to push.
**Depends on:** AC2 verified on Mike Rosen's appliance (`WP-AC2_Appliance_RunSheet.md`; deploy
checks and click test passed 2026-11-04, `checkpoint_wp_ac2.sh` pending). **Do not start coding AC3
until AC2's checkpoint is recorded in handoff §9a.**
**Source:** `WP-AC0_AccessControl_Design.md` §3.1, §3.2, §3.3, §8, §10a, §14 row AC3; decisions
Q-3, Q-25, Q-26; tests T-19, T-20.

---

## 1. Why this exists

**Today a level is a rung on a ladder.** A person holds one number, and sees every level at or
below it: Protected B means "B, and A, and Unclassified". Most organisations don't work that way.
Mub's example is a Payroll Clerk who should see Payroll's Protected A and Protected B material, and
a records role that should see Protected B case files without seeing every Protected A note
(Q-3: **tags, not a ladder**, Tery's decision, which differs from the first recommendation).

**And a company that needs fewer than four levels** still sees all four in every picker, filter and
chip (Q-26).

## 2. Objective

1. **A role holds a set of levels.** Holding Protected B no longer implies Protected A. The lowest
   level stays implicit for everyone, exactly as today's floor.
2. ~~**On the day of migration, nobody's access changes** (T-20).~~ **Changed by Tery, 2026-11-04:**
   each role's old ceiling becomes **that level only**; a higher level no longer includes the lower
   ones from day one (Tery, 2026-11-04: "We have NO valid data in the database. I don't see the need for backwards compat.").
3. **Every rank comparison switches together,** and a grep pin keeps a `rank <=` from coming back.
4. **Uploads follow Q-25:** any level you hold; the default is the most sensitive one you hold; a
   less sensitive one needs `classification.downgrade`.
5. **A company can hide a level it doesn't use** (Q-26), and unhide it any time.

## 3. Design decisions

| # | Decision | Status |
|---|---|---|
| α | **`group_levels (group_id, classification_id)` PK, `granted_by`, `granted_at`.** Backfilled from each group's ceiling as **that level only** (Tery, 2026-11-04; was "every level
with rank ≤ the ceiling's"). A user's levels `Lv(u)` = the lowest level ∪ every level any of their groups holds. `group_classifications` is **frozen** (kept, not dropped; the app role loses INSERT/UPDATE) once the cascade check passes (A-9) | AC0 §3.3, Q-3: **locked** |
| β | **The upload level rule (Q-25):** any held level; default = the most sensitive held level (highest rank); choosing a held level that is not the most sensitive needs `classification.downgrade`. The same rule for prompts (they already use the upload rule). Workflows keep today's looser rule (any held level, no downgrade needed) | Q-25: **locked**; workflows proposed |
| — | **Rank stays, for order only:** display order, the upload default, the downgrade rule. Rank, code and collection stay immutable. **Rank stays the wire identity of a level** for the desktop (A-5), so the desktop needs no change | AC0 §3.1: **locked** |
| — | **Visibility of anything with one level** (a document, a prompt, a workflow, an agent, a brief) = that level is in the viewer's set. The lowest level is always held | follows from Q-3 |
| — | **Search:** collections of the held levels (and their legacy collections). **Faces:** `classification_code match any <held codes>`, with a new keyword index added by the appliance's Qdrant init job (A-7) | AC0 §3.2: **locked** |
| — | **Download above your levels stays 403** (Q-22, unchanged) | locked |
| — | **Hide unused levels (Q-26):** `classifications.hidden` (app role `UPDATE (hidden)`). A level can be hidden only while **no document is at it, no role grants it, and no prompt, workflow or agent uses it**, and at least one level stays visible. The lowest level cannot be hidden (it is everyone's floor). A hidden level leaves every picker, filter, chip list and the role screen; unhiding is always allowed. Audited (`classification.hidden` / `.unhidden`). Rank, code and collection never change | Q-26: **locked**; the extra prompt/workflow/agent and lowest-level conditions **Tery 2026-11-04: yes** |
| **γ** | **Agents' levels.** An agent stores one ceiling today; a run uses `min(agent, invoker)` (`agents.py:291-294`). **Proposed:** an agent holds a **level set** (`agent_levels`, backfilled as "≤ its ceiling"), chosen in the agent editor from the editor's own held levels; a run's set = agent's set ∩ invoker's set (AC0 §3.2). The run records its set. **Alternative:** keep one ceiling per agent, read as "every level ≤ it" (simpler, but agents stay ladders) | **Tery 2026-11-04: as proposed** |
| **δ** | **A brief's level when it cites several.** Today a brief takes the highest cited rank (`agent.py:371-377`); a reader below it gets `findings_withheld`. **Proposed:** the brief records **every** level it cites; a reader must hold **all** of them to see the findings or download; the chip shows the most sensitive. When levels are nested (every account on migration day) this is identical to today | **Tery 2026-11-04: as proposed** |
| **ε** | **API shape.** `GET /api/auth/me` and `GET /api/classifications` drop `ceiling` and return `levels` (the held codes), `default_code` (most sensitive held), `can_downgrade`, and each level's `hidden`. `PUT /api/groups/{id}/ceiling` is replaced by `PUT /api/groups/{id}/levels` (a set). `API_LEVEL` 4 → 5; the web UI and desktop require 5 (the desktop's Prep contract is unchanged, A-5, but it shares `apiCompat`). **Proposed** as written | **Tery 2026-11-04: as proposed** |
| **ζ** | **One WP or two.** **Proposed: split.** **AC3a (engine):** `group_levels`, every comparison, faces index, agents (γ), briefs (δ), the API (ε) — and the role screen keeps a **single level picker, which grants only the chosen level** (Tery, 2026-11-04; it first wrote the ≤-set). **AC3b (screens):** level chips on the role screen, the "holds B but not A — intended?" warning, hide unused levels (T-19). Each is half the risk and verifies alone. **Alternative:** one WP, as AC0 §14 lists it | **Tery 2026-11-04: as proposed** |

## 4. What to build

The full inventory is A-4 (and the sweep behind it). In order:

**Backend**
1. **Migration `0028_levels_as_tags`:** `group_levels` + backfill (≤-set per ceiling, `granted_by`
   NULL, `granted_at` now); `agent_levels` + backfill if γ; `agent_runs.effective_level_ids uuid[]`
   and `agent_run_briefs.level_ids uuid[]` if γ/δ (nullable; legacy rows read through their single
   id); `classifications.hidden` + `UPDATE (hidden)` grant (AC3b if ζ). **Before** revoking writes on
   `group_classifications`, the checkpoint proves a group delete still cascades with the revoked
   grant (A-9); if not, the freeze keeps DELETE. A SQL helper `grant_levels_up_to(group, code)` for
   fixtures (A-11). Idempotent (the 0021–0027 pattern).
2. **`rbac.effective_levels(user_id)`** replaces `effective_clearance`: `{codes, ranks, rows,
   most_sensitive}`, cached under the same permissions version key, invalidated by the same writers
   plus the new levels writer. `users.list_users` stops duplicating the MAX rule and calls it.
3. **One helper, `levels.py`:** `holds(levels, code_or_rank)`, `collections_for(levels)`,
   `default_upload_level(levels)`, `needs_downgrade(levels, chosen)`. Every site in A-4 calls it.
   **Grep pin:** no `rank <=`, `rank >`, `rank <`, `max(c.rank)` or `ORDER BY c.rank DESC LIMIT 1`
   used for access outside `levels.py` and the display-only allowlist.
4. **Switch every site in A-4 together:** retrieval, query filters, register, download, governance,
   details/retry/replace gate, purge, events feed, register-lookup, `visible_names`, provenance,
   compartment splits, prompts, agents (γ), briefs (δ), workflows, Prep bootstrap, the upload
   resolver, `/api/classifications`, `/api/auth/me`, users list.
5. **Faces:** `access_filter` → `classification_code match any`; `video_source_visible` → held
   check; the `classification_code` keyword index on `faces` and `frdescription` in the appliance's
   Qdrant init (`auto/`), online.
6. **Groups router:** `PUT /api/groups/{id}/levels` (set, audited `group.levels.updated` with
   added/removed), system groups refused as today. `API_LEVEL = 5`.

**Web UI**
7. Every picker and gate in A-13 switches to the held set (`levels`, `default_code`). Role screen:
   AC3a keeps one "highest level" select writing the ≤-set; AC3b turns it into level chips (each
   level ticked on its own, with **no warning** when a level is skipped — Tery, 2026-11-04:
   "Skipping a level is not suspicious. Remove this warning.") and adds Hide / Unhide on the rename
   panel. `REQUIRED_API_LEVEL = 5`.

**Desktop:** none beyond the shared `apiCompat` level (A-5). The mock appliance reports API 5.

**Tests**
8. The ~20 fixtures that write `group_classifications` write `group_levels` via the helper (A-11).
   The mechanism assertions in A-14 change on purpose, each recorded in its header, shown failing on
   the old expectation and passing on the new.

## 5. Out of scope

- Labels, cases, role templates (AC4–AC7). Industry starter sets and the first run (AC5F).
- Choosing the number of levels at install (Q-26: deferred). Adding or deleting levels.
- O-1 (`face_records_for_answer` pushdown) and O-2 (rank-colour helpers).

## 6. Acceptance criteria — `docs/checkpoint_wp_ac3.sh`

Positive control before every negative. Audit assertions use an `id` watermark.

| # | Check | Pass |
|---|---|---|
| 1 | **Backfill, in SQL:** every group untouched since the migration holds exactly its old ceiling level in `group_levels` (no lower levels); every untouched agent holds exactly its `clearance_id` | zero rows differ |
| 2 | ~~T-20 end-to-end equivalence~~ **dropped** (Tery, 2026-11-04: no backwards compatibility; the migration does not preserve the ladder) | — |
| 3 | **Cascade:** a throwaway group with levels is deleted through the API | its `group_levels` and `group_classifications` rows are gone; no error (A-9) |
| 4 | **T-19 tags (AC3b if split):** a role granted Protected B but **not** Protected A | sees B documents; **no** A documents in search, register, download (403) or events; no warning is shown (Tery, 2026-11-04). Positive: add A, A appears |
| 5 | **Upload rule (Q-25):** holder of {A, B} | default B; B accepted; A refused without `classification.downgrade`, accepted with it; C refused (not held) |
| 6 | **Agents (γ):** agent {A, B}, invoker {B} | the run searches B only; the run records {B} |
| 7 | **Briefs (δ):** a brief citing A and B | a reader holding only B gets `findings_withheld` and a 404 on download; a reader holding both sees it |
| 8 | **Faces:** a face at A, viewer holding only B | not returned; positive: viewer holding A sees it |
| 9 | **Hide (Q-26):** hide a level with a document at it | refused; hide an unused level → gone from `/api/classifications` pickers, register filter, role screen; unhide → back; both audited |
| 10 | **Hide floor:** hide the lowest level; hide the last visible level | both refused |
| 11 | **Pin:** no access-deciding rank comparison outside `levels.py` | grep clean |
| 12 | **Old route gone:** `PUT /api/groups/{id}/ceiling` | 404/405 |

**Existing gates:** suite, eval (`GATE: GREEN`, 0 fail, 0 skipped), C-checkpoints, T-9 probe:
**access assertions identical**; the mechanism assertions in A-14 change on purpose.

## 7. Commit

```
WP-AC3: levels become tags; every rank comparison switched together
```
If ζ splits it: `WP-AC3a: levels become tags (engine, no access change)` and
`WP-AC3b: level chips and hide unused levels`.

## 8. Verification on Mike Rosen's appliance

Same shape as AC1/AC2 (deploy, click test, one command), on `https://query.rag.local:7443`:
1. Deploy; the migration shows `0028`; `API_LEVEL` 5; rebuild the desktop app.
2. **Click test:** every existing account sees exactly what it saw before (spot-check the AC2
   accounts); the role screen; an upload's default level; (AC3b) a B-not-A role (no warning), hide
   and unhide a level.
3. **One command:** `checkpoint_wp_ac3.sh` through the k3s stand-in. Check 2 needs its "before"
   capture taken **before** the deploy — the run sheet says so first.

## 9. Size

Larger than AC2 in backend surface (about 30 call sites in ~18 files), smaller in UI. One migration,
one new helper, the groups router, faces and the Qdrant init job, ~8 UI files, the shared
`apiCompat`, ~20 fixtures and the A-14 assertions. **No flow patch, no file moves, no re-embed.** The
risk is a missed comparison; the pin and T-20 are the guard.

## 10. Decisions — answered by Tery, 2026-11-04 ("all as recommended")

- **γ** agents: **a level set**; a run uses agent ∩ invoker.
- **δ** briefs: **every cited level is recorded; a reader must hold all of them.**
- **ε** API: `levels` / `default_code` / `can_downgrade` / `hidden` replace `ceiling`;
  `PUT /levels` replaces `PUT /ceiling`; **API level 5**.
- **ζ** **split: AC3a (engine, no access change) first, then AC3b (chips, hide).** The gap warning
  was later removed by Tery (2026-11-04): skipping a level is not suspicious.
- Hide conditions: **yes** to both (not while a prompt, workflow or agent uses the level; never the
  lowest level).

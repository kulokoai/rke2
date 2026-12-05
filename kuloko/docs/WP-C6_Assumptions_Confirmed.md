# WP-C6 §8 — assumptions confirmed against HEAD (`f373bc5`), 2026-08-02

**Revision note (recorded, not relitigated).** The brief copied to `docs/WP-C6_CompartmentLifecycle_Kickoff.md`
at session start (`cp .../WP-C6_CompartmentLifecycle_Kickoff.md`, 15739 bytes, no §3a, seven decisions
α–η) was a stale pre-ratification draft. `/mnt/c/Users/MUB/Downloads/` held three later revisions
(`_2`, `_3`, `_4`, up to 27440 bytes, the last timestamped alongside the kickoff prompt itself); `_4`
matches the kickoff prompt's own quotes verbatim (§3a, θ, the artifact-typed hold table) where the
un-suffixed copy does not. Replaced `docs/WP-C6_CompartmentLifecycle_Kickoff.md` with `_4`'s content
before doing anything else — the same class of fix as the WP-UX1 kickoff's PROPOSED-vs-LOCKED gap, just
a bigger delta this time. All citations below are against the now-correct file: eight decisions
(α–η + θ), §3a "evidentiary posture" ratified, δ/ε revised to artifact-typed, ζ ratified as
documented-procedure-not-bypass, θ added 2026-08-02 as the enforcement fix WP-UX1 deferred here.

Preamble state: branch `phase1b-value` at `f373bc5` (WP-UX1) — as expected. Baseline healthy before
any work: `tests/smoke_phase0.sh` **81 passed, 0 failed**
(`run-logs/smoke_baseline_c6_20260802-*.log`).

1. **Grants survive deactivation — CONFIRMED.** `routers/compartments.py:deactivate_compartment`
   (line 217) does exactly one write: `UPDATE compartments SET active = false WHERE id = :id`. It never
   touches `group_compartments`. `grant_membership` refuses new grants on an inactive compartment
   (409, "compartment deactivated") but `revoke_membership` is explicitly allowed on one ("revoking
   from a dark compartment only ever narrows") — so existing grants are untouched by deactivation and
   only shrink if someone deliberately revokes. β's "reactivation restores the grants that were never
   removed" holds as designed; no re-grant logic is needed.

2. **`checkpoint_wp_c0.sh` §B/§C unaffected by migration `0019` — CONFIRMED.** §B (`check_col`, lines
   43–55) asserts eight *specific named* columns exist (`compartments.{key,label,active,created_by}`,
   `group_compartments.{group_id,compartment_id}`, `document_compartments.{document_name,
   compartment_id}`) — adding `retired_at`/`retired_by` introduces no column it checks against and
   removes none. §C (lines 58–85) asserts `document_compartments → compartments` FK is `RESTRICT`
   (confirmed live: `confdeltype='r'`) and `compartments.key` is `UNIQUE` — migration `0019` touches
   neither constraint. Both sections pass unmodified.

3. **A new append-only `legal_holds` table, not columns on `document_governance` — CONFIRMED.**
   `document_governance` (schema inspected) is a single mutable row per `document_name` — every write
   is `UPDATE`/upsert-in-place (`governance_upsert`), no history retained, no notion of artifact type
   (documents only). That is the wrong shape for an evidentiary record: §3a requires *when held, by
   whom, when released, why* to survive forever, and requires typing by `(artifact_type, artifact_id)`
   to cover `agent_brief` today and `report`/`export` later without a second migration. A new table is
   correct; grants will be `SELECT, INSERT` only (the strict `audit_log` idiom — `0001` grants exactly
   that, no `UPDATE`/`DELETE` — which satisfies acceptance line 9 more literally than `prompt_versions`,
   whose `DELETE` grant exists only to let its `ON DELETE CASCADE` fire and does not apply here since
   `legal_holds` has no parent-row FK to cascade from).

4. **How `documents.purge` resolves its target — CONFIRMED, one route, one place for the hold check.**
   `routers/purge.py` has exactly one `@router.post` (`"/{filename}/purge"`, confirmed by grep — the
   same invariant WP-UX1's checkpoint line 14 already proved). Inside it: clearance gate → confirm gate
   → the C2.1 compartment no-oracle gate (`document_tags` + `user_compartment_set`, 404 if not covered)
   → `resolve_purge_names(name)` → `remove_vectors`. The hold check belongs immediately after the
   compartment no-oracle gate and before `resolve_purge_names`: no-oracle does NOT apply to it (per §3a
   / ε: "the actor already holds the slug, the clearance and the coverage to reach the document, so
   they know it exists" — a hold refusal names the hold rather than hiding behind a 404). Holds are
   artifact-typed on `(artifact_type='document', artifact_id=<parent document_name>)` — the same
   parent-name convention `document_governance`/`_parent_of` already use for split-page rollup
   (`compartments.py`'s `source_tag_names` / `governance.py`'s `parent_of` are the same regex-derived
   function, already shared) — so a hold applies to the whole logical document, not per split-page
   file, matching how governance and compartment tags already behave.

5. **`zz-pixel-check` — CONFIRMED, exactly as the brief states.** Live query:
   `id=707053c2-9885-45fa-9237-45b26a94ffa4, key=zz-pixel-check, active=f`, tagging exactly
   `C3 Handcheck.pdf` and `S-34_E_092.pdf`. **Plan: leave it dormant.** The brief does not mandate
   remediating it as part of this WP's build (it is offered as "the natural migration test case" for
   hand-verifying β/γ against real, pre-existing dormant data — not as an automated-checkpoint fixture,
   which will use fresh `zz-smoke-c6-*` ephemeral compartments/docs so the checkpoint never mutates the
   standing corpus). It will be exercised read-only (or reactivate-and-revert) during the hand UI pass,
   never left reactivated by an automated run.

6. **ζ is ratified — no bypass built, none proposed.** Confirmed read of the ratified §3a/ζ reasoning:
   α (reversible dormancy) + β (reactivate) + γ (empty-before-retire, with a supported emptying path)
   together mean no document is ever permanently unreachable, so every scenario break-glass would serve
   (court order against a non-member, an orphaned compartment, urgent access to dormant material) has an
   ordinary, audited, two-step path already. Nothing encountered while confirming assumptions 1–5 or 7–8
   suggests a gap that would need one; if the build surfaces such a gap, per the brief that means β or γ
   has a hole, and the fix is closing that hole, not adding a bypass. Flagged here as the explicit
   pre-build check the stop condition asks for.

7. **No user-facing agent-brief/run delete path exists — CONFIRMED.** Grep of `routers/agents.py`
   shows only `GET /runs`, `GET /runs/{run_id}`, `GET /runs/{run_id}/brief`, `POST ""`,
   `POST "/{agent_id}/run"`, `PATCH "/{agent_id}"` — no `DELETE` anywhere. `checkpoint_wp_c4.sh`'s trap
   removes fixture runs via raw `kuloko_admin` SQL (`DELETE FROM agent_runs WHERE agent_id IN …`),
   confirming there is no application path to reach for. Per the brief: build the artifact-typed hold
   row for `agent_brief` regardless (near-zero cost — the table is generic over `artifact_type` already),
   and assert the *absence* of any brief-delete/purge path in `checkpoint_wp_c6.sh` (acceptance line 13)
   rather than skipping the check — so the day a Phase D delete path lands without consulting
   `legal_holds`, this checkpoint fails loudly instead of silently.

8. **The retention rules engine is out of scope — confirmed understanding, watched during build.**
   §3a is explicit: C6 ships the *mechanism* (hold, release, blocked purge, attestable history via
   `legal_holds` + the already-immutable `audit_log`); a rule-authoring/attachment/scheduling engine is
   its own, later track, with `appliance_policies` and `document_governance.review_interval_days`/
   `expiry_date` as the existing precedent it would build on. Nothing in §4's build list requires rule
   authoring, attachment, or scheduling — hold apply/release is a direct, explicit, human-triggered
   action, not a rule evaluation. Will stop and report if the implementation starts growing in that
   direction.

**All eight confirmed, no redesign needed, both hard stop conditions (assumption 1, assumption 6/ζ) hold
clean.** Proceeding to build migration `0019`, β/γ/ζ, δ/ε, θ, the admin UI, the `checkpoint_wp_c3.sh`
rewrite, `checkpoint_wp_c6.sh`, and `docs/Kuloko_Emergency_Compartment_Access_Procedure.md`.

# WP-C6.1 §8 — assumptions confirmed against HEAD (`67600ff`), 2026-08-04

Preamble state: branch `phase1b-value` at `67600ff` (WP-C6) — as expected. Baseline healthy before any
work: `tests/smoke_phase0.sh` **81 passed, 0 failed** (`run-logs/smoke_baseline_c61_20260804-*.log`).

The brief copied to `docs/WP-C6.1_Remediation_Kickoff.md` was verified against the stated shape (§3
with α/β/γ/δ, §6 with 11 acceptance lines) before reading — present and correct on the first copy this
time; unlike UX1 and C6, no stale/missing-file recovery was needed here beyond the initial `cp` from
Downloads (the file was simply absent from `docs/`, not stale — copied and verified against the header's
two litmus checks before proceeding).

1. **Does `documents.purge` delete `document_compartments`? — CONFIRMED NO, and this changes the design
   for the better.** Grep of `routers/purge.py` shows exactly three `DELETE FROM` targets:
   `document_classifications`, `ingest_files`, `document_governance`. `document_compartments` is never
   touched. **Live-verified** end to end (fixture doc tagged, purged, re-queried): the tag row survives
   purge unchanged (`compartment_id` still resolves), while `document_classifications` drops to 0 rows.

   **Consequence for α's design (a refinement on the brief's own table):** since the tag SURVIVES purge,
   the compartment source does **not** need the `ingest.upload` audit-row fallback the brief proposed —
   the live `document_compartments` tag can be read uniformly in both the live and purged branches,
   exactly the same `document_tags()`/`covered()` helpers the C1/C2-β predicate already uses elsewhere.
   Only **classification** needs the audit-row fallback, because only
   `document_classifications` is deleted. This is simpler than the brief's four-cell table (live
   classification / live compartment / purged classification / purged compartment) — it collapses to:
   classification is live-or-audit-fallback; compartment is **always** live (present or absent, D3's
   "untagged = visible" rule applies identically to a purged-but-untagged document).

   **The orphan risk is real — confirmed, and it already bites C6's retire check today, independent of
   this WP.** `document_compartments.document_name` has no FK to any documents table (there is no
   documents table), so purging a tagged document leaves its tag row behind with nothing enforcing its
   removal. **Live-reproduced:** created a compartment, uploaded+tagged a document into it, purged the
   document (classification mapping dropped to 0 rows, tag row unchanged), then called
   `POST /compartments/{id}/retire` — refused, `"compartment still holds 1 document(s)"`, even though the
   underlying document is gone. Two further observations, both out of this WP's scope but worth
   recording: (a) the **individual** C2 editor (`PUT /documents/{name}/compartment`) cannot clear the
   orphaned tag either — it 404s, because `_document_exists()` checks `document_classifications`/
   `ingest_files`, both gone post-purge, so the per-document editor is bricked for a purged name; (b) C6's
   own **bulk** retag/release endpoint (`POST /compartments/{id}/retag`) *does* work on it — it operates
   directly on `document_compartments` by `compartment_id`, with no existence check — so retire is not
   permanently blocked, just reachable only via the bulk path, not the per-document one. Flagging for the
   backlog, not fixing here (out of scope per §5's table — no code change to purge or retag is asked for).

2. **Is `/provenance` called from the UI anywhere? — CONFIRMED NO.** Grep of `ui/src` for `provenance`
   hits only `ModelsScreen.tsx` (an unrelated model-catalog metadata field) and the `getDocumentProvenance`
   client function itself in `controlPlane.ts` (written during C6, never called from a component). No
   screen will observe the 200→404 contract change.

3. **Where the sweep query lives, and the JSON shape — CONFIRMED.** The current current-membership sweep
   is `routers/legal_holds.py`'s `apply_compartment_hold`/`release_compartment_hold` (the `agent_runs
   JOIN agent_group_members JOIN group_compartments` join). `agent.run.started`'s audit detail is written
   in `routers/agents.py`: `compartments = agent_comps & invoker_comps` (a frozenset intersection of
   compartment-id strings), then `"compartments": sorted(compartments)` — **always a JSON array of
   compartment-id strings when the key is present**, never a bare string or object. Confirmed **three**
   distinct, differently-treated cases exist live in the corpus:
   - key **absent** (79 rows, pre-C4) → γ's "treat as in scope" branch;
   - key **present, empty array** (92 rows — a real C4+ run whose agent/invoker intersection was
     genuinely empty) → **not** swept (acceptance line 8);
   - key **present, non-empty array** (remaining rows) → swept for the ids listed (acceptance line 6/7).
   `detail ? 'compartments'` (JSONB key-exists) is therefore the correct absent/present test — a
   `detail->'compartments' = '[]'` check is a **different**, valid, non-vacuous case, not an edge case
   to collapse into "absent."

4. **Run counts — CONFIRMED exactly as the brief states.** `SELECT count(*) FROM audit_log WHERE
   action='agent.run.started'` → **209**. Without the field → **79**. With the field but an empty array
   → **92** (not previously called out in the brief's table, but directly relevant to acceptance line 8
   and confirmed live). Sweeping all 79 pre-C4 runs as in-scope is a one-off, bounded, and — per C6's own
   design — releasable individually via the existing per-brief hold/release endpoints if a records
   officer later determines a specific one was over-held.

5. **§3a.2 continuity of possession — CONFIRMED it survives gating; not a stop condition.** The
   `document.purge` audit row carries `document_classification` (live-verified: `UNCLASSIFIED` on the
   test fixture), and — per assumption 1 — the compartment tag needs no fallback at all since it is never
   deleted. Coverage gating adds a refusal path for non-entitled/under-clearance callers; it does not
   remove or obscure `sha256`, `uploaded_at`, `retained_under`, or classification for an **entitled**
   caller post-purge — the exact continuity §3a.2 requires. No trade-off exists here; proceeding.

**All five confirmed; assumption 5's stop condition does not trigger.** Proceeding to build α (coverage
+ clearance gating on `/provenance`, reusing `document_tags`/`covered`/`user_compartment_set`/
`effective_clearance` — no new predicate), β (re-key the brief sweep to `agent.run.started`'s audited
compartment set), γ (the two-branch fallback, exactly as revised 2026-08-03 — no third branch), and δ
(the two brief corrections to `docs/WP-C6_CompartmentLifecycle_Kickoff.md`, documentation only).

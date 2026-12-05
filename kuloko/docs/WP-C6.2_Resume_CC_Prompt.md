# WP-C6.2 — resume prompt (after the spend-limit interruption)

*Paste into a fresh Claude Code session. The previous session was cut by an org spend limit, not by an
error — nothing failed, and the work is on disk.*

---

Resume WP-C6.2. A previous session was interrupted mid-build by a spend limit. **The work landed; only
the final steps were cut.** Verify before rebuilding anything — the recurring lesson on this project is
that interrupted work is usually complete and it is the report that got lost.

**State to expect (verify, do not assume):**

- Branch `phase1b-value` at **`053910d`** (WP-C6.1). Nothing was committed for C6.2.
- `docs/WP-C6.2_Assumptions_Confirmed.md` — **complete, all 5 assumptions answered. Do NOT redo it.**
- `backend/kuloko_api/routers/legal_holds.py` — modified (α, the state-aware provenance gate).
- `backend/kuloko_api/routers/compartments.py` — modified (γ, the retire gate).
- **Not yet written:** `docs/checkpoint_wp_c6_2.sh` and `tests/wpc62_setup.py`.

**Start here:**

1. Read `CLAUDE.md`, run the baseline health checks, confirm HEAD. **STOP if the baseline is unhealthy.**
2. Read `docs/WP-C6.2_Assumptions_Confirmed.md` in full — it is your own prior work and it answers all
   five assumptions, including the nine-call-site classification.
3. Read `docs/WP-C6.2_AttestationSurvivesDormancy_Kickoff.md` (the brief; α, β assert-only, γ).
4. **Read your own uncommitted diffs** — `git diff -- backend/kuloko_api/routers/legal_holds.py` and
   `git diff -- backend/kuloko_api/routers/compartments.py` — and report what α and γ currently
   implement. Do not rewrite working code; complete it.

**Working-tree note:** `.gitignore` is modified and `auto/02-secrets.yaml.example` is untracked — these
are Mub's in-progress repo-migration work, **not yours**. Leave them alone, and stage only your own files
by explicit filename, as on every prior WP.

**One addition to γ, decided 2026-08-06 in response to your assumption 4.** You found that
`GET /compartments/manage` (`manage_list`) computes its **own** raw
`SELECT count(*) FROM document_compartments` subquery, separate from the retire gate — so after γ the
admin list would show "N document(s)" and "Contents (N)" while retire reports zero live documents and
succeeds. That is actively misleading: a manager would believe they cannot retire a compartment they can.

**Extend γ so all three agree on "documents that still exist":** the retire gate, `manage_list`'s
`document_count`, and the `GET /compartments/{id}/documents` contents list. Reuse the single
`_document_exists` notion rather than adding a fourth raw count. Add an acceptance line: *a compartment
holding only orphaned tags reports a document count of 0 in `manage_list`, lists no contents, and
retires successfully.*

**Then finish the WP:**

- Write `tests/wpc62_setup.py` (`zz-smoke-c62*`, run-scoped) and `docs/checkpoint_wp_c6_2.sh` covering
  §6's 11 lines **plus the γ-consistency line above**. House style: EXIT trap purging its own fixtures
  **including `ingest_files` accounting rows**, `GATE`/`DB_CONTAINER`/`RID` overridable.
  **Lines 1 and 10 are leak-gated: zero tolerance.** Line 2 is the positive control — without it line 1
  passes vacuously.
- **Clean up the live orphan** `Indiana Jones.docx` → `cassie` (purged 2026-08-01, audit `16888`).
  Report it; do not delete silently.
- Where C6.2 supersedes C6 or C6.1 assertions, name the lines and the reason in the new checkpoint's
  header **and** in the superseded script's header — checkpoints live in untracked `docs/`, so those
  comments are the only record.

**Record two findings** in `docs/WP-C6.2_Findings.md` (both are yours, from the assumptions work):

1. **§1's surface-class table was incomplete.** A third class exists — *mutation on a specific document*
   (`purge.py:224`) — correctly coverage-gated and deliberately unchanged. The C6.2 brief's §1 table
   should say so.
2. **Pre-existing C6.1 edge case:** a document whose classification INSERT succeeded but whose pipeline
   call then failed has a **live** `document_classifications` row while its `ingest.upload` audit row
   reads `success = false`, so provenance 404s it as never-existed. Not introduced by C6.2; for the
   backlog.

**Regression before commit:** `checkpoint_wp_c6.sh` and `checkpoint_wp_c6_1.sh` pass except where α/γ
deliberately supersede them; C0–C5.1 + W1 + UX1 green; `tests/acceptance_phase1.sh` green; retrieval eval
`--gate` GREEN with the C1 leak gate armed; tsc clean; vitest green apart from the known
`query-workspace.test.tsx` failure. C0's Sections D and E are stale by design (run C0 as
`NONADMIN_USER=alba`).

**Operational notes:** seed fixtures first · the suite's Part 1 teardown sweeps all `zz-smoke-*` accounts
· checkpoints sequential, never concurrent with the suite · `docker.exe stop cp-postgres` before the
suite, restart after · `tee` into `docs/run-logs/` and **read the log, not the terminal** · smoke password
`compartment-smoke-password-55` · `exit: 141` from a `yes |` pipe is SIGPIPE, not failure.

**Then** commit locally with the exact §7 message from the brief, **staging only your own backend/ and
tests/ files**, report back, and **STOP.** Do not start the W1 hand check, do not touch Phase D, and do
not stage or commit anything under `auto/`, `.gitignore`, or `docs/`.

# WP-UX1 — Claude Code kickoff prompt

*Paste the block below into a fresh Claude Code session (use `/clear` first). Everything after the
line is the prompt.*

---

Start WP-UX1. The brief is `docs/WP-UX1_HonestSignals_Kickoff.md` — **all six decisions (α–ζ) are
LOCKED as of 2026-08-01. Do not relitigate them.**

**Session preamble — do this first, in order:**

1. Read `CLAUDE.md` and the compose files.
2. Run the baseline health checks. **STOP and report if the baseline is unhealthy** — do not build on
   a sick stack.
3. Confirm branch and HEAD: expect `phase1b-value` at **`130f119`** (WP-W1). Report what you actually
   find. **Local commits only — never push.**
4. Read `docs/WP-UX1_HonestSignals_Kickoff.md` in full, then
   `docs/WP-W1_HandCheck_Findings.md` (the findings this WP closes) and
   `docs/Kuloko_Project_State_Handoff.md` §8, §9, §10 (data-model gotchas, eval/suite mechanics,
   the findings backlog).

**Then confirm the §8 assumptions BEFORE writing any code.** Report your answers to all eight and
write them up as `docs/WP-UX1_Assumptions_Confirmed.md`, following the format of the existing
`WP-C{3,4,5,5.1}_Assumptions_Confirmed.md` docs.

**Two of them are stop conditions:**

- **§8.1 — the ingestion events feed.** If the poll the UI already runs does *not* cover the
  just-uploaded document, or does not carry `stage` + `chunk_count`, **stop and report** — UX1-α's
  whole approach depends on it. Also verify the feed you intend to read is the **compartment-filtered**
  one; C2.1 closed `/api/ingestion/events` as an enumeration surface, and reading an unfiltered
  variant would reopen that leak.
- **§8.2 — the upload response contract is pinned.** `checkpoint_wp_c5_1.sh` §3 asserts the
  uncompartmented upload response is **exactly** `{filename, ok, size}` with no `compartment`
  substring. **Do not change that response body.** If you conclude α can't be done without changing
  it, stop and report rather than changing it.

**Scope discipline:**

- Display/signalling only. **No change** to `classified_retrieve`, the query path, coverage predicates,
  pipeline stages, or stored data. C1–C5.1 and W1 must be untouched.
- **Reuse the existing C1/C2-β predicates** for every entitlement question. Do not write a new one —
  scattered per-surface filters are how C2.1 happened.
- **UX1-ζ is a filter parameter on the existing `list_documents` (`GET /api/documents`)**, never a new
  endpoint and never a second query path. It must inherit clearance + compartment filtering for free.
- **No bulk purge.** Per-document `documents.purge` already exists and stays as-is; the checkpoint
  asserts no bulk purge endpoint exists.
- **UX1-γ branch two:** when the actor is not entitled to the compartment's name, the cue states that
  the document is restricted and **names nothing** — no name, key, slug, label, or id. This is a hard
  FAIL line, not a preference.

**Build, then write `docs/checkpoint_wp_ux1.sh`** covering all 14 acceptance lines in §6, in the house
style of `checkpoint_wp_c5_1.sh`: `zz-smoke-ux1-*` run-scoped accounts via a
`tests/wpux1_setup.py`, an EXIT trap that purges its own fixtures (vectors, mapping rows,
`ingest_files` accounting rows — see handoff finding #12, C5.1's trap missed that last one), and
`GATE`/`DB_CONTAINER`/`RID` overridable at the top. **Lines 7 and 12 are leak-gated: zero tolerance.**

You will need a **new zero-text fixture** (a small image-only PDF). **Do not reuse
`C3 Handcheck.pdf`** — it is tagged into the deactivated `zz-pixel-check` compartment and is therefore
dark to every account, including admins.

**Running the checks — operational notes from the 2026-07-31 sweep:**

- Fixtures first. Every cold checkpoint failure that day was an unseeded fixture, and each script's
  precheck names its own setup line.
- The acceptance suite's Part 1 teardown **sweeps all `zz-smoke-*` accounts**, so re-seed before any
  checkpoint run that follows a suite run.
- Run checkpoints **sequentially, never concurrent with the suite**.
- `docker.exe stop cp-postgres` before the suite — an unrelated container in the Docker Desktop engine
  publishes host 5432 and trips `smoke_phase0.sh`'s host-wide listener check, and the suite is
  `set -euo pipefail`, so that one failure aborts all 19 parts. Restart it afterwards.
- `tee` every run into `docs/run-logs/` and **read the log file, not the terminal** — on 2026-07-31 a
  checkpoint completed successfully while the terminal showed nothing.
- Checkpoints prompt via `read -rsp`; the smoke password for all `zz-smoke-*` accounts is
  `compartment-smoke-password-55`. An `exit: 141` from a `yes | …` pipe is SIGPIPE, **not** a failure —
  the script's own `RESULT` line is the authority.
- Watch for **vacuous passes**: a negative check that "passes" because authentication failed proves
  nothing. Confirm the positive control passed first.

**Then:** commit locally with the **exact §7 commit message** from the brief, report back, and
**STOP**. Do not start the hand check, do not start WP-UX2, do not touch Phase D.

**Regression before you commit:** `checkpoint_wp_c{0,1,2,2_1,3,4,5,5_1}.sh` + `checkpoint_wp_w1.sh`
green, `tests/acceptance_phase1.sh` green, retrieval eval `--gate` GREEN with the C1 leak gate armed,
UI typecheck clean, vitest green apart from the known `query-workspace.test.tsx` failure (handoff
finding #3 — prove it predates your change, don't absorb it). Two `checkpoint_wp_c0.sh` sections are
**stale by design** and are expected to fail: Section D (asserts the compartment tables are empty) and
Section E unless run as `NONADMIN_USER=alba` — see handoff findings #9 and #10. Everything else must be
green.

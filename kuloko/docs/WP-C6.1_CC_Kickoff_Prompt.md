# WP-C6.1 — Claude Code kickoff prompt

*Copy both files over first — and download them **now**, at the end of the session, so you get the
current versions (see the §12 lesson about download suffixes).*

```
ls -lt /mnt/c/Users/MUB/Downloads/*C6.1* | head -4
cp /mnt/c/Users/MUB/Downloads/WP-C6.1_Remediation_Kickoff.md ~/gbox2/docs/
```

*Then `/clear` and paste everything below the line.*

---

Start WP-C6.1. The brief is `docs/WP-C6.1_Remediation_Kickoff.md`. **Verify you have the right file
before reading it:** it must contain a §3 with decisions α, β, γ, δ and a §6 with 11 acceptance lines.
If it does not, stop and tell me — a stale brief on disk has started two of the last three WPs.

**Session preamble — in order:**

1. Read `CLAUDE.md` and the compose files.
2. Run the baseline health checks. **STOP and report if the baseline is unhealthy.**
3. Confirm branch and HEAD: expect `phase1b-value` at **`67600ff`** (WP-C6). Report what you find.
   **Local commits only — never push.**
4. Read `docs/WP-C6.1_Remediation_Kickoff.md` in full, then `docs/WP-C6_Findings.md` (the analysis these
   fixes come from), and `docs/Kuloko_Project_State_Handoff.md` §8 (data-model gotchas — **including the
   new one about `audit_log` recording actions through the application, not all state changes**) and §10
   (backlog items 9a–9d).

**Then confirm the §8 assumptions before writing code**, and write
`docs/WP-C6.1_Assumptions_Confirmed.md` in the house format.

**Assumption 1 is the one that shapes the build:** does `documents.purge` delete the
`document_compartments` row? α's post-purge coverage source depends on the answer, and either way report
whether an orphaned tag row is possible — `document_compartments.document_name` has no FK, so a purge
that leaves it behind would also affect C6's retire-requires-empty check.

**Assumption 5 is a stop condition:** §3a.2 continuity of possession after purge is a **requirement**.
If coverage gating cannot be added without losing it, **stop and report** — do not trade it away.

**Scope discipline:**

- **α reuses the existing coverage predicate. Do not modify `user_compartment_set` or
  `assignable_compartments`** — grep-prove they are unchanged, as C6 did for α.
- **α keeps `documents.govern`** and adds coverage on top. It narrows the surface; it does not change who
  the endpoint is for.
- **All α refusals are 404**, byte-comparable between "you cannot cover it", "it is above your
  clearance", and "no such document". A distinguishable refusal *is* the oracle.
- **γ has two branches, not three.** Do not add an audit-date-based exclusion for pre-C4 runs — the
  fixture scripts write compartments without auditing, so no audit date can prove a run out of scope.
  The brief records the withdrawn third branch and why; read that before improving on it.
- **δ is documentation only** — edit the C6 brief's §3a.4 and δ sections. No code.
- **Do not include W1 finding 6** (Condition branch edges). Unrelated frontend fix, deliberately out of
  scope.

**Write `docs/checkpoint_wp_c6_1.sh`** covering all 11 acceptance lines, house style (`zz-smoke-c61*`
run-scoped fixtures via `tests/wpc61_setup.py`, EXIT trap purging its own fixtures **including
`ingest_files` accounting rows** — handoff harness finding #13 — with `GATE`/`DB_CONTAINER`/`RID`
overridable). **Lines 1, 2 and 5 are leak-gated: zero tolerance.** Line 3 is the positive control —
without it, lines 1 and 2 could pass vacuously.

**Where C6.1 supersedes C6's checkpoint,** say so explicitly in `checkpoint_wp_c6_1.sh`'s header, naming
the C6 lines and why — the same courtesy C6 extended when it rewrote UX1's line 7. Checkpoints live in
untracked `docs/`, so the header comment is the only record.

**Operational notes:**

- Seed fixtures first; every cold checkpoint failure so far has been an unseeded fixture.
- The acceptance suite's Part 1 teardown sweeps all `zz-smoke-*` accounts — re-seed afterwards.
- Checkpoints run sequentially, never concurrent with the suite.
- `docker.exe stop cp-postgres` before the suite (second Docker engine holds host 5432); restart after.
- `tee` everything into `docs/run-logs/` and **read the log, not the terminal.**
- Smoke password `compartment-smoke-password-55`; `exit: 141` from a `yes |` pipe is SIGPIPE, not a
  failure — the script's own `RESULT` line is authoritative.
- **Watch for vacuous passes** — a 404-based leak check passes trivially if the caller is
  unauthenticated or the fixture is missing. Confirm the positive control first.

**Regression before commit:** `checkpoint_wp_c6.sh` unmodified except where α/β deliberately supersede
it; C0–C5.1 + W1 + UX1 green; `tests/acceptance_phase1.sh` green; retrieval eval `--gate` GREEN with the
C1 leak gate armed; tsc clean; vitest green apart from the known `query-workspace.test.tsx` failure.
`checkpoint_wp_c0.sh` Sections D and E are **stale by design** and expected to fail (run C0 as
`NONADMIN_USER=alba`).

**Then** commit locally with the exact §7 message, report back, and **STOP.** Do not start the W1 hand
check and do not touch Phase D.

# WP-C6.2 — Claude Code kickoff prompt

*Download the brief now (end of session, so it is the current version), then:*

```
ls -lt /mnt/c/Users/MUB/Downloads/*C6.2* | head -4
cp /mnt/c/Users/MUB/Downloads/WP-C6.2_AttestationSurvivesDormancy_Kickoff.md ~/gbox2/docs/
```

*Then `/clear` and paste everything below the line.*

---

Start WP-C6.2. The brief is `docs/WP-C6.2_AttestationSurvivesDormancy_Kickoff.md`. **Sanity-check the
file before reading it:** §3 must have α (ratified), β (marked *verified correct — assert only*) and γ,
and §6 must have 11 acceptance lines. If β is not already marked assert-only, you have a stale copy —
stop and say so.

**Session preamble — in order:**

1. Read `CLAUDE.md` and the compose files.
2. Baseline health checks. **STOP and report if unhealthy.**
3. Confirm branch and HEAD: expect `phase1b-value` at **`053910d`** (WP-C6.1). Report what you find.
   **Local commits only — never push.**
4. Read the C6.2 brief in full — **especially §1's surface-class table, which is the whole point of this
   WP** — then `docs/WP-C6_Findings.md`, and `docs/Kuloko_Project_State_Handoff.md` §8 and §10.

**Then confirm the §8 assumptions** and write `docs/WP-C6.2_Assumptions_Confirmed.md`.

**The one rule this WP exists to establish:**

> **Retrieval and display go dark on a dormant/retired compartment (C3-α — do not touch).
> Attestation and preservation must not.**

C6's brief treated compartment coverage as one predicate to reuse everywhere and did not distinguish
*reading* a document from *attesting it existed* or *preserving it*. That is why C6.1 over-gated
provenance, and it is a brief defect, not a build defect. Keep the two classes distinct throughout.

**Scope:**

- **α is the main change.** Three-branch gate on `/documents/{name}/provenance`: **live** → keep C6.1's
  full coverage + clearance gating, unchanged; **purged** → `documents.govern` alone; **never existed**
  → 404 with a body **byte-identical** to the live refusal. §8.2 matters here: require both an
  `ingest.upload` row and a `document.purge` row to classify something as purged, so a never-existed name
  cannot be mistaken for one.
- **β is assert-only — write no code for it.** Verified 2026-08-04: hold apply/release/status are gated on
  `documents.legalhold` + `_document_exists` only, with no coverage check, which is correct. Add
  acceptance 6 and 7 as regression guards so a future WP cannot quietly attach coverage gating to a
  preservation surface.
- **γ:** retire counts only documents that still exist — **reuse `_document_exists` (or its query) rather
  than writing a second notion of "exists"** — and clears orphaned tag rows as it retires, auditing the
  count. Purge behaviour itself is unchanged.
- **Clean up the live orphan** `Indiana Jones.docx` → `cassie` (purged 2026-08-01, audit `16888`).
  Report it; do not delete it silently.
- **Do not touch the display surfaces.** Acceptance 10 asserts a dormant compartment's document is still
  absent from register, query, citations and chips for everyone, and that `checkpoint_wp_c3.sh` §6 passes
  verbatim. **Attestation opening up must not open retrieval.**
- **Do not include** W1 finding 6 (Condition branch edges).

**§8.5 is a stop condition:** α must not loosen the **live** branch. C6.1's coverage gating on live
documents stays exactly as built. If the state-aware branch cannot be added without weakening it, stop
and report.

**§8.3 is worth real effort:** grep every caller of `user_compartment_set` / `covered` and classify each
as retrieval/display or attestation/preservation. Provenance and legal hold are the two attestation
surfaces *we know of* — report any others, so §1's table is complete rather than merely plausible.

**Write `docs/checkpoint_wp_c6_2.sh`** for all 11 lines, house style (`zz-smoke-c62*` fixtures via
`tests/wpc62_setup.py`, EXIT trap purging its own fixtures **including `ingest_files` accounting rows**,
`GATE`/`DB_CONTAINER`/`RID` overridable). **Lines 1 and 10 are leak-gated: zero tolerance.** Line 2 is
the positive control — without it line 1 can pass vacuously, which is the trap that made C1's VERIFY 2
meaningless earlier in this project.

**Where C6.2 supersedes C6 or C6.1 assertions,** name the lines and the reason in the new checkpoint's
header, and in the superseded script's header. Checkpoints live in untracked `docs/`, so those comments
are the only record — C6.1 set this precedent when it had to fix C6's line 14.

**Operational notes:** seed fixtures first · the suite's Part 1 teardown sweeps all `zz-smoke-*` accounts
· checkpoints sequential, never concurrent with the suite · `docker.exe stop cp-postgres` before the
suite, restart after · `tee` into `docs/run-logs/` and **read the log, not the terminal** · smoke
password `compartment-smoke-password-55` · `exit: 141` from a `yes |` pipe is SIGPIPE, not failure ·
**watch for vacuous passes**, especially on the 404 lines.

**Regression before commit:** `checkpoint_wp_c6.sh` and `checkpoint_wp_c6_1.sh` pass except where α/γ
deliberately supersede them; C0–C5.1 + W1 + UX1 green; `tests/acceptance_phase1.sh` green; retrieval eval
`--gate` GREEN with the C1 leak gate armed; tsc clean; vitest green apart from the known
`query-workspace.test.tsx` failure. `checkpoint_wp_c0.sh` Sections D and E are stale by design and
expected to fail (run C0 as `NONADMIN_USER=alba`).

**Then** commit locally with the exact §7 message, report back, and **STOP.** Do not start the W1 hand
check and do not touch Phase D.

# WP-C6 — Claude Code kickoff prompt

*Copy the updated brief over first, then `/clear` and paste everything below the line.*

```
cp /mnt/c/Users/MUB/Downloads/WP-C6_CompartmentLifecycle_Kickoff.md ~/gbox2/docs/
```

---

Start WP-C6. The brief is `docs/WP-C6_CompartmentLifecycle_Kickoff.md` — **all decisions (α, β, γ, δ,
ε, ζ, η, θ) are LOCKED, and the §3a evidentiary posture is ratified by Mub with Mike. Do not
relitigate any of them.**

**Session preamble — in order:**

1. Read `CLAUDE.md` and the compose files.
2. Run the baseline health checks. **STOP and report if the baseline is unhealthy.**
3. Confirm branch and HEAD: expect `phase1b-value` at **`f373bc5`** (WP-UX1). Report what you find.
   **Local commits only — never push.**
4. Read `docs/WP-C6_CompartmentLifecycle_Kickoff.md` in full — **including §3a, which is the reasoning
   the whole WP rests on.** Then `docs/Kuloko_Project_State_Handoff.md` §6 (security model), §8
   (data-model gotchas) and §10 (findings backlog), and `docs/WP-UX1_Findings.md` (θ's origin).

**Then confirm the §8 assumptions before writing code.** Report all eight and write
`docs/WP-C6_Assumptions_Confirmed.md` in the house format.

**Stop conditions:**

- **§8.1 — do `group_compartments` rows survive deactivation?** β's "reactivation restores the grants
  deactivation never removed" depends on it. If deactivation removes them, **stop and report** — β
  needs redesigning, not patching.
- **§8.6 — ζ is ratified: build no bypass, and do not propose one.** If any part of the work seems to
  need one, that means β, γ or θ has a gap — **stop and report the gap**, which is the thing to fix.
- **§8.8 — the retention rules engine is NOT in this WP.** If the work starts growing rule authoring,
  attachment or scheduling, stop and report.

**Scope discipline:**

- **α is additive on purpose.** Add `retired_at`/`retired_by`; **do not replace or repurpose
  `compartments.active`** — both enforcement predicates (`user_compartment_set`,
  `assignable_compartments`) filter on it, and `checkpoint_wp_c0.sh` §B asserts the column. Prove by
  grep that neither predicate changed.
- **δ holds are ARTIFACT-TYPED** — `(artifact_type, artifact_id)`, append-only, covering `document`
  and `agent_brief` now so Phase D's `report`/`export` need no migration. This is the §3a
  copies-vs-originals point: the derivative works are the ones that exist nowhere else.
- **θ is an enforcement change** — the one in this WP. Hoist carefully, and prove the entitled path is
  unaffected (acceptance 17) as well as the refusal (16).
- **ε must sit in the one place** `documents.purge` resolves its target, so no other route into purge
  bypasses the hold check.
- **γ's real proof:** rewrite `checkpoint_wp_c3.sh`'s raw `kuloko_admin` SQL restore to use the new
  supported path. That backdoor existing is *why* this WP exists; it must be gone at the end, and C3
  must still pass.

**Build, then write `docs/checkpoint_wp_c6.sh`** covering all 20 acceptance lines in §6, house style
(`zz-smoke-c6*` run-scoped fixtures via `tests/wpc6_setup.py`, an EXIT trap that purges its own
fixtures **including `ingest_files` accounting rows** — handoff finding #12 — and
`GATE`/`DB_CONTAINER`/`RID` overridable). **Lines 4, 12 and 16 are leak-gated: zero tolerance.**

Also produce `docs/Kuloko_Emergency_Compartment_Access_Procedure.md` (ζ) — the documented emergency
path that *replaces* break-glass functionality: grant membership via a `compartments.manage` holder,
audited, revoke when the need ends, plus the audit query that evidences the cycle.

**Operational notes (from the 2026-07-31 and 08-01 sweeps):**

- Seed fixtures first; every cold checkpoint failure has been an unseeded fixture.
- The acceptance suite's Part 1 teardown sweeps all `zz-smoke-*` accounts — re-seed after a suite run.
- Checkpoints run sequentially, never concurrent with the suite.
- `docker.exe stop cp-postgres` before the suite (second Docker engine, host 5432); restart after.
- `tee` everything into `docs/run-logs/` and **read the log, not the terminal.**
- Smoke password `compartment-smoke-password-55`; `exit: 141` from a `yes |` pipe is SIGPIPE, not a
  failure — the script's own `RESULT` line is authoritative.
- Watch for **vacuous passes** — confirm the positive control passed before trusting a negative.
- `zz-pixel-check` is a live dormant compartment holding two documents (`C3 Handcheck.pdf`,
  `S-34_E_092.pdf`) — see §8.5; it is the natural migration test case.

**Regression before commit:** C0–C5.1 + W1 + UX1 checkpoints green, `tests/acceptance_phase1.sh` green,
retrieval eval `--gate` GREEN with the C1 leak gate armed, typecheck clean, vitest green apart from the
known `query-workspace.test.tsx` failure. `checkpoint_wp_c0.sh` Sections D and E are **stale by
design** and expected to fail (run C0 as `NONADMIN_USER=alba`).

**Then** commit locally with the exact §7 message, report back, and **STOP.** Do not start the hand
check and do not touch Phase D.

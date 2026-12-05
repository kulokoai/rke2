# WP-UX2.1a-0 — Claude Code kickoff prompt

*Copy the brief across, then `/clear` and paste everything below the line. Start CC without
`--plugin-dir`.*

```
ls -lt /mnt/c/Users/MUB/Downloads/*UX2.1a-0* | head -3
cp /mnt/c/Users/MUB/Downloads/WP-UX2.1a-0_SystemGroupGuard_Kickoff.md ~/kuloko/docs/
```

---

Start WP-UX2.1a-0. The brief is `docs/WP-UX2.1a-0_SystemGroupGuard_Kickoff.md` — **a security fix,
split out of WP-UX2.1a on your own recommendation.** WP-UX2.1a stays paused until this lands.

**Preamble:**

1. Read `CLAUDE.md` — **it is stale (says "Phase 0", branch `phase0-control-plane`). Note it, do not act
   on it**; correcting it is a separate commit.
2. Baseline health checks. **STOP and report if unhealthy.**
3. Confirm branch and HEAD: expect `phase1b-value` at **`ce6fcb5`**, ahead 2 of origin.
   **Local commits only — never push.**
4. Read the brief in full, then your own `docs/WP-UX2.1a_Assumptions_Confirmed.md` §8.1 — **that is the
   evidence base for this WP**, and `docs/WP-UX2.1a_HonestSignals2_Kickoff.md` for what resumes after.

**§8.1 of this brief is the first thing to do, before any code, and it is a stop condition.**

Enumerate **every** route that mutates a group or its relationships — not just the permissions and
ceiling writers you found through the UI. Then test each against **both** system groups.

**Test `PUT /api/compartments/{compartment_id}/groups/{group_id}` against `All Users` first.** If a
compartment can be granted to `All Users`, **every account on the appliance covers that compartment** —
a total bypass of the need-to-know model through a routine, audited grant. That endpoint refuses on a
deactivated compartment (C3, 409), but nothing establishes that it refuses a *system group*.
**If it is unguarded, stop and report immediately.** Mub decides the response before code is written.

Probe safely, as you did in §8.1: capture before-state, restore immediately, disclose any permanent audit
row rather than hiding it.

**Scope discipline:**

- **α — one guard, not two.** The three already-correct cells return 409. Extract the existing check to a
  single helper and apply it to every writer. Do not invent a second refusal shape, status, message, or
  audit action. A fourth writer added next year should inherit it for free.
- **γ — the ceiling writer is guarded BEFORE it is tested.** A real write raises **every account's
  clearance ceiling**. Implement, then assert 409. **Never exercise the unguarded write path against
  `All Users`.**
- **δ — the assertions go in `wp4_rbac.py:214–226`, beside their three siblings. No new checkpoint
  script.** That way they run inside `tests/acceptance_phase1.sh` permanently rather than in a WP-scoped
  file nobody runs again.
- **ε — every audit assertion uses an id watermark (`max(id)` before, `id > watermark` after). Never a
  `ts` window.** `audit_log.ts` is app-stamped and runs ~2h54m behind the DB clock; a `ts`-windowed query
  returns zero rows and "proves" a write was unaudited. Also **grep the existing checkpoints and test
  scripts for `ts >` / `interval` audit windows and report any found** — fixing them is a follow-up, not
  this WP.
- **Do not touch** the UI (that is UX2.1a's client half), the unsaved-work sites, the `kubectl` copy, or
  which slugs are `admin_only`. **Do not delete `audit_log` row 20450** — append-only by design, and it is
  disclosed in the record.

**Line 5 is the positive control — write it first.** A permissions PUT against a **non-system** group must
return 200 and write. Without it, lines 1–4 pass whenever auth or the fixture is broken. This is the trap
that made C1's VERIFY 2 meaningless and the W1 hand check's step 42 prove nothing.

**Operational notes:** seed fixtures first · the suite's Part 1 teardown sweeps all `zz-smoke-*` accounts,
so re-seed afterwards · `docker.exe stop cp-postgres` before the suite if it is running (it was not, this
session) · `tee` into `docs/run-logs/` and **read the log, not the terminal** · smoke password
`compartment-smoke-password-55` · `exit: 141` from a `yes |` pipe is SIGPIPE, not failure.

**Regression before commit:** `tests/acceptance_phase1.sh` green **with the two new assertions in it** ·
C0–C6.2 + W1 + UX1 checkpoints green · retrieval eval `--gate` GREEN with the C1 leak gate armed · tsc
clean · vitest green apart from the known `query-workspace.test.tsx` failure. C0's Sections D and E are
stale by design (run C0 as `NONADMIN_USER=alba`).

**Also verify the invariants directly:** `tests/smoke_phase0.sh:168–171` — `All Users` holds **0** slugs,
`Administrators` holds **29**.

**Then** commit locally with the exact §7 message, report back, and **STOP.** Do not resume WP-UX2.1a, do
not touch Phase D, do not push.

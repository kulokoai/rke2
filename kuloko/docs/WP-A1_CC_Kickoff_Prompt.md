# WP-A1 — Claude Code kickoff prompt

*Copy the brief across, then `/clear` and paste everything below the line. No `--plugin-dir`.*

```
ls -lt /mnt/c/Users/MUB/Downloads/*WP-A1* | head -3
cp /mnt/c/Users/MUB/Downloads/WP-A1_AgentMembership_Kickoff.md ~/kuloko/docs/
```

---

Start WP-A1. The brief is `docs/WP-A1_AgentMembership_Kickoff.md`. It comes directly from your own
`docs/WP-Agent_Coverage_Probe.md` findings 4a and 4b.

**Preamble:**

1. Read `CLAUDE.md` — **you refreshed it at `76c49db`; it should now be accurate.** If anything in it is
   already wrong, say so.
2. Baseline health checks. **STOP and report if unhealthy.**
3. Confirm `phase1b-value` at **`eca7a36`**, level with origin. **Local commits only — never push.**
4. Read the brief in full, then `docs/WP-Agent_Coverage_Probe.md` (your evidence base) and
   `docs/WP-UX2.1a-0_Findings.md`.

**Confirm the §8 assumptions first** and write `docs/WP-A1_Assumptions_Confirmed.md`.

**§8.5 is a stop condition:** if retiring the six residual agents would break `checkpoint_wp_c4.sh`,
**stop and report** — do not edit C4 to accommodate γ. C4 asserts the agent-group-membership coverage
path and is the reason the probe's alarming reading was disproved; it is not to be weakened for a
cleanup.

**Build in this order — it matters:**

**4b first (α + β), because it is the only defect reachable through normal use.** An absent `agent_ids`
means *leave agents alone* — the D8 absent-field idiom, the same distinction
`_resolve_upload_compartment` already draws. `[]` still empties explicitly. **Both halves are required:**
the server-side semantics *and* `GroupsScreen` no longer sending the field unless it is changing agents.
β is separate — the response reported `agent_member_count: 1` while deleting a row, so the count must be
**read back from resulting state**, never computed from the request body.

**Then γ, the cleanup.** Six residual agents disabled and unassigned from all groups; the
`Test Suite Cassie` and `Indiana Jones` workflows retired. **No hard deletes** — `agent_runs` and
`agent_run_briefs` are derivative works that exist only here (C6 §3a). If no agent-retirement mechanism
exists beyond the `enabled` flag, **use what exists and say so**; inventing one is scope creep.

**Then δ, the guard.** `reject_system_group` from `backend/kuloko_api/group_guards.py` on the
**`agent_ids` branch only** — `user_ids` semantics stay exactly as they are, including the three
pre-existing 409s. One assertion beside `wp4_rbac.py:221-226`. This strands nothing, because γ has
already removed `checkpoint-desk` from `Administrators`.

**Do not mistake δ for a change to the coverage model.** Group membership remains the **only** route to
agent compartment coverage — `agent_compartment_set` resolves solely via
`agent_group_members → group_compartments`, there is no agent-grant table, and
`checkpoint_wp_c4.sh` asserts this as correct. δ narrows *which groups* qualify, not the mechanism.

**Acceptance line 7 is the positive control — write it first.** `agent_ids` against a **non-system** group
must return 200 and write. Without it, line 6 passes whenever auth or the fixture is broken. Your own
Probe B was fully vacuous on first attempt for exactly this reason, and only the positive control in the
same output caught it.

**Assertions go in `wp4_rbac.py`**, beside their siblings — it runs via `smoke_phase0.sh:230` inside
`acceptance_phase1.sh` Part 1, so coverage is permanent. **No new checkpoint script.**

**Standing disciplines:** audit assertions use **id watermarks**, never `ts` windows (`audit_log.ts` is
app-stamped, ~2h54m behind the DB clock) · refusals write **no** audit row, matching every existing 409 ·
seed fixtures first · the suite's Part 1 teardown sweeps all `zz-smoke-*`, re-seed after · `tee` into
`docs/run-logs/` and **read the log, not the terminal** · smoke password
`compartment-smoke-password-55` · `exit: 141` from `yes |` is SIGPIPE, not failure.

**Regression before commit:** `tests/acceptance_phase1.sh` green with the new assertions · C0–C6.2 + W1 +
UX1 checkpoints green, with **`checkpoint_wp_c4.sh` and `checkpoint_wp_c5_1.sh` passing unmodified** ·
retrieval eval `--gate` GREEN with the C1 leak gate armed · tsc clean · vitest green apart from the known
`query-workspace.test.tsx` failure. C0's Sections D and E are stale by design (run as
`NONADMIN_USER=alba`).

**Also report §8.6:** any other writer with whole-set semantics on a sub-collection — group permissions,
compartment grants, workflow nodes. The `agent_ids` shape may not be unique. **Report only; fixing them is
a follow-up.**

**Then** commit locally with the exact §7 message, report back, and **STOP.** Do not resume WP-UX2.1a, do
not touch Phase D, do not push.

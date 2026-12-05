# WP-UX5 — Claude Code kickoff prompt

*Copy the brief across, then `/clear` and paste below the rule. No `--plugin-dir`.*

```
ls -lt /mnt/c/Users/MUB/Downloads/*UX5* | head -3
cp /mnt/c/Users/MUB/Downloads/WP-UX5_AdminFloor_Kickoff.md ~/kuloko/docs/
```

---

Start WP-UX5. The brief is `docs/WP-UX5_AdminFloor_Kickoff.md`. **This one comes from a real incident, not
a review finding** — read `docs/F8_AdminLockout_Incident.md` and
`docs/Kuloko_Emergency_Admin_Access_Procedure.md` before the brief.

**Preamble:** read `CLAUDE.md` · baseline health, **STOP if unhealthy** · confirm `phase1b-value` at
**`5d38c15`**, level with origin · **local commits only, never push.**

**Confirm the §8 assumptions first** and write `docs/WP-UX5_Assumptions_Confirmed.md`.

## The one thing that could sink this WP

**The appliance currently has ONE administrator.** A naive floor guard — "refuse if fewer than two" —
would refuse *every* change to `Administrators`, including the ones needed to reach two. It would brick
the install it is meant to protect.

Hence α's phrasing: **fewer than two AND fewer than there are now.** At one, you can only add. Get this
wrong and nothing else in the WP matters.

**§8.6 is the acceptance test for your own work:** reconstruct the 2026-08-22 incident on fixtures and
show that α refuses it *exactly as it occurred* — two members, save with the wrong one checked. **If α
would not have prevented it, α is wrong. Say so and stop** rather than shipping a guard that fits the
description but not the event.

## §8.1 before anything else

**Enumerate every route to the floor**, not just the membership PUT the incident used. Candidates:
deactivating the last administrator via `users.manage`; deleting or modifying the granting group; removing
`groups.manage` from it; anything else you find. **Test each against the current single-administrator
state and report before building.**

WP-A1's §8.1 found group writers that probing the UI alone had missed, and WP-UX2.1a-0's found an
unguarded cell in the same shape. **Assume this is the same and go looking.**

## Scope

- **α counts capability, not group name.** How many **active human principals** would still hold
  `groups.manage` after the change? A customer group holding the slug counts. A user granted it twice does
  not lose it by leaving one group. **Agents never count — an agent cannot recover a lockout.**
  Refusal is the existing **409** shape, **no audit row** (ruling 2, `a7f79df`).
- **β is one code path with two thresholds**, not two dialogs. The count **diffs the loaded baseline** —
  `GroupsScreen` already holds one for `agent_ids` (`3f175eb`). A count from the payload cannot know what
  was there before.
- **γ's banner is NOT dismissible.** δ is held, so it will be permanently visible for now — that is
  correct, it *is* an at-risk state. It must read as **"add a second administrator"**, actionable, not an
  error. A dismissible warning becomes wallpaper.
- **ε** — two strings in `queryStreamClient.ts`. The replacement must not name `docker compose` either.
- **δ is HELD.** Do not build it, do not design around a guessed answer. It depends on whether the
  bootstrap offers two administrators, which is with Mike.
- **No change to `group_guards.py`'s existing predicates** — `a7f79df` and `141b895` are correct.

## Acceptance

§6's eleven lines. **Line 6 is the positive control — write it first**: an ordinary member save on an
ordinary group still succeeds and writes. Without it, every refusal line passes whenever auth or a fixture
is broken.

Lines 2, 3 and 4 are the ones that stop α being crude: the anti-brick case, capability-not-group, and
agents excluded.

## Standing disciplines

Audit assertions use **id watermarks**, never `ts` windows · seed fixtures first · the suite's Part 1
teardown sweeps `zz-smoke-*`, re-seed after · **the 10-minute tool cap has killed three suite runs
mid-Part-14 — run it in the background and monitor the log** · `tee` into `docs/run-logs/` and **read the
log, not the terminal** · smoke password `compartment-smoke-password-55` · `exit: 141` from `yes |` is
SIGPIPE · watch for vacuous passes.

**A checkpoint asserts a property of the CHANGE, never of the tree it runs in.** `checkpoint_wp_ux3.sh`
used `git diff --quiet HEAD -- ui/` and went permanently red the moment a later WP touched `ui/`. Do not
repeat it.

**Regression:** the full sweep per `CLAUDE.md` §4 against the handoff §9a, with
`checkpoint_wp_ux2_1a.sh`, its successor and `checkpoint_wp_ux4.sh` passing **unmodified**. **Append your
record to §9a.**

**Then** commit with the brief's §7 message, report back, and **STOP.** Do not push.

---

**Handle the live state carefully.** `Administrators` currently holds one member, `admin`, and that
account's recorded password in `compose/.env` returns 401. **Do all α testing on run-scoped fixture
groups and users — never on `Administrators` itself.** If you find yourself needing to modify the real
group to test the guard, stop and say so.

# WP-UX4 — Claude Code kickoff prompt

*Copy the brief across, then `/clear` and paste below the rule. No `--plugin-dir`.*

```
ls -lt /mnt/c/Users/MUB/Downloads/*UX4* | head -3
cp /mnt/c/Users/MUB/Downloads/WP-UX4_GroupsPermissions_Kickoff.md ~/kuloko/docs/
```

---

Start WP-UX4. The brief is `docs/WP-UX4_GroupsPermissions_Kickoff.md`.

**Preamble:** read `CLAUDE.md` · baseline health, **STOP if unhealthy** · confirm `phase1b-value` at
**`d618cba`**, level with origin · **local commits only, never push** · read the brief in full, then
`docs/WP-UX2.1a_HandCheck_Findings.md` (F5, F6, F7 — the source) and
`docs/WP-A1_AgentMembership_Kickoff.md` (δ's trap depends on its semantics).

**Confirm the §8 assumptions first** and write `docs/WP-UX4_Assumptions_Confirmed.md`.

**§8.1 shapes the whole WP — report it before building.** The screen shows *"22 granted"* against 29
seeded slugs. The likely cause is a **hardcoded category map** that silently drops anything it doesn't
know. Establish whether that is what happens, because it decides whether α is a one-line fallback or a
rewrite. **Measure it; do not infer it from reading** — that instruction is in this brief because the last
two WPs both had a premise of mine disproved by measurement.

**§8.3 is the safety-critical one.** Confirm what the member save sends for `agent_ids` after WP-A1. If it
sends a **whole set** whenever agents changed, then δ's never-hide rule is **load-bearing**, not a nicety:
hiding a disabled agent that is already a member means the next save evicts it, reintroducing the exact
defect `141b895` fixed, through the UI instead of the API.

## Scope

- **α is the root fix, and its point is the failure mode.** Do not merely add seven entries to a map —
  that leaves the next slug to vanish the same way. **A slug present in the API but absent from the
  category map must render under "Other".** Descriptions come from the `permissions` table (`slug`,
  `description`, `admin_only`), not from strings restated in the component.
- **β:** a `DOCUMENTS & RECORDS` category. The five delegable slugs — `documents.compartment`,
  `documents.govern`, `documents.purge`, `documents.legalhold`, `compartments.manage` — are a coherent
  records-stewardship bundle and should read as one.
- **γ:** `checkbox · slug · description` on one line, left-aligned, description flexible; the `admin only`
  badge inline at the end of the row, not mid-sentence. The description column is currently ~10 characters
  wide, which is why a short sentence becomes a five-line stack.
- **δ:** hide disabled agents **unless they are already members**, in which case render them checked and
  marked. See §8.3.
- **ε:** the group's compartment grants, **read-only**, with a link to the Compartments screen. **No write
  path from here** — one write path, and it lives in the C2 editor.
- **No enforcement change.** `group_guards.py` and every server-side refusal stay as they are.

## Acceptance

§6's nine lines. Three deserve naming:

**Line 4 is the positive control — write it first.** An already-visible slug still grants and revokes as
today. Without it, everything after passes whenever auth or the fixture is broken.

**Line 2 is the line that stops the bug recurring.** Inject a slug that the category map does not know and
assert it renders under "Other". Prove it by injection, not inspection.

**Line 5 is δ's trap as a test.** A disabled agent that **is** a member survives a save that doesn't touch
it. Assert the `agent_group_members` row is still there afterwards.

## Standing disciplines

Audit assertions use **id watermarks**, never `ts` windows · seed fixtures first · the suite's Part 1
teardown sweeps `zz-smoke-*`, re-seed after · **the 10-minute tool cap has killed two suite runs mid-Part-14
— run it in the background and monitor the log** · `tee` into `docs/run-logs/` and **read the log, not the
terminal** · smoke password `compartment-smoke-password-55` · `exit: 141` from `yes |` is SIGPIPE · watch
for vacuous passes.

**Regression:** the full sweep per `CLAUDE.md` §4 against the handoff §9a, with
`checkpoint_wp_ux2_1a.sh` and its successor passing **unmodified** — system-group disabled state,
per-writer Save reporting, and the route-change guard must all survive. **Append your record to §9a.**

**Then** commit with the brief's §7 message, report back, and **STOP.** Do not push.

---

**The hand check afterwards is Mub's, and it has a specific end point:** give Alba
`documents.compartment` **through the UI** — the grant that needed a script (`c2781f1`) last week. If that
works, the WP has done its job.

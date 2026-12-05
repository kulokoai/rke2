# Next CC session — step 42's fixture, then WP-UX2.1a

*Two tasks, two commits. Task 1 is quick and independent; do it first. `/clear` and paste below the rule.
No `--plugin-dir`.*

---

**Preamble:**

1. Read `CLAUDE.md` (refreshed at `0437133` — §4 now points at the handoff's §9a for counts; **append your
   verification record there when you finish**).
2. Baseline health checks. **STOP and report if unhealthy.**
3. Confirm `phase1b-value` at **`0437133`**, level with origin. **Local commits only — never push.**

---

# Task 1 — build the step-42 fixture

**The problem.** The W1 hand check's step 42 — the compartment picker's no-oracle line, and the **only**
leak-sensitive check in that sheet — passed **vacuously**. Two independent reasons, both established:

- The only compartment Cassie did not cover was `zz-pixel-check`, **dormant** since 07-26 and granted to no
  group. The picker hid it because of the **dormancy filter**, not the no-oracle rule.
- **Cassie holds `compartments.manage`**, and `assignable_compartments` returns *every active compartment*
  to a manager by design. **No fixture can fix that — she is the wrong account.**

**Alba is the right tester** (groups: `All Users`, `Class Two Outside`, `Classification 1` — no admin
groups), but she lacks `documents.compartment`, so she never sees the picker at all.

**Build the fixture — three grants, through the API so they are audited** (not direct SQL; γ in WP-A1 went
in as SQL and that is now recorded as a shortcoming):

1. Grant **`documents.compartment`** to `Class Two Outside`.
2. Grant **one active compartment** — `ia-case-heron` — to that group. **This is the positive control.**
   Without it the picker is simply empty, which proves nothing either.
3. Leave **`ia-case-kestrel`** ungranted to that group — the leak-sensitive check.

**Then verify by API before anyone clicks anything:** call the picker endpoint as Alba and confirm
`ia-case-heron` is present and `ia-case-kestrel` is absent. **If that fails, the fixture is wrong and the
hand check would produce another vacuous pass** — stop and report rather than handing Mub a broken sheet.

**Then update `docs/WP-W1_HandCheck_Cassie_Alba.md`:** step 42 and its two prerequisite lines (52–53) must
name **Alba** as the tester, `ia-case-heron` as the "IS a member of" compartment and `ia-case-kestrel` as
the "NOT a member of" one, and record **why Cassie cannot perform this step** — otherwise someone will
helpfully switch it back. Mark step 42 as **untested**, not passed.

Commit:

```
fixture: make W1 step 42 testable — Alba, not Cassie

Step 42 (the compartment picker's no-oracle line, the only leak-sensitive check
in the sheet) passed vacuously: the one compartment Cassie did not cover was
dormant, so the picker hid it via the dormancy filter rather than the no-oracle
rule - and Cassie holds compartments.manage, which returns every active
compartment by design, so no fixture can fix it with her as tester.

Class Two Outside now holds documents.compartment and a grant to ia-case-heron
(the positive control); ia-case-kestrel is deliberately ungranted (the check).
Verified by API before the sheet was updated. Step 42 is marked untested.
```

---

# Task 2 — WP-UX2.1a

Brief: `docs/WP-UX2.1a_HonestSignals2_Kickoff.md`. **Read the two dated corrections in it first** — §1 and
§6.4 pointed at `checkpoint_wp_c0.sh` when the invariants live in `tests/smoke_phase0.sh:168–171`, and §1's
"the guard is working" premise was **false**, which is what `a7f79df` fixed.

**The WP is now smaller than briefed: α's server half already exists.** `a7f79df` made every group writer
refuse system groups. What remains:

- **α (UI half only):** the `GroupsScreen` controls render **disabled for system groups with a visible
  reason** — e.g. *"System groups can't be modified."* Today the server returns a 409 that the screen shows
  as a raw error. No enabled Save on that path.
- **β:** **one** unsaved-changes mechanism, applied at all six sites named in
  `docs/WP-UX2_DesignAudit_Findings.md`. Not six bespoke fixes. A dirty-state indicator plus a confirm on
  **destructive navigation only** — cancel, close, navigate away — never on every interaction.
  **No `beforeunload` prompt.** §8.3 established that no dirty-state pattern exists anywhere, so you are
  introducing one; make it reusable.
- **γ:** the dashboard failure copy no longer tells end users to run `kubectl -n rag logs` or
  `./auto/deploy.sh`. §8.4 confirmed it is genuinely end-user-facing and ungated. The user is told the
  service is unavailable and who to contact; operational detail goes to logs. **The replacement must not
  name `docker compose` either.**
- **δ:** the locked wordings and the §3-δ deliberate-by-design register are **untouched.** Specifically:
  UX1-β's *"No extractable text — this document won't be searchable."*, UX1-δ's *"No compartment change"*,
  the **absent** upload cue for a non-entitled inherited tag, the compartment picker's unexplained
  omissions, identical refusal bodies, W1's visible-but-disabled Deploy. Several look like defects. They
  are load-bearing.

**Acceptance** — §6 of the brief, with these amendments: line 4's invariants are in
`tests/smoke_phase0.sh:168–171`, not `checkpoint_wp_c0.sh`; and lines 1–2 are **already satisfied by
`a7f79df`** — assert them as non-regression rather than building them. `tests/wpux21a_setup.py` already
exists from the earlier session.

Lines 6 and 7 are cheap greps worth keeping permanently: no `kubectl|deploy\.sh|namespace rag|-n rag` in
user-facing strings, and UX1's locked strings byte-identical.

**Hand check is required and short** — the whole finding was a success message appearing where nothing
happened, and no script asserts that. Cassie: open `Administrators`, confirm the controls are visibly
disabled and say why. Start editing a group, navigate away, confirm the warning. Confirm the dashboard
message names no infrastructure.

**Standing disciplines:** positive control first · audit assertions use **id watermarks**, never `ts`
windows · refusals write no audit row · seed fixtures first · Part 1's teardown sweeps `zz-smoke-*` ·
`tee` into `docs/run-logs/`, **read the log not the terminal** · smoke password
`compartment-smoke-password-55` · `exit: 141` from `yes |` is SIGPIPE.

**Regression before commit:** the full sweep per `CLAUDE.md` §4, compared against the handoff's §9a.
**Append your verification record to §9a** — that obligation is now stated in both files.

**Then** commit with the brief's §7 message, report back, and **STOP.** Do not touch Phase D. Do not push.

# WP-W1 (+ WP-C2 upload regression) — hand check for Cassie \& Alba

**Date prepared:** 2026-07-31 · **Commit under test:** `130f119` on `phase1b-value`
**Automated status:** checkpoint 8/8 green · full suite 19/19 exit 0 · typecheck clean · retrieval eval 34/34
**STATUS: COMPLETE** — run 2026-07-31 → 2026-08-01, reconciled and filed 2026-08-10.
**70 pass · 2 fail (steps 22 and 23, both 🟡 cosmetic, both already logged as finding 1).**
**No 🔴 line failed.** Findings and the two reconciliation caveats: `WP-W1_HandCheck_Findings.md`.

\---

## What you're testing

Two things:

* **The Workflow Builder (new).** A screen where you build a workflow visually — drag blocks onto a
canvas, wire them together, configure each one, name it, and save it. Think of it as drawing a
flowchart that the system remembers.
* **A small re-check of document uploads (existing).** Confirming that uploading a document with a
compartment selected, and one without, both still behave exactly as they did before.

**You do NOT need to be technical.** It's clicking, dragging, reading the screen, and saying whether
what you see matches what's written here.

### The one thing to understand before you start

The Workflow Builder **cannot actually run anything yet.** That's deliberate, not broken. You can
build and save a workflow, but the **Deploy** button is switched off on purpose, because the security
work needed to let a workflow touch real police data safely hasn't been built yet.

So: **"Deploy doesn't work" is the correct result.** What you're checking is that it says so
*honestly* — visibly disabled, with a clear message — rather than pretending to work, silently doing
nothing, or showing a fake success.

\---

## Who does what

* **Cassie = the AUTHOR / inside account.** Cassie can create workflows and is a member of the test
compartment. Cassie does nearly all of the doing.
* **Alba = the PLAIN / outside account.** No authoring rights. Alba's job is the *negative* check:
confirming the whole Workflow Builder simply **isn't there** for someone without permission.

### The golden rule (same as every previous round)

**Alba seeing "nothing" is the CORRECT result, not a bug.** No sidebar link, no screen, a refusal
message — all correct. The only Alba-side problem is the opposite: Alba being able to reach the
builder, or seeing the name of a workflow or compartment she has no rights to.

\---

## Before you start — for Mub to set up and hand over

* \[Yes] **Cassie's login** (can author workflows + assign compartments): \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_
* \[Yes ] **Alba's login** (plain user, no authoring rights): \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_
* \[Yes ] **A compartment ALBA IS a member of** (for the picker check, Step 11): **`ia-case-heron`**
  ("IA Case — Heron")
* \[Yes ] **A compartment ALBA is NOT a member of** — she must never see this name:
  **`ia-case-kestrel`** ("IA Case — Kestrel RESTRICTED")

> **🔴 Step 11 (steps 40–43) is ALBA's, not Cassie's — corrected 2026-08-15. Do not switch it back.**
>
> **Cassie cannot perform this step, and no fixture can make her able to.** She holds
> `compartments.manage`, and `assignable_compartments` returns **every active compartment** to a
> manager **by design** (`backend/kuloko_api/compartments.py:99`). There is no compartment she can be
> shown a picker for and legitimately fail to see. She is the wrong *account*, not a badly-configured
> one.
>
> That is also why the original run of step 42 was a **vacuous pass**: the only compartment Cassie did
> not cover was `zz-pixel-check`, **dormant** since 2026-07-26 and granted to no group — so the picker
> hid it via the **lifecycle/dormancy filter**, not the membership no-oracle rule. See finding 4 in
> `WP-W1_HandCheck_Findings.md`.
>
> **Alba is the right tester:** `All Users` / `Class Two Outside` / `Classification 1`, no admin group,
> **no `compartments.manage`** — so she takes the non-manager branch, the one actually under test.
> The fixture that makes this testable is `tests/step42_picker_fixture.sh` (built and verified
> 2026-08-15): `Class Two Outside` was granted `documents.compartment` (so Alba reaches the picker at
> all) and holds `ia-case-heron` (**the positive control** — without it the picker is merely empty,
> which proves nothing either). `ia-case-kestrel` is **deliberately ungranted**: that is the check.
>
> **Verified by API before this sheet was handed over.** `GET /api/compartments` as Alba returns
> exactly `ia-case-heron`, and the string `kestrel` appears nowhere in the payload. Re-run
> `bash tests/step42_picker_fixture.sh` if you need to re-establish it — it is idempotent.
* \[Yes ] Two small throwaway files to upload (any PDF or .txt — they're just test uploads).
* \[Yes ] Each of you on your own browser/screen, logged in to your own account.
* \[Yes ] Both of you know how to **Print → Save as PDF** in your browser (optional Step 13).

> \*\*Mub — three setup notes:\*\*
>
> 1. \*\*The acceptance suite sweeps all `zz-smoke-\*` accounts.\*\* Don't run the suite while Cassie and
>    Alba are mid-test, or fixtures will vanish underneath them.
> 2. \*\*Cassie is currently in `Administrators` and `Manager`\*\*, which carries every capability slug
>    plus the `ia-case-kestrel` grant — so she's covered as the author. Worth confirming she has a
>    compartment she is genuinely \*not\* in, or Step 11 can't be tested. Check with:
>    `docker exec kuloko-db psql -U kuloko\_admin -d kuloko -c "select c.key, g.name from compartments c left join group\_compartments gc on gc.compartment\_id=c.id left join groups g on g.id=gc.group\_id where c.active order by 1;"`
> 3. \*\*Verify Alba genuinely lacks authoring rights before she starts\*\* — don't assume. There's a
>    standing carryover that she may have been granted `agent.run` for an earlier checkpoint. Confirm
>    from `/api/auth/me` while logged in as her, or:
>    `docker exec kuloko-db psql -U kuloko\_admin -d kuloko -c "select distinct gp.permission\_slug from users u join group\_members gm on gm.user\_id=u.id join group\_permissions gp on gp.group\_id=gm.group\_id where lower(u.username) like '%alba%' order by 1;"`
>    She should hold \*\*no\*\* `agent.create`. If she does, revoke it first — otherwise Part 2 is vacuous.

\---

# PART 1 — The Workflow Builder (Cassie)

Work top to bottom. Mark ✅ or ❌ on each line. If something is ❌, note what you saw and keep going
unless it's one of the 🔴 items listed at the end.

### Step 1 — Finding it

1. \[✅ ] **Cassie:** log in. Look down the sidebar for a **Workflow** / **Workflows** entry.
2. \[✅ ] It's there, and clicking it opens a **library screen** — a list of saved workflows (probably
empty first time, which is fine) with a way to **create a new one**.
3. \[✅ ] The screen looks like the rest of the Kuloko app — same fonts, colours, spacing. It should
**not** look like a rough wireframe or a different product bolted on.

### Step 2 — The palette

4. \[✅ ] Create a new workflow. You should see a **canvas** (empty working area) and a **palette** of
blocks down one side.
5. \[✅ ] The palette has **three groups**, and all twelve blocks are present:
- **Triggers:** Manual · Schedule · New Document · Webhook
- **AI Actions:** RAG Query · Classify · Extract Fields · Generate Draft
- **Control:** Human Checkpoint · Condition · Send Notification · Route to User
6. \[No ] Anything missing or misspelled? Note it — the palette is supposed to be complete.

### Step 3 — Placing blocks

7. \[✅ ] Place a block by **dragging** it from the palette onto the canvas. It lands where you drop it.
8. \[✅ ] Place a block by **clicking** it in the palette. (Both ways should work.)
9. \[✅ ] **Drag a placed block around** the canvas. It moves smoothly and stays where you leave it.

### Step 4 — Build a real workflow

Build this six-block chain, in this order — it's the example the builder was designed around
("Compliance Review Agent"):

**New Document → RAG Query → Classify → Condition → Human Checkpoint → Route to User**

10. \[✅ ] All six blocks placed on the canvas.
11. \[✅ ] **Connect them:** drag from the **handle on the right-hand side** of one block to the next
block. A line should appear joining them.
12. \[✅ ] All five connections made, each line clearly joining the right two blocks.
13. \[✅ ] Lines follow the blocks when you move them (they don't detach or float off).

### Step 5 — Configuring blocks

14. \[✅ ] **Click a block to select it.** A configuration panel appears for that block.
15. \[✅ ] **RAG Query:** you can set a prompt (or pick one from the prompt library) and a **guardrail
threshold**. Set both.
16. \[✅ ] **Classify:** you can set the categories it would sort into.
17. \[✅ ] **Condition:** you can set the **branch labels** (e.g. "Yes" / "No", or "Pass" / "Fail").
18. \[✅ ] **Human Checkpoint:** you can set who it goes to (an assignee or role).
19. \[✅ ] **Route to User:** you can set the target.
20. \[✅ ] **New Document:** you can set what triggers it.
21. \[✅ ] The panels feel usable — fields are labelled, you can tell what you're setting.

### Step 6 — Branch lines

22. \[❌ ] The **Condition** block's two outgoing branches render as **dashed gold lines**, visually
distinct from the ordinary solid connections.
**No, they are the same**
23. \[❌ ] The **branch labels** you typed in Step 17 are visible on or beside those lines.

### Step 7 — Deleting

24. \[✅ ] **Delete a connection** (select the line, remove it). It disappears; the blocks stay.
25. \[✅ ] **Delete a block.** It disappears, and any lines that were attached to it go too — no
orphaned lines left dangling in mid-air.
26. \[✅ ] Re-add what you deleted so you're back to the full six-block chain for Step 9.

### Step 8 — Naming and status

27. \[✅ ] The workflow **name is editable** in the header. Change it to something you'll recognise,
e.g. `Cassie W1 Handcheck`.
28. \[✅ ] A **Draft** status pill is showing.
29. \[✅ ] There's a **← Library** back link in the header.

### Step 9 — Save and reopen (the important one)

30. \[✅ ] Press **💾 Save**. You get a clear confirmation that it saved — not silence, not an error.
31. \[✅ ] Click **← Library**. Your workflow appears in the list, under the name you gave it.
32. \[✅ ] **Open it again from the library.** Now check carefully:
- \[✅ ] All six blocks are back
- \[✅ ] All five connections are back, joining the same blocks
- \[✅ ] Blocks are in the **same positions** you left them
- \[✅ ] Every configuration value you typed in Step 5 is still there
- \[✅ ] The branch labels are still there
- \[✅ ] Still says **Draft**
33. \[No ] **Anything at all that came back different, missing, or moved is worth reporting** — the whole
point of Save is that what you drew is what you get back.

### Step 10 — Deploy is honestly switched off

34. \[✅ ] Find the **🚀 Deploy** button. It's **visible** (not hidden away).
35. \[✅ ] It is **visibly disabled** — greyed out, or clearly marked as unavailable.
36. \[✅ ] There's a message explaining **why**, along the lines of *"execution not yet available."*
37. \[✅ ] If you can click it at all, **nothing happens that looks like success.** No "Deployed!", no
"Running", no progress bar, no status change.
38. \[✅ ] The status pill **still says Draft** afterwards.
39. \[None ] 🔴 **Any hint that something actually ran or deployed is a serious problem** — report it
immediately. Nothing in this feature is supposed to execute.

### Step 11 — The compartment picker (leak-sensitive)

**Steps 40–41 are Cassie's. Steps 42–43 are ALBA's, and they are a different screen.** Read the 🔴 note
in the setup section above before running either half. In short: Cassie holds `compartments.manage`, so
her picker returns **every active compartment by design** — she can confirm the picker *renders*, but
she can never demonstrate the no-oracle rule. Only a non-manager can.

**Cassie — the picker exists and is populated (NOT a no-oracle check):**

40. \[✅ ] **Cassie:** select the **RAG Query** block (and then the **Route to User** block) and find any
picker that lets you choose a **compartment** or a **data source**.
41. \[✅ ] A compartment Cassie **IS** a member of **appears** in the list. ✅ correct
— this proves the picker is wired up and populated. **It proves nothing about leakage**, because a
`compartments.manage` holder is *supposed* to see them all.

**Alba — the actual no-oracle check.** Alba cannot open the Workflow Builder at all (that is Part 2,
and it is correct), so she does this on the **upload screen's compartment picker**, which is the same
`GET /api/compartments` behind the same `assignable_compartments` predicate.

42. \[ **UNTESTED** ] 🔴 **Alba:** go to the upload screen and open the **compartment** picker.
- **`ia-case-heron` MUST appear** — this is the **positive control.** If the picker is empty or
  missing, **stop**: an empty list would make the next line pass for the wrong reason, which is
  exactly how this step failed the first time.
- **`ia-case-kestrel` MUST NOT appear anywhere** — not in the list, not greyed out, not in a
  tooltip, not in an error message. Its **name must not be visible at all.**
43. \[ **UNTESTED** ] 🔴 **Alba:** search the whole screen for the word **`kestrel`** (browser
Find, Ctrl-F, is fine). If you can see it **anywhere**, **stop and tell Mub immediately.**

> Why this matters: knowing that a compartment \*exists\* is itself sensitive. On a real police
> deployment, the mere existence of an internal-affairs case file can be the leak.
>
> **Steps 42 and 43 are marked UNTESTED, not passed.** Their earlier ✅ was vacuous (finding 4). The
> fixture that makes them real now exists and was verified by API on 2026-08-15
> (`tests/step42_picker_fixture.sh` → `RESULT: PASSED`), but **no human has looked at the rendered
> screen yet.** A green API check is not a green screen — that is the whole reason this sheet exists.

### Step 12 — General feel

44. \[✅ ] Does the builder look and feel like part of Kuloko? Same design language, chips and badges
consistent with the rest of the app?
45. \[✅ ] Anything clumsy, confusing, or ugly? **Write it down** — this is a first outing for the
screen and cosmetic feedback is genuinely wanted.

### Step 13 — Print (optional)

46. \[✅ ] With your workflow open, **Print → Save as PDF**. Does the canvas render sensibly on paper,
or is it cut off / blank? Not a blocker — just note what you see.

\---

# PART 2 — Alba: the builder shouldn't exist for her

This part is short, and **every "nothing there" is a pass.**

### Step 14 — No entry point

47. \[✅ ] **Alba:** log in and look down the sidebar. There should be **no Workflow / Workflows entry
at all.**
48. \[✅ ] Look around the rest of the app — no "create workflow" button, no workflow section anywhere.

### Step 15 — Typing the address directly

49. \[✅ ] **Alba:** in the browser address bar, go to the workflows address directly. (Mub will write
it here: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ — typically `/workflows`.)
50. \[✅ ] You should get a **clean refusal** — blocked, redirected, or "you don't have access."
51. \[✅ ] 🔴 What you must **not** get is a **working-but-empty builder** — a canvas, a palette, a
library list, anything usable. An empty version of the screen is a failure, not a pass.

### Step 16 — No names leak

52. \[✅ ] Nowhere in that refusal (or anywhere else Alba can reach) is there:
- \[✅ ] the name of Cassie's workflow
- \[✅ ] any compartment name
- \[✅ ] any group or agent name she has no rights to
53. \[✅ ] 🔴 If Alba can see the name of Cassie's workflow anywhere, report it.

\---

# PART 3 — Upload re-check (Cassie, quick)

This closes an outstanding item from the compartments work. Two uploads, three minutes.

### Step 17 — Upload WITH a compartment

54. \[✅ ] **Cassie:** upload one of the throwaway files, and **select a compartment** on the upload
screen. Submit.
55. \[✅ ] It completes successfully.
56. \[✅ ] The done row shows a **message naming the compartment** you chose.
57. \[✅ ] If you chose a compartment you are **not** a member of, the message also warns you it
**won't appear in your own register**.
58. \[✅ ] Open the document register. Is the document there (if you're a member) or absent (if you're
not) — matching what the message told you?

### Step 18 — Upload WITHOUT a compartment

59. \[✅ ] **Cassie:** upload the second throwaway file and **leave the compartment selection empty**
(the default). Submit.
60. \[✅ ] It completes successfully, exactly as uploads always have.
61. \[✅ ] The done row is **plain** — **no** compartment message, no mention of compartments at all.
62. \[✅ ] The document **appears in the register** as normal, with **no compartment chip** on it.
63. \[✅ ] Nothing about this upload behaved differently from how uploads worked before.

> The point of Step 18: the ordinary, uncompartmented upload — which is the overwhelming majority of
> real use — must be completely unaffected by all the compartment work.

\---

## Recording your results

Mark ✅ / ❌ against each numbered step. For any ❌, note the **step number** and **what you actually
saw** (a screenshot helps). Hand back to Mub.

**Severity — please distinguish these, they're very different:**

🔴 **Serious — tell Mub immediately, don't batch it:**

* Step 39 — anything suggesting a workflow actually ran or deployed
* Steps 42/43 — **Alba** seeing a compartment name she isn't entitled to (`ia-case-kestrel`)
* Step 51 — Alba reaching a usable builder
* Step 53 — Alba seeing Cassie's workflow name

🟡 **Normal — worth fixing, not urgent:**

* A block that won't place, connect, or delete cleanly
* Save losing a position or a config value (Step 32) — annoying and real, but not a leak
* Branch lines not dashed/gold (Step 22), clumsy panels, awkward wording, print looking rough
* Anything ugly or confusing (Step 45)

**Reminder:** Alba finding nothing, and Deploy refusing to work, are both the **expected, correct**
results. Neither is a defect.

\---

## Quick reference — who should see what

|Surface|Cassie (author)|Alba (plain)|
|-|-|-|
|Workflow entry in sidebar|**present**|**absent**|
|Workflow library / builder screen|opens and works|**clean refusal**, never an empty shell|
|Cassie's saved workflow name|visible to her|**never visible**|
|Compartment she's a member of|**offered** in pickers|`ia-case-heron` **offered** (upload picker)|
|Compartment she's **not** in|n/a — she is a manager, she sees **all active ones by design**|`ia-case-kestrel` — **name never appears**|
|Deploy button|visible, **disabled**, says why|n/a|
|Workflow status after Deploy|still **Draft**|n/a|
|Upload with a compartment|message names it|n/a|
|Upload without a compartment|plain row, no chip, unchanged|n/a|

\---

## Afterwards — for Mub

* \[Done ] Delete Cassie's `Cassie W1 Handcheck` workflow and the two throwaway uploads, so the corpus is
left as found. (The `workflows` table row can be removed via the UI delete — it's audited as
`workflow.deleted`.)
**Reconciled 2026-08-10 — HALF done.** The two throwaway uploads *were* removed (`Indiana Jones.docx`
and `Claude Code Log Instructions Before Reboot on July 22 2026.docx`, purged 2026-08-01 00:12, audit
`16887`/`16888`). The **workflows were not**: no `workflow.deleted` row exists for either, and both are
still live in `workflows` — `Indiana Jones` (23:32) and `Test Suite Cassie` (23:50), both `draft`.
Neither was named `Cassie W1 Handcheck`, which is why the name search came up empty. **Action for Mub:
delete both via the UI.** See finding 5 in `WP-W1_HandCheck_Findings.md`.
* \[✅ ] Confirm nothing executed:
`docker exec kuloko-db psql -U kuloko\_admin -d kuloko -c "select action, count(\*) from audit\_log where action like 'workflow%' group by 1 order by 1;"`
Expect `workflow.created` / `workflow.updated` / `workflow.deploy.refused` / `workflow.deleted`
— and **no** execution-shaped action.
**Run 2026-08-10 — PASSED.** Five actions, all expected: `workflow.created` 16 · `workflow.updated` 13
· `workflow.denied` 28 · `workflow.deploy.refused` 7 · `workflow.deleted` 7. **No execution-shaped
action of any kind.** (`workflow.denied` is the W1 authoring guardrail — clearance ceiling and
compartment-scope refusals at save time — not an execution path.)
* \[✅ ] File the completed sheet in `\~/kuloko/docs/` alongside the previous rounds
(`WP-C4\_C5\_HandCheck\_Cassie\_Alba.md`, `WP-C5\_1\_HandCheck\_Cassie\_Alba.md`).
**Filed 2026-08-10** — and now **tracked in git** (`docs/` became the change-management record at
`5fadf97`), so this sheet is versioned rather than merely filed.
* \[✅ ] Any 🔴 finding gets treated like a C2.1-class leak: log it, fix it, re-run
`checkpoint\_wp\_w1.sh` before the finding is considered closed.
**Reconciled 2026-08-10 — NO 🔴 finding. Nothing to escalate.** All four 🔴 lines were marked pass:
step 39 (nothing deployed) *None* · step 42 (picker no-oracle) ✅ · step 51 (Alba reaching a usable
builder) ✅ · step 53 (Alba seeing Cassie's workflow name) ✅. Both failures — steps 22 and 23 — are
🟡 cosmetic and already logged.
**But step 42's ✅ was not evidence, and has been WITHDRAWN.** At the time of the run Cassie covered
**every active compartment** on the box, so there was no genuine "compartment she is NOT a member of"
to hide; the only non-covered compartment was `zz-pixel-check`, which is dormant and granted to no
group, and a dormant compartment is filtered out of the picker by the `active` predicate
**regardless** of membership. The line therefore proved the dormancy filter, not the membership
no-oracle rule. See finding 4.

**Updated 2026-08-15 — step 42 is now testable, and is marked UNTESTED.** Two things were established
before the fixture was built, and both are why the first attempt could not have worked:

1. **The dormancy filter, not the no-oracle rule**, hid `zz-pixel-check` — as above.
2. **Cassie holds `compartments.manage`**, and `assignable_compartments`
   (`backend/kuloko_api/compartments.py:99`) returns **every active compartment** to a manager by
   design. **No fixture can fix that** — she is the wrong account for this check, permanently.

**Alba is the tester now** (`All Users` / `Class Two Outside` / `Classification 1`, no admin group,
no `compartments.manage`). `tests/step42_picker_fixture.sh` built and verified the fixture on
2026-08-15: `Class Two Outside` was granted **`documents.compartment`** and holds **`ia-case-heron`**
(the positive control), while **`ia-case-kestrel`** is deliberately ungranted. Both grants went
**through the API**, so both are audited (`group.permissions.updated` id 21942; the heron grant's
provenance is the original `compartment.membership.granted` id 20448 of 2026-08-10 — the endpoint is
idempotent and writes no duplicate).

**Verified by API before this sheet was handed over:** `GET /api/compartments` as Alba returns exactly
`ia-case-heron`, and the substring `kestrel` appears nowhere in the payload. **That is not a pass for
step 42.** Steps 42 and 43 stay **UNTESTED** until someone looks at the rendered screen — a green API
check is not a green screen.

> ⚠️ **Side effect Mub must know about:** Alba now holds `documents.compartment`. `checkpoint_wp_c0.sh`
> Section E, run as `NONADMIN_USER=alba`, asserts a non-admin sees **neither** `compartments.manage`
> **nor** `documents.compartment`. The `compartments.manage` half still passes; the
> `documents.compartment` half will now **fail by design**. There is no other active non-admin account
> on the box to substitute (`purge-operator` and `rbacadmin` are both inactive). See the handoff.


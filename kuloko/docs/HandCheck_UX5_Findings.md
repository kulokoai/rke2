# Hand-check findings — WP-UX5 (the administrator floor)

**Run:** 2026-08-27, against `cda504f` (α/β/γ) + `d9eb8c6` (ε) · **Tester:** Mub as `admin`
**Sheet:** `docs/HandCheck_UX5_AdminFloor.md`

**Outcome: α, β and γ are correctly deployed and working. Two of the three "failures" were defects in the
sheet, not the build.** One genuine finding, and it is the most valuable thing to come out of the round.

---

## 🔴 F1 — the screen shows MEMBERSHIP; the guard counts CAPABILITY; nothing reconciles them

**Mub's finding, and it is right.** The Groups & Permissions screen reads:

```
Administrators   system
All permissions · 1 members
```

**From the user's position there is exactly one administrator.** The appliance nonetheless permits
removing them — because two `zz-smoke-c4mgr-*` fixtures hold `groups.manage` through *other, non-system*
groups, making the capability count **3**. Nothing on screen says so.

In the tester's words: *"from an end user's perspective there was only 1 member shown in the Administrators
Group. How would the user know what other administrators exist in the database?"*

**They cannot. And this is not a fixture artefact — it survives cleanup.** On a customer appliance:

1. An administrator creates a group holding `groups.manage` — which is exactly what F8 §7 and UX5-δ
   propose as the fix for the single-point-of-failure.
2. Capability becomes 2. **γ's banner disappears.**
3. `Administrators` still reads `1 members`.
4. The administrator now believes they are the last one when they are not — or, having removed the other
   group, believes they are safe when they are alone.

**Two numbers govern this screen and only one is visible.** α refuses on capability, γ renders on
capability, and the screen displays group membership. That is a dishonest signal in the same class as
WP-UX1's original finding: the system knows something true and shows something else.

**Recommended fix.** The screen surfaces the capability count, not just the row count — e.g.

> `Administrators · 1 member` · **3 accounts can administer this appliance** *(view)*

with the "view" listing which principals hold `groups.manage` and through which group. That makes α's
refusals and γ's silence explicable, and it makes the residue visible rather than invisible.

**Severity 🔴** — not a leak, but it is the screen where the appliance's access model is administered, and
it misinforms the person administering it.

## 🟡 F2 — the freshness gate tested the wrong things, three times over

**My error, recorded because it cost this round.** The sheet's P3 gate compared image `CreatedAt` against
the commit date. It reported the build as two days stale. **It was not.**

| Attempt | Test | Why it was wrong |
|---|---|---|
| 1 | image `CreatedAt` vs commit date | `CreatedAt` does not move when Docker reuses cached layers; the code inside can be current |
| 2 | `grep confirmMemberRemovals /app/.next` | matched only `/app/.next/cache/webpack/` — **build cache, not served output**. A false positive that looked like confirmation |
| 3 | `grep confirmMemberRemovals` in `server`/`static` | returned 0 — **minifiers rename local identifiers.** The name can never appear in a production bundle |

The correct test is a **user-visible string literal** the WP introduces, in the served path only:

```
docker exec kuloko-rag-ui sh -c "grep -rl 'This will remove' /app/.next/server /app/.next/static | wc -l"
```

**Returned 1. β was deployed all along**, and three rebuilds chased nothing.

**Standing rule for every future sheet:** the freshness gate greps a **user-visible string** the WP
introduced, in `/app/.next/server` and `/app/.next/static` only, **and it is verified non-zero by the
author before the sheet is issued.**

## 🟡 F3 — β works; the sheet asked for it at the wrong moment

Step 8 expected the removal dialog on **unticking** a member. `confirmMemberRemovals()` is called at
`GroupsScreen.tsx:484`, inside `saveChanges()` — so it fires on **Save**, correctly. Unticking and
re-ticking without saving shows nothing, which is right.

The tester's proposed wording is essentially what line 432 already emits:

> *"Warning: You are about to remove 'Username' from 'Group'. Please press Save to process or Cancel to
> revert."*

Verified by code review (`GroupsScreen.tsx:412-455`): baseline diffed from the loaded user list, silent on
a no-op save, names up to 8 accounts, escalates when the group grants `groups.manage`, and self-removal
uses `window.prompt` requiring the exact username — *"ONE OF THEM IS YOU."*

**Sheet corrected.** Step 8 becomes: untick, press Save, read the dialog, cancel.

## 🟡 F4 — A3 and A4 are not testable on this box, for the reason F1 describes

**A3 (self-removal refusal):** capability is 3, so removing `admin` is 3→2 and α **correctly allows** it.
No refusal can be produced. Only β's typed-username warning appears.

**A4 (γ's banner):** renders only at capability 1. At 3 it is correctly absent.

**And α may prevent reaching 1 through the UI** — deleting the second `zz-smoke-c4mgrgrp-*` group would be
2→1 and should be refused, leaving SQL as the only route to clear the residue. **Unverified; worth
confirming rather than assuming.**

**Consequence:** clearing the smoke residue is a prerequisite for testing A3 and A4 at all.

## 🟡 F5 — the smoke fixtures are administrative principals with a published password

Carried from `WP-UX5_Findings.md` §4, and F1 raises its importance. `zz-smoke-c4mgr-c4chk` and
`zz-smoke-c4mgr-c51chk` hold `groups.manage` and the repo-published smoke password. They are re-seeded by
the checkpoint sweep, so the administrator count **oscillates with the test cycle**.

Root cause is `WP-UX5_Findings.md` §5: agent membership has no slug of its own, so a fixture that places an
agent in a group must be granted full group administration.

## 📋 F6 — UI friction, recorded properly this time

The tester's closing note: *"The existing UI lacks polish. As an example, the Groups UI layout and flow is
just clunky."* Raised earlier as *"Surely it can be compressed and made more user friendly?"*

**I treated this as commentary on the first pass. It is a valid test outcome and a real defect class.**
Visual friction on the appliance's security-administration screen has a cost: it is where mistakes like the
2026-08-22 lockout happen.

It is not a list of small fixes — it is one root cause. The UI was built work-package by work-package,
each addition correct in isolation, with **no design baseline and no pass for coherence.** WP-UX2's 34
findings are symptoms: `.k-btn` declaring no background, a ten-character description column, six bespoke
save behaviours, three screens of scrolling, right-aligned slug names beside left-aligned descriptions.

**Addressed as `WP-UX6 — design baseline`**, not as further individual findings.

---

## Disposition

| # | Finding | Severity | Goes to |
|---|---|---|---|
| F1 | capability invisible; screen shows membership | 🔴 | **WP-UX6** (it is a Groups screen change) or its own small WP |
| F2 | freshness gate tested the wrong things | 🟡 | **process** — standing rule above; applies to every future sheet |
| F3 | β works; sheet wrong | 🟡 | sheet corrected; **no code change** |
| F4 | A3/A4 untestable at capability 3 | 🟡 | blocked on F5 |
| F5 | smoke fixtures are administrators | 🟡 | Mub's decision; root cause filed with **δ** |
| F6 | UI friction, one root cause | 📋 | **WP-UX6** |

**Not disputed and confirmed working:** A1 (positive control), A2 steps 9–11 (removal, restore, no dialog
on a permissions-only save), α's backend (`admin_floor` imports), γ's `admin_count` (22 files in the
bundle), ε (`d9eb8c6`).

**Outstanding:** A3 re-test on the correct path (untick `admin`, **Save**, read, cancel) — thirty seconds.
**Part B was not run at all** and is independent of everything above.

**Fixture note:** Cassie was added to `Classification One` during A2 and left there. Her persona shape
matters for future sheets — worth confirming whether that is intended.

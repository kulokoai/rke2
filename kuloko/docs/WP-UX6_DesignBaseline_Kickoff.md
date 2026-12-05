# WP-UX6 — Design baseline: stop accumulating findings

**Status:** **PROPOSED** — awaiting Mub lock. **α needs an aesthetic direction decision (§3-α).**
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `70f245f`.
**Source:** `docs/HandCheck_UX5_Findings.md` F1 and F6; `docs/WP-UX2_DesignAudit_Findings.md` (34 findings).

---

## 1. Why this exists

The tester's verdict, twice: *"Surely it can be compressed and made more user friendly?"* and *"The
existing UI lacks polish. As an example, the Groups UI layout and flow is just clunky."*

**These are not a list of small fixes. They are one root cause with many symptoms.** The UI was built work
package by work package over several months — each addition correct in isolation, checkpoint-verified, and
reviewed — with **no design baseline and no pass for coherence.** So:

| Symptom | Where |
|---|---|
| `.k-btn` declares no background, inheriting from a legacy `:where(button)` rule — "Preview" renders solid black beside an identically-classed "Edit" that renders as a link | UX2 F-series |
| a ~10-character description column, so *"Submit queries against active data sources"* is a five-line stack; 22 permissions span three screens | UX2 F7 |
| slug names **right**-aligned beside **left**-aligned descriptions; `admin only` badges floating mid-sentence | UX2 F7 |
| no `:focus` rule anywhere in 2,396 lines of `globals.css`; `onKeyDown` appears once in the whole UI | UX2 sev-4 |
| six sites discarding unsaved work, six different ways, before one mechanism was introduced | UX2.1a β |
| the sidebar's empty CHATS panel occupying ~40% of vertical space | observed |

**Fixing these one at a time is what produced 34 findings.** The 35th will arrive the same way.

**And F1 shows the cost is not cosmetic.** The security-administration screen displays group membership
while the guards it drives count capability — two numbers, one visible. Friction on that screen is where
the 2026-08-22 lockout happened.

## 2. Objective

Establish a **baseline** — tokens, a small set of primitives, and one screen rebuilt to prove them — and a
**per-screen checklist** to migrate the rest. **Not a rewrite.** This WP delivers the system and one
reference implementation; every other screen migrates in its own follow-up.

## 3. Design decisions — PROPOSED

**UX6-α — an aesthetic direction, chosen deliberately. NEEDS MUB'S DECISION.**

There is currently no stated direction, which is why every screen has its own. **Recommendation, for a
police/public-sector records product:** dense, information-first, high-contrast, undecorated — closer to a
records system than a consumer application. Concretely: tighter vertical rhythm, tabular data as tables,
no card-within-card nesting, one accent colour used only for primary actions, and generous use of the
horizontal space the current layout wastes.

*Why this direction:* the users are officers and records officers working through volume, not visitors
being persuaded. Density is a feature. And an undecorated interface ages better than a styled one, which
matters for an appliance with a long deployment life.

**Mub to confirm or redirect.** Everything below is neutral to the answer, but nothing should be built
until the direction is chosen — that is precisely the mistake this WP exists to correct.

**UX6-β — tokens, one source. (RECOMMENDED.)** A single definition for spacing scale, type scale, colour,
border radius, and **focus ring**. Not a framework, not a component library — variables.

**The focus ring belongs here specifically:** UX2's severity-4 finding is that no `:focus` rule exists
anywhere. Defined once as a token, every primitive inherits it, and the WCAG 2.4.7 failure closes as a side
effect. *Keyboard operability of the workflow canvas remains `WP-UX2.1b`* — that needs an interaction
model, not a token.

**UX6-γ — a minimal set of primitives. ONE of each. (RECOMMENDED.)**

| Primitive | Replaces |
|---|---|
| **form row** — label · control · description · badge, one line | the broken permission grid, and every ad-hoc row |
| **list/detail shell** — the master-detail layout | Groups, Compartments, Prompts, Agents each rolling their own |
| **banner** — standing, non-dismissible notices | γ's admin banner, created bespoke in UX5 |
| **confirm dialog** — the `confirmDiscard` / `confirmMemberRemovals` shape | already two implementations; a third is inevitable |

**One of each, not a variant per screen.** The six-bespoke-implementations pattern is the thing being
fixed.

**UX6-δ — rebuild Groups & Permissions as the reference. (RECOMMENDED.)**
It is the worst screen, the most structurally complex, the one the tester keeps hitting, and the one where
friction has already cost an incident. **If the baseline can carry that screen, it can carry the others.**

**F1 is fixed as part of it:** the screen surfaces the **capability** count — *"1 member · 3 accounts can
administer this appliance"* — with a view of which principals hold `groups.manage` and through which group.
That makes α's refusals and γ's silence explicable.

**UX6-ε — a per-screen migration checklist, not a big-bang rewrite. (RECOMMENDED.)**
The output is a checklist — tokens used, primitives used, focus visible, no bespoke row/dialog/banner,
density target met, deliberate-by-design register respected — and each remaining screen migrates in its own
WP against it. **UX6 migrates exactly one screen.**

*Rationale:* every WP on this project that stayed narrow landed cleanly. The two that grew mid-flight — C6
and UX2.1a — both needed remediations. A UI rewrite is the most tempting thing yet to let grow.

**UX6-ζ — the deliberate-by-design register is inviolable. (RECOMMENDED.)**
`docs/WP-UX2_DesignAudit_Kickoff.md` §3-δ lists eight behaviours that read as defects and are
load-bearing: the absent upload cue, the compartment picker's unexplained omissions, identical refusal
bodies, the register's silent empty state, W1's visible-but-disabled Deploy, and the locked wordings.
**A coherence pass is the single most likely thing to "tidy" one of them.** Assert them byte-identical.

## 4. What to build

- α: the direction, written down in a short `docs/Kuloko_Design_Direction.md` so it outlives this WP.
- β: tokens, including the focus ring.
- γ: four primitives, one each.
- δ: Groups & Permissions rebuilt on them, including F1's capability display.
- ε: `docs/Kuloko_UI_Migration_Checklist.md`.
- ζ: assertions that the register's eight items are unchanged.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| **Every screen except Groups & Permissions** | UX6-ε: one reference, then one WP per screen |
| **Keyboard operability of the workflow canvas** | `WP-UX2.1b` — needs an interaction model, not a token |
| Any enforcement change | α, β, γ from UX5 and everything in `group_guards.py` are correct |
| New dependencies — CSS frameworks, icon libraries, hosted fonts | The appliance is air-gap-capable. Anything external is rejected on sight |
| The sidebar's empty CHATS panel | A different screen; migrate it in its own WP |
| **F5** — the smoke fixtures holding `groups.manage` | Mub's decision, filed with δ |

## 6. Acceptance criteria

**This is the first WP whose primary gate cannot be scripted.** Density and legibility are pixel
judgements. So the verification model differs, deliberately:

1. **ζ, scriptable and non-negotiable:** the eight deliberate-by-design items are **byte-identical**.
   Specifically the locked wordings — *"No extractable text — this document won't be searchable."*,
   *"No compartment change"* — and the absence of a cue on a non-entitled inherited tag.
2. **Non-regression, scriptable:** `checkpoint_wp_ux2_1a.sh`, its successor, `checkpoint_wp_ux4.sh` and
   `checkpoint_wp_ux5.sh` pass **unmodified**. System-group disabled state, per-writer Save reporting, the
   route-change guard, the permission catalog, the floor guard, β's removal confirmation — all survive a
   rebuild of the screen they live on.
3. **F1:** the capability count renders and is correct; a view lists which principals hold `groups.manage`
   and through which group; it agrees with the database.
4. **No new dependencies:** `package.json` diff is empty, and no CDN or hosted-font reference exists.
5. **Focus is visible:** every interactive element on the rebuilt screen has a focus indicator — assert the
   token is applied, not merely defined.
6. **Density, measured not asserted:** the full permission list fits in **one** viewport at 1440×900. State
   the measured height before and after.
7. **Primitives are singular:** grep proves one form row, one banner, one confirm dialog, one list/detail
   shell — **no bespoke variant** was added for this screen.
8. **Before/after screenshots** committed alongside, at a stated viewport. The record of what changed
   visually, since no assertion captures it.
9. **Regression:** the full sweep per `CLAUDE.md` §4 against the handoff §9a; **append the record.**

**Hand check is the PRIMARY gate here, not a supplement.** As `admin`, on the rebuilt screen: is the
permission list readable in one screen; do descriptions sit beside their slug; is the capability count
present and comprehensible; does Save still report per writer; does the removal dialog still fire; is the
system-group disabled state still explained. **Freshness gate first** — grep a user-visible string this WP
introduces, verified non-zero by the author before the sheet is issued (`HandCheck_UX5_Findings.md` F2).

## 7. Commit

```
WP-UX6: design baseline — tokens, primitives, and Groups & Permissions as the reference

- the UI was built work package by work package with no design baseline and no
  coherence pass, so each screen invented its own row layout, dialog, banner and
  spacing. WP-UX2's 34 findings are symptoms of that, not 34 separate defects
- adds a single token source (spacing, type, colour, radius, and the focus ring
  that did not exist anywhere in 2,396 lines of globals.css) and four primitives:
  form row, list/detail shell, banner, confirm dialog. One of each
- Groups & Permissions is rebuilt on them as the reference implementation: worst
  screen, most structurally complex, and the one where friction already cost an
  administrator lockout
- it now shows CAPABILITY, not just membership: "1 member - 3 accounts can
  administer this appliance". The screen previously displayed group membership
  while the guards it drives count capability, so an administrator could read
  "1 members" and still be permitted to remove themselves
- migration of every other screen is deliberately NOT in this WP. A per-screen
  checklist ships instead, and each screen migrates in its own work package
- the eight deliberate-by-design behaviours are asserted byte-identical. A
  coherence pass is the most likely thing to quietly tidy away an anti-oracle
```

**Stop after the checkpoint is green and committed. Report back. Do not push.**

## 8. Assumptions to confirm before coding

1. **Is there any existing token source** — CSS custom properties, a Tailwind config, a theme file? If
   `globals.css` is 2,396 lines of hand-written rules, β is extraction rather than creation, and the
   extraction is the risky part. **Report what exists before writing anything.**
2. **What does `.k-btn` actually inherit**, and from where? UX2 found it declares no background and picks
   one up from a legacy `:where(button)` rule. Removing that rule may change buttons on screens this WP
   does not touch — **check the blast radius and report it.**
3. **How many bespoke row/dialog/banner implementations exist today?** γ replaces them with one each, but
   only on this screen. Report the full count so the migration checklist is sized honestly.
4. **Is `admin_count` sufficient for F1**, or does the capability *list* need a new field? Prefer extending
   the existing `GET /api/groups` payload — the C2.1 discipline, and the same call that already carries
   `permission_catalog` and `compartments`.
5. **Confirm the aesthetic direction is locked** (§3-α) before building. Building to a guessed direction is
   the exact failure this WP exists to correct — **if it is not locked, stop and ask.**
6. **Which viewport is the density target measured at?** §6.6 says 1440×900; confirm that matches the
   customer's actual deployment, since a records officer may be on a 1366×768 laptop.

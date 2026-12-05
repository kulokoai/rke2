# WP-UX4 — Groups & Permissions: make the security model administrable

**Status:** **PROPOSED** — awaiting Mub lock.
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `d618cba`.
**Source:** `docs/WP-UX2.1a_HandCheck_Findings.md` F5, F6, F7 — found by looking at the screen, not by
reading the code.

---

## 1. Why this exists

**Seven of the appliance's 29 permission slugs cannot be granted through the product.** The screen reports
*"22 granted"*; the database seeds 29. Missing:

| Slug | `admin_only` | Introduced by |
|---|---|---|
| `compartments.manage` | **false** | WP-C2 |
| `documents.compartment` | **false** | WP-C2 |
| `documents.govern` | **false** | Phase A |
| `documents.legalhold` | **false** | WP-C6 |
| `documents.purge` | **false** | WP1a-5 |
| `models.manage` | true | — |
| `policies.manage` | true | — |

**Five of the seven are deliberately delegable.** `documents.legalhold` was assigned to records officers
rather than investigators as an explicit C6 decision, made by Mub with Mike. **None of that delegation can
be expressed through the admin UI.** Granting these requires SQL — which for a police customer means
either giving a records officer database access or ringing the vendor.

It is not theoretical: giving Alba `documents.compartment` for the step-42 fixture needed a script
(`c2781f1`), because the screen offers no way to do it.

**Two smaller findings ride along**, because they are the same screen and cheaper together:

- **F6** — all seven agents appear in **Agent members**, including six disabled and unassigned by WP-A1.
- **F7** — the permission rows have a broken grid: the checkbox sits alone in a wide empty column, the slug
  name is **right**-aligned, and the description wraps into a column roughly ten characters wide.
  *"Submit queries against active data sources"* renders as a five-line stack, and **22 permissions span
  three screens of scrolling** where they would fit on one.

**Why the design audit missed all three:** it read code. A hardcoded 22-item list is unremarkable in code —
nothing is wrong with the component, it simply does not know about seven rows in a table. This is the
clearest argument yet that a screen needs looking at, not just reading.

## 2. Objective

Make every permission grantable, every row legible, and every agent membership safe to save. **No
enforcement change** — `group_guards.py` and every server-side refusal stay exactly as they are.

## 3. Design decisions — PROPOSED

**UX4-α — render the list from the API; an unknown slug must APPEAR, never vanish. (RECOMMENDED — this is
the root fix.)**

The likely current shape is: fetch the permissions, then render them grouped by a **hardcoded category
map**, silently dropping anything the map doesn't know. That would explain exactly 22 of 29 (§8.1 will
confirm).

**The durable fix is not "add the seven" — it is changing the failure mode.** Any slug not in the category
map renders under a fallback **"Other"** heading. Then slug 30, added by Phase D or R5, appears the day it
is seeded. Categorisation can lag; **visibility cannot.**

`permissions` already carries `slug`, `description` and `admin_only`, so the descriptions come from the
database rather than being written by hand in the component.

**UX4-β — a `DOCUMENTS & RECORDS` category, and `compartments.manage` placed sensibly. (RECOMMENDED.)**
Grouping is how an administrator reasons about delegation. The five delegable slugs are a coherent
records-stewardship bundle and should read as one.

**UX4-γ — fix the row grid. (RECOMMENDED.)** `checkbox · slug · description` on one line, all
left-aligned, description flexible. The `admin only` badge goes **inline at the end of the row**, not
floating mid-sentence where it currently breaks the text around it. Target: the full list on one screen,
or close to it.

**UX4-δ — filter disabled agents from the picker, but NEVER hide an existing membership. (RECOMMENDED —
this is the sharp edge, and it is a trap.)**

The naive fix — hide every disabled agent — is **dangerous** in combination with WP-A1's semantics. The
member save sends `agent_ids` as a **whole set**. So if a disabled agent is currently a member and the
picker hides it, the next save **silently evicts it** — precisely the defect WP-A1 was written to fix,
reintroduced through the UI.

**The rule:**

| Agent | In this group? | Shown? |
|---|---|---|
| enabled | either | **yes**, selectable |
| disabled | **yes, a member** | **yes**, shown and checked, marked *disabled*, **not removable by accident** |
| disabled | no | **hidden** |

**UX4-ε — surface the group's compartment grants, READ-ONLY. (RECOMMENDED.)**
Answering *"what can this group see?"* currently requires two screens. Show the group's compartments here
with a link to the Compartments screen for editing.

**Read-only deliberately.** A second write path to a security-sensitive relationship is exactly what
WP-UX2.1a-0 and WP-A1 both punished. Editing stays where C2 put it.

Reuse the existing coverage predicate rather than a raw list — everyone on this screen holds
`groups.manage` (admin-only), but "reuse the predicate" is the standing discipline and there is no reason
to break it here.

## 4. What to build

- α: list rendered from the API; unmapped slugs under "Other"; descriptions from the database.
- β: the `DOCUMENTS & RECORDS` category and slug placement.
- γ: the row grid.
- δ: agent filtering with the never-hide-a-member rule.
- ε: read-only compartment grants for the group.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| Any enforcement change | `a7f79df` and `141b895` are correct |
| Editing compartment grants from this screen | UX4-ε: one write path, and it lives in C2 |
| **F3** — user whole-set semantics on member save | Still needs a guard-shape decision; separate |
| **F8** — the single group-managing account | Operational, Mub's |
| The empty CHATS panel in the sidebar | A different screen; note it, don't fix it |
| `queryStreamClient.ts`'s `deploy.sh` strings | Still escalated, still awaiting Mub |

## 6. Acceptance criteria — `checkpoint_wp_ux4.sh` + vitest

1. **α, the durable assertion:** the number of permissions rendered **equals the number the API returns** —
   assert against the API, **not against the literal 29**, so the test cannot rot when slug 30 arrives.
2. **α, the failure-mode guard — the line that matters most:** with a slug present in the API but **absent
   from the category map**, it still renders, under "Other". Prove it by injecting one, not by inspection.
   *This is what stops the bug recurring.*
3. **β/α end-to-end, the finding itself:** tick `documents.compartment` on a non-system group, save, and
   **verify the row in `group_permissions`.** The seven are grantable through the product.
4. **POSITIVE CONTROL, non-vacuous, written first:** an already-visible slug still grants and revokes
   exactly as today.
5. **δ, the trap:** a **disabled** agent that **is** a member is **rendered and checked**; saving the form
   without touching it **leaves its membership intact** — assert the `agent_group_members` row survives.
6. **δ:** a disabled agent that is **not** a member does not appear in the picker.
7. **ε:** the group's compartment grants render, are **read-only**, and no write path to
   `group_compartments` exists from this screen (assert the absence, as W1 asserts no execution-shaped
   actions).
8. **Non-regression:** system groups still show the disabled state with a reason, Save still reports
   per-writer, and the unsaved-changes guard still fires on route change — `checkpoint_wp_ux2_1a.sh` and
   its successor pass **unmodified**.
9. **Regression:** the full sweep per `CLAUDE.md` §4 against the handoff §9a; **append the record to §9a.**

**Hand check required — density and legibility cannot be asserted.** As `admin`: open a non-system group,
confirm the full permission list is readable without three screens of scrolling, that descriptions sit on
one line beside their slug, that the seven new slugs appear under a sensible heading, and that ticking
`documents.compartment` then saving actually grants it. **Then the real test: give Alba
`documents.compartment` through the UI**, the thing that needed a script last week.

## 7. Commit

```
WP-UX4: Groups & Permissions — make the security model administrable

- the permission list is rendered from the API instead of a hardcoded set, and a
  slug the category map does not know now appears under "Other" rather than
  vanishing. Seven of 29 slugs were unreachable through the product, five of them
  deliberately delegable - documents.compartment, documents.govern,
  documents.purge, documents.legalhold and compartments.manage - so the security
  model had a delegation story the admin UI could not express. Granting them
  required SQL
- descriptions come from the permissions table rather than being restated in the
  component
- a DOCUMENTS & RECORDS category, and a row grid of checkbox / slug / description
  on one line: the description column was roughly ten characters wide, so a short
  sentence rendered as a five-line stack and 22 permissions filled three screens
- disabled agents are hidden from the picker UNLESS they are already members, in
  which case they render checked and marked. Hiding a member would have let the
  next save evict it silently, reintroducing the WP-A1 defect through the UI
- the group's compartment grants are shown read-only, so "what can this group
  see" is one screen. Editing stays in the C2 editor: one write path
- no enforcement change
```

**Stop after the checkpoint is green and committed. Report back. Do not push.**

## 8. Assumptions to confirm before coding

1. **How is the list built today?** Fetched and filtered through a hardcoded category map, fully
   hardcoded, or something else? α's shape depends on it, and the answer explains whether "22" is a
   coincidence or a count of the map. **Report before building.**
2. **Is there an endpoint returning permissions with `description` and `admin_only`?** The table has both.
   If the UI restates descriptions locally, α should stop doing that — but confirm the API serves them
   rather than assuming.
3. **What does the member save currently send** for `agent_ids` after WP-A1 — the full set whenever agents
   changed, or a diff? δ's trap depends on this. **If it sends a whole set, δ's never-hide rule is
   load-bearing, not a nicety.**
4. **Does any other screen render a permission list** — User Management, Agent Studio, a role picker? The
   same hardcoded-map bug may exist elsewhere. **Report; fixing others is a follow-up.**
5. **Which endpoint serves a group's compartment grants**, and can ε read it without a new route? Prefer a
   parameter on an existing consolidated endpoint (the C2.1 discipline) over adding one.
6. **Does `models.manage` or `policies.manage` correspond to a working screen?** If a slug grants access to
   something unbuilt, say so — granting it would be a different kind of lie, and worth a finding rather
   than silence.

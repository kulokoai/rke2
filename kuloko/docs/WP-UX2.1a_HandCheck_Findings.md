# Hand-check findings — WP-UX2.1a + W1 steps 42–43

**Run:** 2026-08-17, against `3100f75` · **Testers:** admin (Part A), Alba (Part B) · **Sheet:**
`docs/HandCheck_UX2.1a_and_W1_Step42.md`

**Headline: Part B passed completely. Part A found that α is half-fixed and β did not land.**

Six automated checkpoints and 384 suite assertions were green at `3100f75`. This session found three
defects and invalidated one fixture. That is the fifth time on this project that a hand check has found
what the scripts could not — and the reason is consistent: **scripts assert what the API returns; only a
person sees what the screen says.**

---

## ✅ W1 step 42 — CLOSED, and validly this time

The only leak-sensitive line in the W1 sheet, outstanding across six commits, twice passed vacuously.
**Now genuinely proven** by Alba (no `compartments.manage`, so the picker cannot be trivially complete):

- `ia-case-heron` **listed** — the positive control, without which the check is meaningless;
- `ia-case-kestrel` **absent** from the dropdown, tooltips, placeholder and autocomplete;
- **find-in-page for `kestrel`: zero matches**;
- **no** "options hidden" or "N unavailable" hint — silence is correct, an explanation would be the leak;
- no compartment name anywhere else on the page.

Fixture `c2781f1` did its job. **This closes W1's leak-sensitive coverage at rendered pixels.**

---

## 🔴 F1 — α is HALF-FIXED. The Save button and its success banner survive. (Sheet step 7, mismarked ✅.)

The checklist is correctly disabled with a good reason — *"Administrators hold every permission by
definition; the checklist is read-only."* Steps 5–6 pass.

**But the screen still shows an enabled blue "Save changes", and clicking it produced:**

```
Saved "Administrators" — changes take effect immediately.
```

**And here is the subtlety that makes this a better finding than "it lies":** the message was **true about
members and misleading about permissions, simultaneously.** One Save button drives **two writers** —
membership (permitted on a system group, and it wrote: `admin` remained, the other member was removed as
intended) and permissions (refused server-side, 409, since `a7f79df`). A single blanket success covers
both.

That precisely explains the tester's own observation, recorded on the sheet:

> *"There has to be a 'Save' button here otherwise how would you change the permission for any users."*

They saw the button, reasonably assumed it governed permissions, and the banner confirmed it.

**Fix:** don't hide Save — it is legitimately needed for members. Instead **don't submit the permission
half at all** for a system group (the controls are already disabled, so the payload should not carry
them), and **report per-writer**: *"Members updated. Permissions unchanged — system group."*

## 🔴 F2 — β did not land on two paths

Recorded by the tester:

- **New group via `+`:** created `UX2 Test`, ticked several permissions, navigated away. **No warning**, and
  the group persisted at `0 permissions` — the ticks were silently discarded. This is the exact defect β
  exists to prevent, on the path a new admin is most likely to take.
- **Prompt Library:** no unsaved indicator at all.

`useDirtyState` + `UnsavedBadge` were built and unit-tested, so the mechanism exists. **Probable cause:
the confirm intercepts in-component Cancel/Close but not left-nav route changes** — a Next.js route change
needs explicit interception, and clicking the sidebar is how a person actually leaves a screen.

**Note the vitest gap:** 38 new tests passed while both real-world paths failed. The tests assert the hook
and the badge; nothing asserts *navigation*.

## 🟡 F3 — users have the same whole-set semantics WP-A1 fixed for agents

`Administrators` went 2 members → 1 because Save submitted a partial member list. **Deliberate here** —
the tester intended it — but it means a Save carrying a subset **silently removes the rest**, and the only
guard is *"cannot be emptied"*, not *"cannot be modified"*.

WP-A1 fixed exactly this shape for `agent_ids` via the absent-field idiom. `user_ids` is a **required
field**, so absent is impossible and the same fix does not transfer — but the *hazard* does. A misread
checkbox list on a system group removes administrators, reports success, and is only recoverable by
noticing.

## 🟡 F4 — the sheet's step 18 fixture was invalid; `no-content` remains untested

`ScrabbleJo.pdf` returned **`Indexed — 2 chunks, searchable`**, so it yielded extractable text and never
exercised the path. **UX1-β's `no-content` wording is still unverified at pixels.**

**Retest properly:** the register's status filter (UX1-ζ, confirmed working in the session's screenshots)
→ **No content** → re-upload one of the 15 documents already known to be `skipped_empty`.

## 🟡 F5 — seven permission slugs are absent from the UI entirely

The screen reports *"22 granted"*; the appliance seeds **29**. Missing:

| Slug | `admin_only` | Introduced by |
|---|---|---|
| `compartments.manage` | **false** | WP-C2 |
| `documents.compartment` | **false** | WP-C2 |
| `documents.govern` | **false** | Phase A |
| `documents.legalhold` | **false** | WP-C6 |
| `documents.purge` | **false** | WP1a-5 |
| `models.manage` | true | — |
| `policies.manage` | true | — |

**Five of the seven are deliberately delegable** — `documents.legalhold` was assigned to records officers
rather than investigators as an explicit C6 decision. **None can be granted through the product.** The
security model has a delegation story the admin UI cannot express, and granting these requires SQL.

*Why the design audit missed it:* the audit read code, and a hardcoded 22-item list is unremarkable in
code. Nothing is wrong with the component — it simply does not know about seven rows in a table. This is
the strongest argument yet for at least one pass at rendered pixels per screen.

## 🟡 F6 — retired agents still offered for group membership

All seven agents appear in **Agent members**, including the six disabled and unassigned by WP-A1 an hour
earlier. A disabled agent should not be offerable.

## 🟡 F7 — the permission row grid is broken (the density complaint, diagnosed)

The checkbox sits alone in a wide empty column; the slug name is **right**-aligned; the description wraps
into a column roughly ten characters wide. *"Submit queries against active data sources"* renders as a
five-line stack. **22 permissions span three screens of scrolling** where they would fit on one.

One grid definition with wrong column widths. Correct shape: `checkbox · slug · description`, all
left-aligned, one row each, description flexible. The `admin only` badges also float mid-sentence,
breaking the text around them.

## 📋 F8 — group administration is a single point of failure

`groups.manage` is `admin_only`, held only by `Administrators`, whose **only remaining member is `admin`**
— and `ADMIN_SEED_PASSWORD` in `compose/.env` returns **401** (rotated; recorded during WP-A1). If the
live `admin` password is lost, **nobody can administer groups through the product**; recovery is SQL only.

On a customer appliance that is a support call worth designing out: a second group-managing account, or a
durable record of the live credential.

---

## Disposition

| # | Finding | Severity | Goes to |
|---|---|---|---|
| F1 | Save + success banner survive on system groups; one button, two writers | 🔴 | **WP-UX2.1a-1** |
| F2 | β does not intercept route changes; new-group and Prompt Library paths | 🔴 | **WP-UX2.1a-1** |
| F4 | step 18 fixture invalid; `no-content` untested at pixels | 🟡 | **WP-UX2.1a-1** (retest, no code) |
| F3 | user whole-set semantics on member save | 🟡 | backlog — decide the guard shape |
| F5 | seven slugs unmanageable through the UI | 🟡 | **Groups & Permissions screen WP** |
| F6 | retired agents offered in Agent members | 🟡 | same |
| F7 | broken row grid, three screens of scrolling | 🟡 | same |
| F8 | single group-managing account, stale recorded credential | 📋 | Mub — operational |

**Fixture note:** the tester's removal of Cassie from `Administrators` was deliberate and has improved the
persona set. Cassie now holds 17 slugs — `agent.create`, `agent.deploy`, upload, `classification.downgrade`
— with **no** admin, group or compartment access, which makes her a usable non-privileged authoring
persona for the first time. Previously her `Administrators` membership made her unusable for any no-oracle
test. Personas now: **`admin` administers · Cassie authors · Alba probes boundaries.**

Consequence: **Part A of any future sheet must name `admin`, not Cassie** — she can no longer open Groups &
Permissions meaningfully. The outstanding W1 steps 24–46 remain hers.

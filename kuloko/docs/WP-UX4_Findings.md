# WP-UX4 — Findings

**Branch:** `phase1b-value` · **On top of:** `d618cba` · **Date:** 2026-08-22
**Brief:** `docs/WP-UX4_GroupsPermissions_Kickoff.md`
**Assumptions:** `docs/WP-UX4_Assumptions_Confirmed.md` — measured, and one of them failed
**Sources:** `docs/WP-UX2.1a_HandCheck_Findings.md` F5, F6, F7
**Checkpoint:** `docs/checkpoint_wp_ux4.sh` (25 checks) + 14 vitest specs across three files

---

## 1. The assumption that changed the work

§8.1 confirmed the brief's hypothesis exactly: `PERMISSION_CATALOG` was a hardcoded 22-slug array
whose descriptions were restated in the component, and the renderer iterated **it**, not the API. The
"22 granted" on screen was literally `CATALOG_SLUG_COUNT`.

**§8.2 failed, and that is what resized α.** There was **no endpoint serving the permission catalog
at all** — `/api/groups/{id}/permissions` is a writer, and the only server-side read of the
`permissions` table (`groups.py:315`) validates an incoming write. `description` was read nowhere.
So "render the list from the API" had a prerequisite: an API that serves it.

Ratified by Mub: extend `GET /api/groups` rather than mint `GET /api/permissions` — the C5.1
precedent (`agent_members` was added to that same query "without a new endpoint") and the C2.1
preference the brief's own §8.5 invokes. One round trip, one gate, no new route.

**One favourable measurement.** A group that already held an out-of-catalog slug did **not** lose it
on save: `checkedSlugs` seeds from the group's real grants and the save sends them unfiltered.
Measured payload `["query.run","documents.compartment","query.history.view"]`. The defect was
invisibility, never data loss — so α is a repair, and nothing needed rescuing.

---

## 2. What shipped

| | |
|---|---|
| **α** | `GET /api/groups` now returns `permission_catalog` (all 29: `slug`, `description`, `admin_only`, from the table). The screen renders from it. `SLUG_CATEGORIES` survives as **grouping only**; anything it does not recognise renders under **"Other"**. The counter's denominator is the API's count. |
| **β** | A `Documents & Records` category holding the five delegable records-stewardship slugs. |
| **γ** | One row = `checkbox · slug · description · badge`, an explicit 4-column grid, all left-aligned, description flexible, badge inline at the end. |
| **δ** | Disabled agents filtered from the picker **unless already a member**, in which case rendered, checked, and marked `disabled`. |
| **ε** | The group's compartment grants, read-only, beside the clearance ceiling, with a link to the C2 editor. |

**No enforcement change.** `group_guards.py` untouched; no writer added anywhere; the checkpoint
asserts the absence of a `group_compartments` writer on the groups router.

---

## 3. δ's trap — sharper than the brief states, and pinned by two different lines

The brief says hiding a disabled member lets the next save evict it. **Measured, that is not quite
the mechanism**, and the distinction matters for which test catches what.

`agentMemberIds` is seeded from `selected.agent_members` (`GroupsScreen.tsx:268`) and is
**independent of what is rendered**. So the naive "hide every disabled agent" does *not*, on its own,
evict anything — the hidden member stays in the set and the payload preserves it.

The eviction needs a **second** naive step: building the payload from the *rendered rows* rather than
from `agentMemberIds`. Then `agent_ids` — a whole set under WP-A1 — goes out missing the hidden
member, the save reports success, and nothing records it.

Both were proved by negative control, and they redden **different** lines:

| Naive implementation | Effect | Line that catches it |
|---|---|---|
| `agents.filter(a => a.enabled)` — hide every disabled agent | the member vanishes from the UI | **5a** red (5b still green) |
| payload from rendered rows | **the actual eviction** | **5b** red (5a still green) |

So the rule as implemented is: **filter the rendered roster only, never `agentMemberIds`, and keep
building the payload from `agentMemberIds`.** Line 5c additionally pins that δ's filtering did not
make the agent set *look* changed — a users-only save must still omit `agent_ids` entirely, or WP-A1's
fix is undone from the other direction.

**Line 5 needed a fixture, because the condition does not occur naturally.** All 7 disabled agents on
this box hold **zero** group memberships, so a test that merely looked would have passed vacuously.
`tests/wpux4_setup.py` creates the condition — a disabled agent joined to an ephemeral group — and
refuses to run if it is absent.

---

## 4. Line 2, proved by injection

The durable half of α is not the seven slugs; it is that **slug 30 cannot vanish**. The vitest fake
API serves `zzz.unmapped.future`, which no category names. It renders, under "Other".

Negative control: disabling the fallback (`if (false && other.length)`) reddens lines 1, 2 and the
descriptions-from-the-API assertion, while 3, 4, β and 7 stay green — so those three are the ones
carrying the failure-mode guarantee, and they are not passing by accident.

---

## 5. Two harness defects found in my own work, both recorded because the shape recurs

**5a. Line 8 reported a false red on an exit code.** `yes "pw" | bash checkpoint…` returns **141**
(SIGPIPE) once the script stops reading stdin. My first verdict read the exit code and called both
UX2.1a checkpoints failed when both had printed `RESULT: PASSED` with **0** FAIL lines. `CLAUDE.md`
§6 already says this — *"exit: 141 from `yes |` is SIGPIPE… this script's RESULT line is the
authority"* — and it still cost a cycle. The verdict now reads the FAIL count and the RESULT line.

**5b. A PASS message containing the substring `FAIL` poisons outer sweeps.** My line-8 success text
read `"0 FAIL lines, RESULT: PASSED"`, so `grep -c FAIL` over the log returned 2 on a clean run —
precisely the false-red that reddened three checkpoints in the WP-UX3 sweep. Success text now says
`0 red lines`. **A checkpoint's output is an interface**; the word FAIL should appear only when
something failed.

---

## 6. `system-group-locked.test.tsx` — a fixture update, not a weakened assertion

Three of its 13 specs went red the moment the checklist began rendering from the API: their
`/api/groups` mock serves no `permission_catalog`, so no permission row exists to assert against
(`Unable to find an element with the text: query.run`).

**Not one assertion changed.** Two catalog entries were added to that file's mock. The specs still
pin exactly what WP-UX2.1a-1 shipped — per-writer refusal, the disabled checklist and ceiling, and
the non-system positive control — and `checkpoint_wp_ux2_1a.sh` and `checkpoint_wp_ux2_1a_1.sh`
themselves are **unmodified**, which the checkpoint asserts by `git diff` before running them.

This is the ordinary cost of an additive API field: every mock of that endpoint must serve it.

---

## 7. Vitest baseline moved: 176/177 → 187/188

Eleven new specs in two new files:

| File | Specs | Covers |
|---|---|---|
| `groups-permission-catalog.test.tsx` | 7 | lines 1, 2, 3, 4 + β + descriptions-from-API + 7 |
| `groups-disabled-agents.test.tsx` | 4 | lines 5a, 5b, 5c, 6 |

The single failure is still the known, pre-existing `query-workspace.test.tsx`. Suite counts did not
move — UX4 added no backend assertion to `wp4_rbac.py` or the acceptance suite.

---

## 8. Carried forward, not fixed here

- **F3** — users have the same whole-set semantics on member save. `user_ids` is a *required* field,
  so WP-A1's absent-field idiom does not transfer; it needs a guard-shape decision. Out of scope per
  §5, and untouched.
- **F8** — `groups.manage` is held only by `Administrators`, whose only member is `admin`. Still a
  single point of failure; operational, Mub's.
- The empty CHATS panel and `queryStreamClient.ts`'s `deploy.sh` strings remain as §5 leaves them.

**Also worth a note for whoever picks up F3:** the UI half of this screen now reads the catalog from
the API, so a future `GET /api/permissions` — if one is ever wanted for a role picker elsewhere —
should serve the same three columns and reuse `SLUG_CATEGORIES` for grouping rather than growing a
second map. The bug this WP fixed was a second source of truth; do not add one back.

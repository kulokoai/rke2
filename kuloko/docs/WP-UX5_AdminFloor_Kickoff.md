# WP-UX5 — The administrator floor

**Status:** **LOCKED (revision 2, 2026-08-24)** — α amended, see §0. β, γ, ε locked. **δ HELD** pending
Mike (see §3-δ).
**Branch:** `phase1b-value` · local commits only, **never push**. **On top of:** `5d38c15`.
**Source:** `docs/F8_AdminLockout_Incident.md` — a real lockout on 2026-08-22, five days after the risk was
recorded.

---

## 0. Correction, 2026-08-24 — **revision 1's α would have permitted the incident it was written for**

Recorded here rather than silently fixed, because the failure is instructive and the record is the point.

**Revision 1's rule was:** *refused if the change would leave fewer than two qualifying principals **and
fewer than there are now**.* Its decision table contained the row `| 1 | 1 | allowed |` explicitly.

**The 2026-08-22 incident was a 1 → 1 swap.** Reconstructed from the audit log — `group.members.updated`
records the count *after* a write, so the pre-state is the preceding row for the same group, read in **id
order**:

| audit id | after count | what it was |
|---|---|---|
| 21194 | 2 | |
| **23100–23104** | **1** | the **F3** event, 2026-08-17 — `Administrators` went 2 → 1 |
| **25842** | **1** | **the F8 incident**, 2026-08-22, actor `admin` — the last such write |

No `Administrators` member write sits between 23104 and 25842, so the group held **one** member before
the incident and **one** after. `{admin} → {Alba}`.

Applying revision 1's rule: `|A| = 1 < 2` ✔, but `|A| < |B|` is `1 < 1` = **false** → **allowed**. It
would have refused the *earlier* F3 event (2 → 1) and let the actual incident through.

**The prose was right and the formula was wrong.** §3-α already said *"at one administrator you can
therefore only add — which also enforces add-before-remove, the correct order for the swap that caused
the incident"*. A 1 → 1 swap is not an add; the formula simply did not express the sentence above it.

**Amended rule (§3-α below):** refuse if `|A| < 2` **and** ( `|A| < |B|` **or** `B ⊄ A` ). At the floor a
current holder may never lose capability. Every other row of the table is unchanged and nothing bricks.

**Two process notes worth keeping.** The defect was found by reconstructing the incident from the audit
log instead of from this brief's own description of it — §8.6 exists for exactly that, and it earned its
place. And a decision table is not a proof: the row `| 1 | 1 | allowed |` was written down, reviewed, and
locked, while the sentence directly beneath it said the opposite.

---

## 1. Why this exists

On 2026-08-22 a member save on `Administrators` left **Alba as its sole member** and stripped the `admin`
account of every administrative capability. The appliance **reported success**.

The existing guard is *"cannot be emptied"*. **The set was never empty** — one member was swapped for
another, so the guard was satisfied throughout.

> **The guard protects against emptying, not against replacing.** One mis-click hands sole administration
> of the appliance to the wrong account.

On MUBAI this cost three SQL statements. **On a customer appliance it is a site visit** — `groups.manage`
is `admin_only` and held only by `Administrators`, so with no database access there is no supported route
back. On an air-gapped deployment, that means someone physically attending.

## 2. Objective

Make the current state **safe and visible**: the appliance refuses to reduce administrative capability
below the floor, warns before removals, and says plainly while it is at risk. **Getting to two
administrators is δ, and is held.**

## 3. Design decisions

**UX5-α — the floor guard, server-side, counting CAPABILITY not group name. LOCKED.**

The check is not "how many members does `Administrators` have". It is: **how many active human principals
would still hold `groups.manage` after this change?**

That distinction matters three ways. A customer may create their own group holding the slug, and those
people are administrators. A user in two granting groups does not lose the capability by leaving one.
And **agents do not count** — an agent cannot recover a lockout.

**The rule, phrased to avoid bricking the current install** (amended 2026-08-24 — see §0):

Let **B** = the qualifying principals **before** the change, **A** = those **after**.

> A change is refused if it would leave **fewer than two** such principals — `|A| < 2` — **and** either
> **fewer than there are now** (`|A| < |B|`) **or any current holder would lose capability**
> (`B ⊄ A`).

**At the floor, a current holder may never lose capability: you may keep, or add — never swap, never
remove.**

| Now | After | Change | Result |
|---|---|---|---|
| 1 | 0 | remove the last one | **refused** |
| 2 | 1 | remove one of two — the **F3** event | **refused** |
| **1** | **1** | **swap — a different principal (the 2026-08-22 incident)** | **refused** ← amended |
| 1 | 1 | keep the same principal | allowed — the anti-brick case |
| 1 | 2 | add a second | allowed |
| 3 | 2 | remove one of three | allowed |

The `B ⊄ A` clause is what makes the prose true. Without it a 1 → 1 swap satisfies the count test and
passes, which is precisely how the incident happened.

At one administrator you can therefore only **add** — which also enforces add-before-remove, the correct
order for the swap that caused the incident. Nothing bricks, and the count ratchets toward two.

Refusal is the existing **409** shape with a message saying why. **No audit row** — consistent with every
other refusal (ruling 2, `a7f79df`).

**§8.1 will enumerate the routes to the floor.** Membership is one. Deactivating the last administrator
(`users.manage`) and removing `groups.manage` from the granting group are others. **Enumerate all of them
and report before building** — WP-A1's §8.1 found writers that probing the UI alone had missed, and this
is the same shape.

**UX5-β — confirm before removing members. One dialog, two thresholds. LOCKED.**

| Case | Behaviour |
|---|---|
| any member removal | *"This will remove 3 members from Manager."* — informational, one click |
| removing an administrator | names the consequence explicitly |
| removing **yourself** | requires typing the username |

**One code path, not two.** A second confirmation pattern is how β's predecessor became six bespoke
implementations.

**The count must come from diffing the loaded baseline, not the submitted payload.** `GroupsScreen`
already holds a baseline — it is how `agent_ids` is omitted when unchanged (`3f175eb`) — so reuse it. A
count derived from the payload alone cannot know what was there before.

**UX5-γ — a persistent warning while only one administrator exists. LOCKED.**

The incident was **invisible** until the account was next used. A banner would have shown it immediately.

**Because δ is held, this banner will be permanently visible for now. That is correct** — it is an at-risk
state. But it must read as **"add a second administrator"**, an actionable prompt, **not** an error, and it
must **not be dismissible**: a warning people can dismiss becomes wallpaper, and this one needs to still be
there when δ lands.

**UX5-δ — a second administrative principal. HELD, pending Mike.**
Two questions decide its shape, and both are with Mike: **does the bootstrap offer to create two
administrators** (if so, δ touches the install path and is a larger WP), and **should `groups.manage`
remain `admin_only`** — it is the slug that makes `Administrators` a single point of failure, but it is
also the slug that grants every other slug. **Do not build δ. Do not design around a guessed answer.**

**UX5-ε — remove the two `deploy.sh` strings from `queryStreamClient.ts`. LOCKED.**
Lines ~187 and ~196 tell end users to run `./auto/deploy.sh` when a query fails. Same defect γ fixed on the
dashboard in `3100f75`: stale (K3s is disabled and slated for removal), useless to a user, and it names
internal infrastructure to someone with no business seeing it.

**Escalated twice** because the file is on the design audit's out-of-scope list — but that exclusion
protects the **401 interceptor's logic** (UX1-ε's single choke point), not error copy that happens to live
in the same file. Editing two strings does not go near it.

**The replacement must not name `docker compose` either** — same mistake, newer stack. The user learns the
service is unavailable and who to contact; detail goes to `console.warn`, as `3100f75` already does.

## 4. What to build

- α: the capability-counting floor guard on every route §8.1 identifies.
- β: the removal confirmation, baseline-diffed, one code path.
- γ: the non-dismissible single-administrator banner.
- ε: two strings.

## 5. Out of scope

| Not this WP | Why |
|---|---|
| **δ — the second principal** | Held pending Mike. **Do not guess.** |
| **F3's general whole-set fix** | Accepted with rationale: the checkboxes *are* the membership, and an absent-vs-empty distinction is inexpressible in a checkbox UI. α guards the dangerous case; β makes the rest visible. **α is a targeted mitigation, not a cure — say so in the findings.** |
| Rotating the admin credential | Operational, Mub's — `ADMIN_SEED_PASSWORD` in `compose/.env` returns 401 |
| Cache invalidation on direct DB writes | Expected behaviour; documented in `Kuloko_Emergency_Admin_Access_Procedure.md` §0 |
| Any change to `group_guards.py`'s existing predicates | `a7f79df` and `141b895` are correct |

## 6. Acceptance criteria

1. **α, the incident as a test — the 1 → 1 SWAP:** with **one** administrator, a save that replaces them
   with a different principal is **refused 409**, no rows written, no audit row. **This is exactly what
   happened on 2026-08-22**, and revision 1's rule permitted it (§0). The 2 → 1 case (the 2026-08-17 F3
   event) is refused too.
2. **α, the anti-brick case:** with **one** administrator, a save that keeps **that same one** is
   **allowed**; adding a second is **allowed**; removing them is **refused**.
3. **α counts capability, not the group:** a user holding `groups.manage` via a **second, non-system**
   group is counted — removing them from `Administrators` while they retain it elsewhere is **allowed**.
4. **α excludes agents:** an agent in a granting group does **not** count toward the floor.
5. **α covers ALL FOUR routes §8.1 found — now, not after δ.** One assertion each:
   - **5a** `PUT /api/groups/{id}/members` — the incident's route;
   - **5b** `POST /api/users/{id}/deactivate` — note this guards only *self*-deactivation today, while
     `users.manage` is a separate delegable slug that **WP-UX4 just made grantable through the UI**;
   - **5c** `PUT /api/groups/{id}/permissions` — stripping `groups.manage` from a granting group;
   - **5d** `DELETE /api/groups/{id}` — deleting a granting group (`group_members` CASCADEs).

   **5c and 5d are not deferrable.** They look safe today only because `reject_system_group` protects
   `Administrators`, so the sole granting group cannot be stripped or deleted. The moment a customer
   creates their own group holding `groups.manage` — **which is exactly what δ proposes** — both routes
   remove administrators silently. Guarding them after δ would be guarding them after the exposure.
6. **POSITIVE CONTROL, non-vacuous, written first:** an ordinary member save on an ordinary group still
   succeeds and writes.
7. **β:** a save removing members shows the count, **diffed from the baseline**; self-removal requires the
   username; a save removing nobody shows nothing.
8. **γ:** the banner renders while there is one administrator, disappears at two, and **cannot be
   dismissed**.
9. **ε:** `grep -rniE "deploy\.sh|kubectl|docker compose|namespace rag" ui/src/` returns **nothing** in
   user-facing strings — the allowlist from `3100f75` shrinks to empty.
10. **Non-regression:** `checkpoint_wp_ux2_1a.sh`, its successor, and `checkpoint_wp_ux4.sh` pass
    **unmodified** — system-group disabled state, per-writer Save reporting, the route-change guard, and
    the permission catalog all survive.
11. **Regression:** the full sweep per `CLAUDE.md` §4 against the handoff §9a; **append the record.**

**Hand check.** As `admin`: confirm the banner is present and not dismissible; add a second administrator
and watch it disappear; try to remove the last one and read the refusal; remove an ordinary member and
read the count. **Note the current members of `Administrators` before starting** — the procedure's §6
prevention line, and the ten seconds that turns a recovery into a restore.

## 7. Commit

```
WP-UX5: the administrator floor

- a change that would leave fewer than two principals holding groups.manage, AND
  fewer than there are now, is refused. The previous guard only prevented
  EMPTYING Administrators, so on 2026-08-22 a member save swapped its sole member
  and stripped the admin account of every administrative capability while
  reporting success. On this host that cost three SQL statements; on a customer
  appliance with no database access there is no supported route back
- the guard counts CAPABILITY, not membership of a named group: a customer group
  holding groups.manage counts, a user granted it twice does not lose it by
  leaving one group, and agents never count - an agent cannot recover a lockout
- phrased as "fewer than two AND fewer than now" so the current one-administrator
  install is not bricked: at one, you can only add. That also enforces
  add-before-remove, the order the incident got wrong
- removals now confirm, with a count diffed from the loaded baseline; removing
  yourself requires typing your username
- a non-dismissible banner while only one administrator exists. The incident was
  invisible until the account was next used
- the last two user-facing strings naming ./auto/deploy.sh are gone
- the second administrative principal is deliberately NOT in this WP: it depends
  on whether the bootstrap offers to create two, which is an open question
```

**Stop after the checkpoint is green and committed. Report back. Do not push.**

## 8. Assumptions to confirm before coding

1. **Enumerate every route to the floor** — not just the one the incident used. Membership PUT, user
   deactivation, group deletion, removing `groups.manage` from a granting group, anything else. **Test each
   against the current single-administrator state and report before building.** WP-A1's §8.1 found writers
   that probing the UI had missed; assume the same here.
2. **How to count "active human principals holding `groups.manage`"** — confirm agents are naturally
   excluded (`agent_group_members` is a separate table) and that `users.is_active` is the right liveness
   test.
3. **Does `GroupsScreen`'s baseline cover `user_ids`**, or only `agent_ids`? β's count depends on it. If
   only the latter, extending it is the smaller change — say so rather than computing from the payload.
4. **Is there an app-level banner slot** for γ, or does one need creating? If creating, keep it reusable —
   this will not be the last standing warning.
5. **Confirm `queryStreamClient.ts`'s two strings are still present and still user-facing**, and that
   `3100f75`'s allowlist test is the one that shrinks to empty.
6. **Would α have prevented the 2026-08-22 incident exactly as it occurred?** Reconstruct it on fixtures
   and say so plainly. If it would not, α is wrong and needs rethinking before it ships.

# WP-UX2.1a-0 — findings and the acceptance-line amendment

Filed with the WP (`phase1b-value`, on top of `ce6fcb5`). Evidence base:
`docs/WP-UX2.1a-0_Beta_Enumeration.md` and `docs/WP-UX2.1a_Assumptions_Confirmed.md` §8.1.
Nothing here is fixed by this WP — all four are logged deliberately, per Mub's rulings of 2026-08-11.

---

## 0. Amendment to the brief's acceptance criteria (ruling 2) — RECORDED

The brief's `§6` lines 1 and 2 read *"409, no rows written, **audited denial**"*. **That was wrong, and
the WP was built against the corrected wording:**

> **409, no rows written, and NO audit row — consistent with the three existing refusals.**

Why: every 409 that already existed in `groups.py` — rename (`:131`), delete (`:156`), members
(`:174`/`:180`), Administrators permissions (`:242`) — raises **before** `await audit(...)`. There is no
`success = false` denial row for any of them and no distinct action name. Adding one on the two new
paths would create the second refusal shape α explicitly forbids. `wp4_rbac.py` therefore asserts the
absence of an audit row on all three new refusals, using an **id watermark**.

Also corrected while here: the brief's `§6.6` note is right that `checkpoint_wp_c0.sh` carries no
system-group assertion — the invariants live in `tests/smoke_phase0.sh:168–171`, and this WP asserts
them a second time inside `wp4_rbac.py` so they travel with the guard.

And a precision on `§3-δ`: the new assertions live in `wp4_rbac.py`, which is invoked by
`tests/smoke_phase0.sh:230`, which is Part 1 of `tests/acceptance_phase1.sh`. They do run inside the
acceptance suite permanently, as δ intended — transitively, not directly.

---

## 1. Refusals are unaudited across the whole API — by convention, not by decision 🟠

**Not fixed. Deliberately.** Ruling 2 settled the local question (match the existing shape); this is the
general one it exposes.

Every 409 in `groups.py` and now `compartments.py` raises before the audit call, so **the audit log
records who succeeded and is silent on who was refused.** The `authz.denied` row that `require(slug)`
writes covers *permission* denials at the dependency layer — it does not cover a caller who holds the
slug and is refused by a business rule, which is exactly the case this WP just created three more of.

For an appliance whose pitch is auditable access control, "an administrator tried to grant a compartment
to every account on the box and was refused" is arguably a more interesting audit row than a successful
routine grant. An attacker probing for the hole this WP closed would leave **no trace at all**.

**Why it is not fixed here:** it is one uniform decision across every refusal in the API — five in
`groups.py`, two new in this WP, the C3 deactivated-compartment 409, the admin_only 409, the C6 legal-hold
refusals, D4's identical 404s — or it is not worth doing. Adding it to the two paths this WP happens to
touch would create precisely the inconsistency α exists to prevent. **Mub's call, in its own WP.**
*(Note the interaction with D4: any denial-auditing scheme must not make a refusal
distinguishable to the caller. Auditing is server-side and invisible to the actor, so this is
compatible — but it needs stating explicitly in that WP, not assumed.)*

---

## 2. An agent principal can be placed in `Administrators` and inherit its compartment coverage 🟠

**Out of scope, flagged for its own investigation.** Code-evident, not probed — no agent was placed in
`Administrators` during this WP.

`PUT /api/groups/{id}/members` carries WP-C4's `agent_ids` alongside `user_ids` (`MembersBody`,
`groups.py:35-41`). The `Administrators` guard refuses only an **empty** `user_ids` list — a populated
PUT succeeds, which is the intended admin-management path and is unchanged by this WP. The same body can
therefore add an **agent** to `Administrators`, and per the C4 contract that buys the agent that group's
**compartment coverage** — today `cassie`, `ia-case-heron`, `ia-case-kestrel`.

So C4's intersection rule is reachable through **group membership** rather than through agent
compartment grants. It needs `groups.manage`, and it may well be intended: an agent in the admin group
covering what the admin group covers is arguably consistent. But it is a second route into compartment
coverage for a non-human principal, and it is not the route C4's own checkpoint exercises.

**Worth a look on its own terms:** is agent membership of a *system* group meant to be expressible at
all? If not, the guard belongs in the same helper (`reject_system_group` on the `agent_ids` branch only,
leaving `user_ids` alone). If yes, C4's checkpoint should assert it deliberately rather than leave it
implied. Either way it is an enforcement question about agents, not about system groups, and folding it
into this WP would have widened a small security fix into a Phase-C revisit.

---

## 3. Two `ORDER BY ts DESC LIMIT 1` audit lookups — ordering, not windowing 🟢

**Low severity, non-vacuous today, follow-up not this WP.** Recorded because `audit_log.ts` is
app-stamped and runs **~3h behind the DB clock** (measured), which makes any `ts`-based audit logic
suspect on sight.

| Location | Lookup |
|---|---|
| `tests/acceptance_phase1.sh:470` | `group.ceiling.updated … ORDER BY ts DESC LIMIT 1` |
| `tests/acceptance_phase1.sh:761` | `document.purge … ORDER BY ts DESC LIMIT 1` |

Both **order**, they do not **window** — there is no `ts > now() - interval …` anywhere in
`docs/checkpoint_wp_*.sh` or `tests/*` (grepped for `ts >`, `interval`, `now()`, `current_timestamp`:
zero hits). Both are single-row lookups already scoped by `target_id`, so neither is vacuous now.

The latent fault: if two rows for the same action **and** the same target ever land inside the app
stamp's resolution, `ORDER BY ts DESC` picks an arbitrary one of them. `ORDER BY id DESC` is the
reliable key and is a two-word change at each site. Not done here to keep this WP's diff to the guard.

---

## 4. NEW — the "everyone" group has no schema marker; it can only be identified by name 🟡

Found while implementing the guard. `groups` is `(id, name, description, is_system)` — verified against
the live schema. **There is no column expressing "every account belongs to this group."**

`is_system` is authoritative for "seeded and structural" and `reject_system_group` keys on it, exactly as
the brief's `§8.3` asked. But ruling 1 requires a *second*, narrower predicate — "is this group
everybody?" — and the schema cannot answer it. So `reject_everyone_group` compares against
`EVERYONE_GROUP_NAME = "All Users"`.

This is **better than what it replaced** (three scattered literals across `groups.py:173/177/242`, now
one named constant in `group_guards.py`), but it is not structural. Two other sites hardcode the same
literal for the same reason and are **mechanism, not guards**, so they were left alone:

- `users.py:112` — inserts every new account into `All Users`. This *is* the auto-membership mechanism.
- `bootstrap.py:63` — first-admin path.

**The durable fix is a column** — `is_everyone` or `auto_member`, set on the seeded row, with
`reject_everyone_group` and `users.py` both keying on it. Then a group renamed to "All Users" could not
inherit the protection and the real one could not lose it, which is the same fragility argument `§8.3`
made about `is_system` and which this WP fixed for the *system* test but could not fix for the
*everyone* test. Migration-sized, so not folded into a security fix. 🟡

*Mitigating today:* the unique-name constraint blocks a second "All Users", and `PATCH` already refuses
to rename a system group — so the name is effectively stable. The fragility is latent, not live.

---

## Cross-reference

`WP-UX2.1a` (the parent, still blocked on nothing now) inherits one consequence worth knowing: with the
guard in place, an admin who presses **Save** on `All Users` in Groups & Permissions now receives a
**409** where they previously received a false "Saved". That is strictly more honest, and it is the exact
state UX2.1a-α's UI half exists to render properly (disabled controls with a visible reason). Until that
lands, the screen surfaces the refusal as an error — correct, if unpolished.

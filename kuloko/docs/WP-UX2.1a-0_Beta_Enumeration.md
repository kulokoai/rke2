# WP-UX2.1a-0 §8.1-β — every group writer enumerated and measured. **STOPPED: the compartment grant is unguarded.**

Against HEAD `ce6fcb5`, branch `phase1b-value`, 2026-08-11. Baseline healthy before any work: 16
containers up, 13 healthy + caddy/qdrant/static-files (no healthcheck by design).
Probe log: `docs/run-logs/ux21a0_probe_20260811-175350.log` (gitignored).

**STATUS: STOPPED BEFORE WRITING PRODUCT CODE**, per the brief's §8.1 stop condition. Nothing under
`backend/` or `ui/src/` has been modified. The decision in §4 below is Mub's before implementation
starts.

*(`CLAUDE.md` drift re-noted, not acted on: it still says "Current mission: Phase 0" and hard rule 7
still names branch `phase0-control-plane`. Correcting it is a separate commit.)*

---

## 1. The stop condition fired. `PUT /api/compartments/{id}/groups/{All Users}` → **200, and it writes.**

Measured, not read:

```
[PC ] PUT compartment -> NON-SYSTEM     -> 200 {'status':'ok'}  rows=['zz-smoke-ux21a0-tgt-…']   ← positive control
[A  ] PUT compartment -> ALL USERS      -> 200 {'status':'ok'}  rows=['All Users']
[A  ]   revoke                          -> 200                  All Users comp count: before=0 after=0
[B  ] PUT compartment -> ADMINISTRATORS -> 200 {'status':'ok'}  rows=['Administrators']
[B  ]   revoke                          -> 200                  Administrators comp count: before=3 after=3
```

`grant_membership` (`compartments.py:290-333`) checks exactly three things: the compartment exists, the
compartment is **active** (the C3 409), and the group exists (404). It carries **no `is_system` and no
name predicate at all** — neither does `revoke_membership`.

**This is worse than the §8.1 finding, on two counts.**

1. **The slug is not admin-only.** `compartments.manage` is `admin_only = false` (measured; 7 of 29 slugs
   are admin-only, this is not one). §8.1's hole needed `groups.manage`, an admin slug. This one needs a
   slug that is **designed to be delegated to records officers** — and is itself grantable to any group.
2. **It is the need-to-know model, not a capability.** A single audited, routine-looking grant makes
   **every account on the appliance** a member of a compartment. Repeat per compartment and compartmented
   retrieval is over — while the audit log reads `compartment.membership.granted | success = t`, the C1
   resolver picks it up **live on the next retrieval** (it joins `group_compartments` fresh, uncached, by
   design), and the UI shows nothing unusual.

**Chained with §8.1's hole, an actor with `groups.manage` alone reaches it:** grant
`compartments.manage` to `All Users` through the unguarded permissions writer (§8.1, proven), and every
account can then grant every compartment to everyone.

### How this was probed safely

The grant target was a compartment **created by the probe** (`zz-smoke-ux21a0-<rid>`, **0 documents**),
so the sub-second window in which `All Users` held it exposed nothing. Each grant was revoked in the next
statement; before/after row counts printed above show `All Users` back to 0 and `Administrators` back to
its pre-existing 3. The probe compartment and both fixtures were deleted afterwards (`[cln] 0 / 0/0`).

**Disclosed, not hidden: audit rows `20501`–`20509` are permanent** (`audit_log` is append-only; the app
role holds no DELETE). Six are the grant/revoke pairs above, three are ceiling writes from §3-C. All are
attributed to the `zz-smoke-ux21a0-adm-*` fixture actor and target objects that no longer exist.
`audit_log` row `20450` from §8.1 is likewise left in place.

---

## 2. The complete writer inventory (β)

Every API route that mutates a group or a group relationship. Derived from a SQL-level grep
(`INSERT/DELETE/UPDATE` against `groups`, `group_members`, `agent_group_members`, `group_permissions`,
`group_classifications`, `group_compartments`, `model_catalog_groups` — the seven group tables in the
schema), not from the UI surface.

| # | Route | Table written | System-group guard today | Verdict |
|---|---|---|---|---|
| 1 | `POST /api/groups` | `groups` | n/a — case-insensitive unique name blocks a second "All Users" | n/a |
| 2 | `PATCH /api/groups/{id}` | `groups` | `is_system` blocks **rename only** | ⚠️ description of a system group is editable |
| 3 | `DELETE /api/groups/{id}` | `groups` | `is_system` → 409 | ✅ correct |
| 4 | `PUT /api/groups/{id}/members` | `group_members`, `agent_group_members` | name == `All Users` → 409; `Administrators` only when **emptying** | ✅ as designed (see ⚠️ below) |
| 5 | `PUT /api/groups/{id}/permissions` | `group_permissions` | name == `Administrators` **only** | 🔴 `All Users` writes (§8.1) |
| 6 | `PUT /api/groups/{id}/ceiling` | `group_classifications` | **none** | 🔴 both system groups |
| 7 | `PUT /api/compartments/{cid}/groups/{gid}` | `group_compartments` | **none** | 🔴 **both — §1, new** |
| 8 | `DELETE /api/compartments/{cid}/groups/{gid}` | `group_compartments` | **none** | narrowing-only — see §4 |
| 9 | `POST /api/users` | `group_members` (`All Users`) | none — **by design** | ✅ this *is* automatic membership |
| 10 | `POST`/`PATCH /api/admin/models` | `model_catalog_groups` | **none** | ✅ not a hole — see below |
| 11 | `bootstrap` CLI | `group_members` (`Administrators`) | n/a — first-admin path | ✅ by design |

**#10 is not a hole, and should not be guarded.** `models.py:37` makes a model with **no**
`model_catalog_groups` rows visible to everyone. Scoping a model to `All Users` is therefore *identical
to the default*, never wider than it — the guard would forbid an expression the system already permits by
omission.

**#9 is the mechanism, not a bug.** `users.py:111` inserts every new account into `All Users`; that is
what makes the group's "every active account" seed description true.

**⚠️ #4, code-evident but not probed:** the `Administrators` guard only refuses an *empty* `user_ids`
list, so a populated PUT succeeds — the intended admin-management path. That same body carries WP-C4
`agent_ids`, so an **agent principal can be placed in `Administrators`**, which (per the C4 contract)
buys it that group's **compartment coverage** — today `cassie`, `ia-case-heron`, `ia-case-kestrel`. It
needs `groups.manage` and may well be intended. Flagged for a look, not claimed as a finding.

---

## 3. The other assumptions, answered

**§8-2 — what the existing 409 path audits: it audits nothing.** Every current refusal is a bare
`HTTPException(409, …)` raised *before* the `await audit(...)` call — `groups.py:131` (rename),
`:156` (delete), `:174`/`:178` (members), `:243` (Administrators permissions). There is **no
`success = false` denial row for any of them**, and no distinct action name. So acceptance lines 1 and 2
("audited denial") describe behaviour that **does not exist for the three cells already guarded**.
Matching them exactly means writing no audit row; adding one would be the "second refusal shape" α
forbids. **This needs a ruling** — either drop "audited denial" from the acceptance criteria, or add
denial auditing to all five/eight cells at once as a deliberate, uniform change.

**§8-3 — `is_system` is a real column** (`models.py:57`, migration `0001` line 62), not derived. But the
three working guards do **not use it** — they compare `group["name"]` to the string literals
`"All Users"` and `"Administrators"` (`groups.py:173`, `:177`, `:242`). Only `PATCH` and `DELETE` use
`is_system`. The name-based guards happen to hold because the unique-name check blocks a second
`All Users` and the rename guard blocks renaming the real one — so the fragility is latent, not live. The
uniform helper should key on `is_system`, which is the authoritative column.

**§8-4 — the ceiling writer really writes.** Proven **safely, on a run-scoped non-system group** (γ:
never against `All Users`): `None → PROTECTED_B → None`, 200 each way, `group_classifications` observed
changing, audit rows `20507`/`20508`. So on `All Users` it would raise **every account's clearance
ceiling** for real. The `All Users` probe stayed the §8.1 idempotent no-op (`{"code": null}` against an
already-null ceiling): **200, not 409** — unguarded, confirmed, ceiling still `None` (audit `20509`).

**§8-5 (ε) — no `ts`-windowed audit assertion exists anywhere.** Grepped every
`docs/checkpoint_wp_*.sh` and `tests/*` for `audit_log` lines carrying `ts >`, `interval`, `now()` or
`current_timestamp`: **zero hits.** Two lines *order* by `ts` — `tests/acceptance_phase1.sh:470`
(`group.ceiling.updated … ORDER BY ts DESC LIMIT 1`) and `:761` (`document.purge … ORDER BY ts DESC LIMIT
1`). Ordering is not windowing and both are single-row lookups scoped by `target_id`, so neither is
vacuous today; but both would pick the wrong row if two rows for the same action+target ever landed
inside the app-stamp's resolution. **Low severity, follow-up not this WP** — `id DESC` is the reliable
key, exactly as ε argues.

**Re-measured, unchanged since §8.1:** `All Users` holds **0** slugs, `Administrators` **29**
(`smoke_phase0.sh:168–171`'s invariants); `PUT All Users/members` → **409**;
`PUT Administrators/permissions` → **409**.

---

## 4. The decision Mub owns before code is written

The brief's α says one guard applied to every writer. The measurement makes that ambiguous in exactly one
place, and it is not a style question:

**`Administrators` already holds three live compartment grants** — `cassie`, `ia-case-heron`,
`ia-case-kestrel`. A blanket `is_system` guard on writer #7 would forbid re-creating them: granting a
compartment to `Administrators` is an **in-use operational pattern**, whereas granting one to `All Users`
is the bypass. The two system groups are not alike here, and pretending they are breaks working practice.

Three options:

- **(a) `All Users` only on #7** — refuse `All Users`, keep `Administrators` grantable. Preserves the
  live pattern, closes the bypass. **Recommended.** The predicate stays one helper; #7 passes it the
  "everyone" test rather than the "system" test, which is the property that actually matters there.
- **(b) blanket `is_system` on #7** — strictest, uniform, and it **breaks the existing
  `Administrators` grant workflow**; the three current rows would survive but could never be re-made.
- **(c) leave #7, guard only #5 and #6** — the brief as originally scoped. **Not defensible now**: it
  leaves the need-to-know bypass open behind a non-admin slug.

**Two riders on whichever is chosen:**

1. **Writer #8 (revoke) should stay unguarded** under (a) or (b) — revoking only ever narrows, and it is
   the only way to clean up the three existing `Administrators` rows or any legacy `All Users` row.
   Asymmetric on purpose; the commit should say so.
2. **"Audited denial" (§3, assumption 2) needs a ruling** — no existing 409 writes an audit row.

**Everything else is unambiguous and ready to build the moment the ruling lands:** one
`is_system`-keyed helper on writers #5 and #6 reusing the existing bare-409 shape, the two new
`wp4_rbac.py:214–226` assertions plus the explicit non-system positive control, the compartment
assertion per the ruling, and no new checkpoint script.

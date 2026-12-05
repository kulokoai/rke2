# F8 — Administrator lockout: incident record

**Date:** 2026-08-22 · **Host:** MUBAI · **Reported by:** Mub Rogers · **Severity:** would be **critical on
a customer appliance**; recovered here in minutes because the operator had database access.
**Status:** recovered. **The underlying defect is NOT fixed** — see §5.

This records a real incident, not a hypothesis. F8 was raised as a risk on 2026-08-17
(`docs/WP-UX2.1a_HandCheck_Findings.md`); five days later it happened.

---

## 1. What happened

During a WP-UX4 hand check, the operator was removing a test group from Alba on the **Groups &
Permissions** screen. The member checkboxes on `Administrators` were saved with **Alba checked and `admin`
unchecked**.

The save **succeeded**. `Administrators` — the only group holding `groups.manage`, `users.manage`,
`audit.view`, `models.manage` and `policies.manage` — was left with **Alba as its sole member**, and the
`admin` account lost every administrative capability.

## 2. Why the existing guard did not catch it

`Administrators` is protected by a *"cannot be emptied"* check. **The set was never empty.** One member
was swapped for another, so the guard was satisfied throughout.

> **The guard protects against emptying, not against replacing.** A single mis-click can hand sole
> administration of the appliance to the wrong account, and the appliance will report success.

Related, and part of why this is easy to do: the members list is a **whole-set** save. The submitted
checkbox state *becomes* the membership. This is the same shape WP-A1 (`141b895`) fixed for `agent_ids`,
where an absent field now means *leave alone*. It does **not** transfer to `user_ids`, which is a required
field — recorded as finding F3 and still open.

## 3. Impact

**On this host: low.** The operator has `kuloko_admin` access to Postgres and recovered in three commands.

**On a customer appliance: critical.** With no database access, an agency in this state cannot manage
users, groups, permissions, models, policies, or view the audit log — through any supported route. Recovery
would require a vendor engineer with shell access to the box. **On an air-gapped deployment, that means
someone physically attending site.**

Aggravating factor already on record: `ADMIN_SEED_PASSWORD` in `compose/.env` returns **401** — the
recorded credential is stale (found during WP-A1). So the documented recovery credential does not work.

## 4. Recovery as performed — and the trap in it

```sql
-- 1. Confirm the damage and that the account still exists
select u.username from users u
  join group_members gm on gm.user_id = u.id
  join groups g on g.id = gm.group_id
 where g.name = 'Administrators';

-- 2. Restore membership (group_members is just (group_id, user_id))
insert into group_members (group_id, user_id)
select g.id, u.id from groups g, users u
 where g.name = 'Administrators' and u.username = 'admin'
 on conflict do nothing;

-- 3. Verify: the group's 29 permission slugs were never at risk
select count(*) from group_permissions gp
  join groups g on g.id = gp.group_id where g.name = 'Administrators';
```

**Permissions live on the group, not the user**, so they survived intact. Only the membership row was lost.

**🚩 The trap, and the most operationally useful thing in this record:**

> **Restoring membership by SQL does not restore access.** Permissions are resolved at login and cached.
> The application never sees a direct database write, so the account stays locked out — the sidebar
> continues to read `admin · Member` and the admin navigation stays hidden, while the database is
> demonstrably correct.

Verified during recovery: a query through the API's own engine returned **61 permission rows** for `admin`
with `groups.manage: True`, while the UI still showed `Member`.

**The account must re-authenticate before restored membership takes effect.** A full sign-out and sign-in
resolved it here. This is the same class as the standing gotcha that `audit_log` records actions *through
the application*, not all state changes — a direct write is invisible to everything above the database.

## 5. What is NOT fixed

**Nothing.** This record is the evidence; the remediation is `WP-UX5` (proposed). Until it lands:

- the guard still permits replacing the last administrator;
- the member save is still whole-set;
- there is still exactly **one** account able to administer groups;
- the recorded admin credential is still stale;
- there is still **no supported route** to recover from this without database access.

## 6. Recommended remediation — for `WP-UX5`

In priority order. §1 and §2 are small; §3 is a decision.

1. **Guard the floor, not just the empty set.** A save that would leave `Administrators` without at least
   one **active, human** member is refused — the same 409 shape as the existing guard, with a message that
   says why. Cheap, and it makes this incident impossible.
2. **Warn before the fact.** Removing yourself, or the last administrator, should require a deliberate
   confirmation naming the consequence — not a checkbox among others.
3. **A second administrative principal.** Either a second account in `Administrators`, or a
   customer-created group holding `groups.manage`. **Mub to decide the shape** — see §7.
4. **A documented, supported break-glass** — `docs/Kuloko_Emergency_Admin_Access_Procedure.md`, written
   alongside this record.
5. **Rotate and durably record the admin credential.** The one in `compose/.env` does not work.
6. **Invalidate the permission cache on membership change**, or document that re-authentication is
   required. The current behaviour makes a correct recovery look like a failed one.

## 7. Open questions for Mub

- **Should `groups.manage` remain `admin_only`?** It is the slug that makes `Administrators` a single point
  of failure. A customer-created "User Administrators" group holding it would remove the bottleneck — but
  it is also the slug that grants every other slug, so widening it is not free.
- **Is a second human account acceptable to the customer**, or must the appliance ship with exactly one
  administrator? The answer shapes §6.3.
- **Should the appliance refuse to reach a one-administrator state at all**, rather than merely refusing to
  leave it? Stricter, and arguably right for an appliance that may be air-gapped.

## 8. What went right, and is worth keeping

- The database was the source of truth and was **intact**. No data was lost.
- **Permissions on the group, not the user** meant the blast radius was one row.
- The operator recognised the state, stopped, and recovered rather than experimenting further.
- **F8 was already written down**, so the diagnosis took seconds rather than an evening. The value of
  recording a risk you have not yet fixed.

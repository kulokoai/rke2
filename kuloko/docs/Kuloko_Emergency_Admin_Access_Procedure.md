# Emergency administrator access — recovery procedure

**Status:** operational procedure. Written 2026-08-22 after a real lockout
(`docs/F8_AdminLockout_Incident.md`); kubectl forms added for RKE2/k3s.
**Scope:** recovering administrative access when no account can administer users, groups or permissions
through the appliance UI.
**Companion:** `docs/Kuloko_Emergency_Compartment_Access_Procedure.md` covers *compartment* access, which
is a different problem with a different answer.

On this appliance the control plane runs in namespace `rag`. Prefer the
`kubectl` forms below. Older `docker exec …` lines were for compose installs
and do not apply on RKE2 (there is no Docker on the node for these pods).

---

## 0. Read this first

**This procedure requires kubectl (or equivalent) access on the appliance host.** There is currently **no supported
in-product route** to recover from a total administrator lockout. That is a known gap, recorded as F8 §5,
and until `WP-UX5` lands this document is the only answer.

**`KULOKO_ADMIN_PASSWORD` in `auto/custom.conf` does not reset an existing admin.**
`deploy.sh` creates the first administrator exactly once. After that, bootstrap
prints `OK: an administrator already exists` and skips. Changing the conf value
and redeploying will not change the password — use §0a or §2.

**Two things that will mislead you if you do not know them:**

> **Permissions live on the GROUP, not the user.** A lockout is almost always a missing
> `group_members` row — one row. The group's permission grants are untouched.

> **Restoring the row does NOT restore access on its own.** Permissions are resolved at login and cached,
> and the application never sees a direct database write. The UI will keep showing the account as a
> non-administrator while the database is correct. **The account must sign out and sign back in.**

### 0a. Lost / wrong password (account exists)

Preferred path — resets the hash, restores Administrators membership, clears
lockout, revokes sessions. Prints a temporary password once (or use one you supply):

```bash
# Generate a temporary password and print it once:
kubectl -n rag exec deploy/kuloko-api -- \
  python -m kuloko_api.reset_admin_password --username admin

# Or set the password yourself (min 12 chars):
printf '%s' 'your-new-password-here' | kubectl -n rag exec -i deploy/kuloko-api -- sh -c \
  'KULOKO_RESET_PASSWORD="$(cat)"; export KULOKO_RESET_PASSWORD; exec python -m kuloko_api.reset_admin_password --username admin'
```

Sign in as `admin`, then complete the forced password change.

---

## 1. Confirm the diagnosis

Symptoms: the account menu reads `Member` rather than `Administrator`, and User Management, Groups &
Permissions, Compartments, Model Catalog and Audit Log are absent from the navigation.

```bash
kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "
select u.username, u.is_active
  from users u
  join group_members gm on gm.user_id = u.id
  join groups g on g.id = gm.group_id
 where g.name = 'Administrators' order by 1;"
```

| Result | Meaning |
|---|---|
| **no rows** | nobody administers the appliance — §2 |
| **the wrong account only** | administration was transferred, not lost — §2, then §4 |
| **the expected account present** | not a membership problem — try §0a, or §3 if login already works |

Confirm the account still exists and is active:

```bash
kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c \
  "select id, username, is_active from users where username = 'admin';"
```

If `is_active` is false, that is the fault — reactivate rather than re-adding membership:

```bash
kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c \
  "update users set is_active = true where username = 'admin';"
```

## 2. Restore membership

`group_members` is `(group_id, user_id)` — no timestamps, no audit columns.

```bash
kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "
insert into group_members (group_id, user_id)
select g.id, u.id from groups g, users u
 where g.name = 'Administrators' and u.username = 'admin'
 on conflict do nothing;"
```

Verify — membership restored, and the group's permissions intact:

```bash
kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "
select u.username from users u
  join group_members gm on gm.user_id = u.id
  join groups g on g.id = gm.group_id
 where g.name = 'Administrators' order by 1;" -c "
select count(*) as slug_count from group_permissions gp
  join groups g on g.id = gp.group_id where g.name = 'Administrators';"
```

**Expect the account listed, and 29 slugs.** If the slug count is wrong, the group's *permissions* were
damaged too — a different and larger problem; do not proceed, and reconcile against
`kuloko_api/seeds.py`.

## 3. Sign out and sign back in — this step is mandatory

**Do not skip this, and do not conclude the recovery failed if the UI still shows `Member`.**

Sign out through the account menu — not merely a refresh, so a new session is issued. If the UI is
unreachable, clear cookies for `query.rag.local`, or use a private window.

If it still shows the wrong role, confirm what the server resolves:

```bash
kubectl -n rag exec deploy/kuloko-api -- python -c "
import asyncio
from kuloko_api.db import get_engine
from sqlalchemy import text
async def m():
    async with get_engine().connect() as c:
        r = await c.execute(text(\"select gp.permission_slug from users u join group_members gm on gm.user_id=u.id join group_permissions gp on gp.group_id=gm.group_id where u.username='admin'\"))
        s = [x[0] for x in r]
        print('rows:', len(s), '| groups.manage:', 'groups.manage' in s)
asyncio.run(m())
"
```

`groups.manage: True` means the data layer is correct and any remaining problem is session or cache.
Rows exceed the slug count because a user in several groups inherits duplicates — that is expected.

## 4. Tidy up

If administration was *transferred* rather than lost, remove the account that should not hold it — **only
after** the correct administrator is confirmed working:

```bash
kubectl -n rag exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -c "
delete from group_members gm using groups g, users u
 where gm.group_id = g.id and gm.user_id = u.id
   and g.name = 'Administrators' and u.username = 'REPLACE_ME';"
```

**Then record the event.** A direct database write produces **no audit row** — `audit_log` records actions
taken *through the application*. An unexplained membership change with no audit trail is exactly what an
auditor will ask about later. Note the date, the operator, what was changed and why, in
`docs/Kuloko_Project_State_Handoff.md` §10 or an incident record of its own.

## 5. If there is no cluster access

There is currently **no other route**. Options, in order of preference:

1. **Any other account with `groups.manage`** — by default there is none; `groups.manage` is `admin_only`
   and held only by `Administrators`. Check anyway, in case the customer created one.
2. **Shell on the appliance host** with a working kubeconfig — this procedure.
3. **Vendor attendance.** On an air-gapped deployment, physically.

**This is the gap `WP-UX5` exists to close.** Until then, say so plainly to any customer who asks about
recovery — it is better disclosed than discovered.

## 6. Prevention

- **Do not edit `Administrators` membership from the Groups & Permissions screen** while the whole-set
  save is unguarded. The checkbox state *becomes* the membership, and the *"cannot be emptied"* guard
  permits **replacing** the last administrator — which is precisely how the 2026-08-22 incident occurred.
- **Keep a second administrative principal** once `WP-UX5` decides its shape.
- **`KULOKO_ADMIN_PASSWORD` only seeds the first admin.** After bootstrap has run once, use
  `python -m kuloko_api.reset_admin_password` (§0a) — not another deploy.
- **Before any hand check that touches group membership**, note the current members of `Administrators`.
  Ten seconds, and it turns a recovery into a restore.

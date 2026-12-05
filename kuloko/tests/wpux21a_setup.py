"""WP-UX2.1a checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpux21a_setup.py

Creates the run-scoped EPHEMERAL fixtures the honest-signals-round-two
checkpoint (docs/checkpoint_wp_ux2_1a.sh) needs, all Protected B (swept by
wp_teardown, which sweeps every zz-smoke-* account):

  zz-smoke-ux21a-adm-<rid>   ADM — groups.manage (+ query.run so a failed
                             login is distinguishable from a failed slug).
                             The actor for every α line: it calls
                             PUT /api/groups/{id}/permissions against a
                             SYSTEM group (line 1, must be refused) and
                             against the non-system target below (line 2,
                             the positive control, must succeed and write).

  zz-smoke-ux21a-tgt-<rid>   TGT — a NON-SYSTEM group with one known slug
                             (query.run) and no members. Line 2 rewrites its
                             permission set and asserts group_permissions
                             actually changed. Nothing depends on its
                             contents surviving; the checkpoint's EXIT trap
                             removes it.

WHY A DEDICATED TARGET GROUP: line 2 must write for real, and the only
honest way to prove that is to observe rows change. Doing that to any
standing group would mutate live access control as a side effect of a test.
This group exists so the positive control can be destructive without being
dangerous.

The two SYSTEM groups (All Users, Administrators) are NOT created here —
they are seeded and checkpoint_wp_c0.sh requires both to exist. This setup
never touches them; α asserts they are refused, and C0 line 4 re-asserts
they are intact and unmodified.
"""

import asyncio
import os

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ.get("SMOKE_RUN_ID", "local")
PW = "compartment-smoke-password-55"

ADM = f"zz-smoke-ux21a-adm-{RID}"
ADM_GRP = f"zz-smoke-ux21a-admgrp-{RID}"
TGT_GRP = f"zz-smoke-ux21a-tgt-{RID}"

# groups.manage is the slug the /api/groups writers are gated on; query.run
# rides along so the checkpoint can tell "login broke" from "slug missing".
ADM_SLUGS = ["groups.manage", "query.run"]
# The positive control's starting state. Line 2 replaces this set and diffs.
TGT_SLUGS = ["query.run"]


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        # ── ADM account + its group ──────────────────────────────────────
        await conn.execute(
            text(
                "INSERT INTO users (username, display_name, password_hash) "
                "VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                "is_active = true, must_change_password = false, "
                "totp_enabled = false, totp_secret = NULL"
            ),
            {"u": ADM, "h": hash_password(PW)},
        )
        await conn.execute(
            text(
                "INSERT INTO groups (name, description) "
                "VALUES (:g, 'ephemeral WP-UX2.1a honest-signals-2 checkpoint group') "
                "ON CONFLICT (name) DO NOTHING"
            ),
            {"g": ADM_GRP},
        )
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
            ),
            {"g": ADM_GRP, "u": ADM},
        )
        # WP-AC3a (A-11): a group holds a SET of levels (group_levels);
        # group_classifications is frozen and read by nothing. Grant every
        # level at or below the code: the migration's backfill rule, so
        # the access is identical. Was a group_classifications upsert.
        await conn.execute(
            text(
                "DELETE FROM group_levels "
                "WHERE group_id = (SELECT id FROM groups WHERE name = :g)"
            ),
            {"g": ADM_GRP},
        )
        await conn.execute(
            text(
                "INSERT INTO group_levels (group_id, classification_id) "
                "SELECT g.id, c.id FROM groups g, classifications c "
                "WHERE g.name = :g AND c.rank <= "
                "(SELECT rank FROM classifications WHERE code = :code) "
                "ON CONFLICT DO NOTHING"
            ),
            {"g": ADM_GRP, "code": "PROTECTED_B"},
        )
        await conn.execute(
            text(
                "DELETE FROM group_permissions WHERE group_id = "
                "(SELECT id FROM groups WHERE name = :g)"
            ),
            {"g": ADM_GRP},
        )
        await conn.execute(
            text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT id, s FROM groups, unnest(CAST(:slugs AS text[])) s "
                "WHERE name = :g"
            ),
            {"g": ADM_GRP, "slugs": ADM_SLUGS},
        )

        # ── TGT: the non-system positive-control target ───────────────────
        await conn.execute(
            text(
                "INSERT INTO groups (name, description) "
                "VALUES (:g, 'ephemeral WP-UX2.1a positive-control target group') "
                "ON CONFLICT (name) DO NOTHING"
            ),
            {"g": TGT_GRP},
        )
        # WP-AC3a (A-11): a group holds a SET of levels (group_levels);
        # group_classifications is frozen and read by nothing. Grant every
        # level at or below the code: the migration's backfill rule, so
        # the access is identical. Was a group_classifications upsert.
        await conn.execute(
            text(
                "DELETE FROM group_levels "
                "WHERE group_id = (SELECT id FROM groups WHERE name = :g)"
            ),
            {"g": TGT_GRP},
        )
        await conn.execute(
            text(
                "INSERT INTO group_levels (group_id, classification_id) "
                "SELECT g.id, c.id FROM groups g, classifications c "
                "WHERE g.name = :g AND c.rank <= "
                "(SELECT rank FROM classifications WHERE code = :code) "
                "ON CONFLICT DO NOTHING"
            ),
            {"g": TGT_GRP, "code": "PROTECTED_B"},
        )
        await conn.execute(
            text(
                "DELETE FROM group_permissions WHERE group_id = "
                "(SELECT id FROM groups WHERE name = :g)"
            ),
            {"g": TGT_GRP},
        )
        await conn.execute(
            text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT id, s FROM groups, unnest(CAST(:slugs AS text[])) s "
                "WHERE name = :g"
            ),
            {"g": TGT_GRP, "slugs": TGT_SLUGS},
        )

        # Assert the system groups this WP asserts against actually exist —
        # a missing one would make line 1 vacuous (it would 404, not refuse).
        n = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM groups "
                    "WHERE name IN ('All Users', 'Administrators') AND is_system"
                )
            )
        ).scalar_one()
        if n != 2:
            raise SystemExit(
                f"FATAL: expected 2 system groups (All Users, Administrators), found {n}. "
                "checkpoint_wp_c0.sh requires both; line 1 would be vacuous."
            )

    await invalidate_permissions()
    r = get_redis()
    await r.delete(
        f"kuloko:rl:user:{ADM}",
        f"kuloko:lock:user:{ADM}",
        f"kuloko:lockn:user:{ADM}",
    )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"WP-UX2.1a honest-signals-2 checkpoint setup done (rid {RID})")


asyncio.run(main())

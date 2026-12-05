"""WP1a-0 smoke setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wp1a0_clearance_setup.py

Creates run-scoped EPHEMERAL accounts (swept by tests/wp_teardown.py):
  zz-smoke-clrb-<rid>  in group zz-smoke-clrgrp-<rid> whose clearance ceiling
                       is PROTECTED_B (rank 2) — /me must report rank 2
  zz-smoke-clr0-<rid>  All Users only, no ceiling anywhere — /me must report
                       the ladder floor (rank 0, UNCLASSIFIED)
"""

import asyncio
import os

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ.get("SMOKE_RUN_ID", "local")
U_CLRB = f"zz-smoke-clrb-{RID}"
U_CLR0 = f"zz-smoke-clr0-{RID}"
G_CLR = f"zz-smoke-clrgrp-{RID}"
PW = "clearance-smoke-password-55"


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for name in (U_CLRB, U_CLR0):
            await conn.execute(
                text(
                    "INSERT INTO users (username, display_name, password_hash) "
                    "VALUES (:u, :u, :h) "
                    "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                    "is_active = true, must_change_password = false, "
                    "totp_enabled = false, totp_secret = NULL"
                ),
                {"u": name, "h": hash_password(PW)},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_members (group_id, user_id) "
                    "SELECT g.id, u.id FROM groups g, users u "
                    "WHERE g.name = 'All Users' AND u.username = :u "
                    "ON CONFLICT DO NOTHING"
                ),
                {"u": name},
            )
        await conn.execute(
            text(
                "INSERT INTO groups (name, description) "
                "VALUES (:g, 'ephemeral clearance smoke group') "
                "ON CONFLICT (name) DO NOTHING"
            ),
            {"g": G_CLR},
        )
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
            ),
            {"g": G_CLR, "u": U_CLRB},
        )
        # One ceiling per group (PK group_id): upsert the group's ceiling.
        # WP-AC3a (A-11): a group holds a SET of levels (group_levels);
        # group_classifications is frozen and read by nothing. Grant every
        # level at or below the code: the migration's backfill rule, so
        # the access is identical. Was a group_classifications upsert.
        await conn.execute(
            text(
                "DELETE FROM group_levels "
                "WHERE group_id = (SELECT id FROM groups WHERE name = :g)"
            ),
            {"g": G_CLR},
        )
        await conn.execute(
            text(
                "INSERT INTO group_levels (group_id, classification_id) "
                "SELECT g.id, c.id FROM groups g, classifications c "
                "WHERE g.name = :g AND c.rank <= "
                "(SELECT rank FROM classifications WHERE code = 'PROTECTED_B') "
                "ON CONFLICT DO NOTHING"
            ),
            {"g": G_CLR},
        )
    await invalidate_permissions()
    r = get_redis()
    for u in (U_CLRB, U_CLR0):
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print("clearance smoke setup done")


asyncio.run(main())

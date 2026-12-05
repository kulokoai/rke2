"""WP5/WP6 smoke setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wp5_gateway_setup.py

Creates run-scoped EPHEMERAL accounts (swept by tests/wp_teardown.py):
  zz-smoke-gate-<rid>    in group zz-smoke-gategrp-<rid> holding
                         query.run + source.upload + source.view +
                         query.history.view (the gateway/UI smoke user)
  zz-smoke-noperm-<rid>  All Users only — zero permissions (403 tests)
"""

import asyncio
import os

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ.get("SMOKE_RUN_ID", "local")
U_GATE = f"zz-smoke-gate-{RID}"
U_NOPERM = f"zz-smoke-noperm-{RID}"
G_GATE = f"zz-smoke-gategrp-{RID}"
PW = "gateway-smoke-password-55"


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for name in (U_GATE, U_NOPERM):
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
                "VALUES (:g, 'ephemeral smoke group') ON CONFLICT (name) DO NOTHING"
            ),
            {"g": G_GATE},
        )
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
            ),
            {"g": G_GATE, "u": U_GATE},
        )
        await conn.execute(
            text("DELETE FROM group_permissions WHERE group_id = (SELECT id FROM groups WHERE name = :g)"),
            {"g": G_GATE},
        )
        await conn.execute(
            text(
                "INSERT INTO group_permissions (group_id, permission_slug) "
                "SELECT id, s FROM groups, unnest(ARRAY['query.run','source.upload',"
                "'source.view','query.history.view','documents.purge']) s WHERE name = :g"
            ),
            {"g": G_GATE},
        )
    await invalidate_permissions()
    r = get_redis()
    for u in (U_GATE, U_NOPERM):
        await r.delete(f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}")
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print("gateway smoke setup done")


asyncio.run(main())

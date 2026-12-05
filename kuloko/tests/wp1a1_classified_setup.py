"""WP1a-1 smoke setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wp1a1_classified_setup.py

Creates run-scoped EPHEMERAL accounts (swept by tests/wp_teardown.py):
  zz-smoke-cib-<rid>  clearance ceiling PROTECTED_B + source.upload/source.view
                      (the classified-ingest smoke user)
  zz-smoke-cia-<rid>  clearance ceiling PROTECTED_A + source.upload
                      (must NOT be able to classify an upload as B)
"""

import asyncio
import os

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ.get("SMOKE_RUN_ID", "local")
PW = "classified-smoke-password-55"
ACCOUNTS = [
    # (username, group, ceiling code, permission slugs)
    # query.run added in WP1a-2 (A-cannot-see-B retrieval tests);
    # source.view on the A user added in WP1a-3 (download-gate tests —
    # holding the slug must NOT be enough to fetch over-clearance bytes).
    (f"zz-smoke-cib-{RID}", f"zz-smoke-cibgrp-{RID}", "PROTECTED_B",
     ["source.upload", "source.view", "query.run"]),
    (f"zz-smoke-cia-{RID}", f"zz-smoke-ciagrp-{RID}", "PROTECTED_A",
     ["source.upload", "source.view", "query.run"]),
]

# WP1a-3: ephemeral admin (member of Administrators) for the read-only
# clearance-display API checks. Swept by wp_teardown like the rest.
U_ADMIN = f"zz-smoke-ciadm-{RID}"


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for username, group, ceiling, slugs in ACCOUNTS:
            await conn.execute(
                text(
                    "INSERT INTO users (username, display_name, password_hash) "
                    "VALUES (:u, :u, :h) "
                    "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                    "is_active = true, must_change_password = false, "
                    "totp_enabled = false, totp_secret = NULL"
                ),
                {"u": username, "h": hash_password(PW)},
            )
            await conn.execute(
                text(
                    "INSERT INTO groups (name, description) "
                    "VALUES (:g, 'ephemeral classified-ingest smoke group') "
                    "ON CONFLICT (name) DO NOTHING"
                ),
                {"g": group},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_members (group_id, user_id) "
                    "SELECT g.id, u.id FROM groups g, users u "
                    "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
                ),
                {"g": group, "u": username},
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
                {"g": group},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_levels (group_id, classification_id) "
                    "SELECT g.id, c.id FROM groups g, classifications c "
                    "WHERE g.name = :g AND c.rank <= "
                    "(SELECT rank FROM classifications WHERE code = :code) "
                    "ON CONFLICT DO NOTHING"
                ),
                {"g": group, "code": ceiling},
            )
            await conn.execute(
                text(
                    "DELETE FROM group_permissions WHERE group_id = "
                    "(SELECT id FROM groups WHERE name = :g)"
                ),
                {"g": group},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_permissions (group_id, permission_slug) "
                    "SELECT id, s FROM groups, unnest(CAST(:slugs AS text[])) s "
                    "WHERE name = :g"
                ),
                {"g": group, "slugs": slugs},
            )
        await conn.execute(
            text(
                "INSERT INTO users (username, display_name, password_hash) "
                "VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                "is_active = true, must_change_password = false, "
                "totp_enabled = false, totp_secret = NULL"
            ),
            {"u": U_ADMIN, "h": hash_password(PW)},
        )
        for grp in ("All Users", "Administrators"):
            await conn.execute(
                text(
                    "INSERT INTO group_members (group_id, user_id) "
                    "SELECT g.id, u.id FROM groups g, users u "
                    "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
                ),
                {"g": grp, "u": U_ADMIN},
            )
    await invalidate_permissions()
    r = get_redis()
    for username in [u for u, _g, _c, _s in ACCOUNTS] + [U_ADMIN]:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print("classified-ingest smoke setup done")


asyncio.run(main())

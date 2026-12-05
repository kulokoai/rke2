"""WP-C1 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpc1_compartment_setup.py

Creates the two run-scoped EPHEMERAL Protected-B accounts the IA-scenario
hand-checkpoint (docs/checkpoint_wp_c1.sh) needs — same clearance, different
need-to-know (swept by tests/wp_teardown.py):

  zz-smoke-c1inv-<rid>   the INVESTIGATOR — in a dedicated group
                         (zz-smoke-c1invgrp-<rid>) which the checkpoint's
                         SETUP grants the 'ia-case-kestrel' compartment to
  zz-smoke-c1non-<rid>   the same-level NON-member — dedicated group, B
                         ceiling, deliberately NOT granted the compartment

Both hold query.run (ask through the real gated path) + source.view (reach
the direct doc-fetch endpoint, so the 404 the checkpoint expects is the
COMPARTMENT gate answering — not a missing-slug 403). Account idiom:
tests/wp1a1_classified_setup.py.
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
ACCOUNTS = [
    # (username, group, ceiling code, permission slugs)
    (f"zz-smoke-c1inv-{RID}", f"zz-smoke-c1invgrp-{RID}", "PROTECTED_B",
     ["query.run", "source.view"]),
    (f"zz-smoke-c1non-{RID}", f"zz-smoke-c1nongrp-{RID}", "PROTECTED_B",
     ["query.run", "source.view"]),
]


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
                    "VALUES (:g, 'ephemeral WP-C1 compartment-checkpoint group') "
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
    await invalidate_permissions()
    r = get_redis()
    for username, _g, _c, _s in ACCOUNTS:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print("WP-C1 compartment-checkpoint setup done "
          f"(investigator group: zz-smoke-c1invgrp-{RID})")


asyncio.run(main())

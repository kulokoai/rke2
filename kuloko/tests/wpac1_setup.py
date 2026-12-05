"""WP-AC1 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpac1_setup.py

Creates the run-scoped EPHEMERAL accounts the WP-AC1 checkpoint
(docs/checkpoint_wp_ac1.sh) needs. The compartment and the documents are
created LIVE by the checkpoint (the C3/C6/C6.2 idiom); this script only seeds
accounts and groups. The starvation fixture needs no accounts at all: it lives
in tests/wpac1_starvation_probe.py, which the checkpoint runs.

  MGR  zz-smoke-ac1-mgr-<rid>  compartments.manage + documents.compartment +
                               source.upload/view, ceiling PROTECTED_B —
                               creates the compartment, grants it to MEM's
                               group, uploads both fixture documents
  MEM  zz-smoke-ac1-mem-<rid>  query.run + source.view + documents.govern +
                               documents.legalhold, ceiling PROTECTED_B,
                               MEMBER once the checkpoint grants the
                               compartment — the positive control for every
                               refusal line
  NON  zz-smoke-ac1-non-<rid>  the same slugs and ceiling as MEM, never a
                               member — the same-clearance outsider
  LOW  zz-smoke-ac1-low-<rid>  source.view only, ceiling PROTECTED_A — the
                               events feed's clearance line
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

_INSIDER = ["query.run", "source.view", "documents.govern", "documents.legalhold"]
# (username, group, ceiling, slugs)
USERS = [
    (f"zz-smoke-ac1-mgr-{RID}", f"zz-smoke-ac1-mgrgrp-{RID}", "PROTECTED_B",
     ["compartments.manage", "documents.compartment", "source.upload", "source.view"]),
    (f"zz-smoke-ac1-mem-{RID}", f"zz-smoke-ac1-memgrp-{RID}", "PROTECTED_B", _INSIDER),
    (f"zz-smoke-ac1-non-{RID}", f"zz-smoke-ac1-nongrp-{RID}", "PROTECTED_B", _INSIDER),
    (f"zz-smoke-ac1-low-{RID}", f"zz-smoke-ac1-lowgrp-{RID}", "PROTECTED_A",
     ["source.view"]),
]


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for username, group, ceiling, slugs in USERS:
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
                    "VALUES (:g, 'ephemeral WP-AC1 checkpoint group') "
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
    for username, _g, _c, _s in USERS:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"WP-AC1 checkpoint setup done (rid {RID})")


asyncio.run(main())

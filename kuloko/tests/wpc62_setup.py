"""WP-C6.2 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpc62_setup.py

Creates the run-scoped EPHEMERAL accounts the WP-C6.2 checkpoint
(docs/checkpoint_wp_c6_2.sh) needs. Compartments and documents are created
LIVE by the checkpoint itself (the C3/C6/C6.1 idiom) — this script only
seeds accounts and groups.

  GOVLOW  zz-smoke-c62-govlow-<rid>  documents.govern ONLY, ceiling
                                     UNCLASSIFIED, no memberships — the
                                     non-covering holder for the
                                     leak-gated provenance refusals (lines
                                     1/3/5) and the non-covering, low-
                                     privilege viewer for the display-
                                     blackout leak gate (line 10)
  MGR     zz-smoke-c62-mgr-<rid>     compartments.manage + documents.compartment
                                     + documents.govern + documents.purge
                                     + source.upload/view + query.run,
                                     ceiling PROTECTED_C — creates/tags/
                                     deactivates/retires/purges every
                                     fixture compartment/document, and is
                                     the entitled+cleared positive control
                                     for provenance (line 2) once granted
                                     membership in a given compartment
  LHO     zz-smoke-c62-lho-<rid>     documents.legalhold ONLY — applies and
                                     releases holds on dormant/retired-
                                     associated documents (lines 6/7, the
                                     assert-only regression guard for beta)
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

# (username, group, ceiling, slugs)
USERS = [
    (f"zz-smoke-c62-govlow-{RID}", f"zz-smoke-c62-govlowgrp-{RID}", "UNCLASSIFIED",
     ["documents.govern", "query.run", "source.view"]),
    (f"zz-smoke-c62-mgr-{RID}", f"zz-smoke-c62-mgrgrp-{RID}", "PROTECTED_C",
     ["compartments.manage", "documents.compartment", "documents.govern",
      "documents.purge", "source.upload", "source.view", "query.run"]),
    (f"zz-smoke-c62-lho-{RID}", f"zz-smoke-c62-lhogrp-{RID}", "PROTECTED_B",
     ["documents.legalhold"]),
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
                    "VALUES (:g, 'ephemeral WP-C6.2 checkpoint group') "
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
    print(f"WP-C6.2 checkpoint setup done (rid {RID})")


asyncio.run(main())

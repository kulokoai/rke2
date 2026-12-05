"""WP-W1 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpw1_setup.py

Creates the run-scoped EPHEMERAL accounts the WP-W1 workflow-authoring
checkpoint (docs/checkpoint_wp_w1.sh) needs, against the STANDING
ia-case-kestrel fixture compartment (asserted present, never created here).
All Protected B; swept by wp_teardown. Their workflows are deleted by the
checkpoint itself (owner-scoped API deletes) and by teardown's user CASCADE
being SET NULL — the checkpoint's EXIT trap also sweeps zz-smoke-w1 rows.

  zz-smoke-w1auth-<rid>   AUTHOR      agent.create + documents.compartment;
                          kestrel MEMBER via its group — so kestrel is in
                          the C2-β assignable set (and heron is NOT)
  zz-smoke-w1other-<rid>  OTHER       agent.create only, NO compartment
                          coverage — the owner-scoping / no-leak probe
  zz-smoke-w1non-<rid>    NON-HOLDER  query.run only — the 403 case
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
COMP_KEY = "ia-case-kestrel"

ACCOUNTS = [
    # (username, group, slugs, member-of-kestrel)
    (f"zz-smoke-w1auth-{RID}", f"zz-smoke-w1authgrp-{RID}",
     ["agent.create", "documents.compartment"], True),
    (f"zz-smoke-w1other-{RID}", f"zz-smoke-w1othergrp-{RID}",
     ["agent.create"], False),
    (f"zz-smoke-w1non-{RID}", f"zz-smoke-w1nongrp-{RID}",
     ["query.run"], False),
]
CEILING = "PROTECTED_B"


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        comp = (
            await conn.execute(
                text("SELECT id FROM compartments WHERE key = :k AND active"),
                {"k": COMP_KEY},
            )
        ).first()
        assert comp, (
            f"standing fixture compartment '{COMP_KEY}' missing/inactive — "
            "run the WP-C1 fixture setup first")

        for username, group, slugs, member in ACCOUNTS:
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
                    "VALUES (:g, 'ephemeral WP-W1 workflow-checkpoint group') "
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
                {"g": group, "code": CEILING},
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
            if member:
                await conn.execute(
                    text(
                        "INSERT INTO group_compartments (group_id, compartment_id) "
                        "SELECT g.id, :c FROM groups g "
                        "WHERE g.name = :g ON CONFLICT DO NOTHING"
                    ),
                    {"g": group, "c": str(comp[0])},
                )

    await invalidate_permissions()
    r = get_redis()
    for username, _g, _s, _m in ACCOUNTS:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"WP-W1 workflow-checkpoint setup done (rid {RID})")


asyncio.run(main())

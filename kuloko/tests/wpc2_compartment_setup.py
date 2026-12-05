"""WP-C2 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpc2_compartment_setup.py

Creates the four run-scoped EPHEMERAL accounts the WP-C2 tagging checkpoint
(docs/checkpoint_wp_c2.sh) needs, all Protected B (swept by wp_teardown):

  zz-smoke-c2tag-<rid>  TAGGER  — documents.compartment, NOT manage; MEMBER
                        of ia-case-kestrel (via its group) so the compartment
                        is assignable under C2-beta; can upload (step 9)
  zz-smoke-c2mgr-<rid>  MANAGER — documents.compartment + compartments.manage
                        (sees ALL active compartments in the picker); NOT a
                        member of anything; can upload (selector click-through)
  zz-smoke-c2mem-<rid>  MEMBER  — query.run only + kestrel membership (reads
                        the tagged doc through C1 enforcement)
  zz-smoke-c2non-<rid>  NON-MEMBER / NON-HOLDER — query.run + upload, NO
                        documents.compartment (the 403 case and the D8
                        uncompartmented-upload case)

Also ensures the SECOND standing fixture compartment 'ia-case-heron' exists
(active, no members, no documents): the C2-beta check is only meaningful if
there is a compartment the tagger is NOT in — the tagger's picker must show
kestrel and never heron; the manager's shows both.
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
    # (username, group, ceiling, slugs, member-of-kestrel)
    (f"zz-smoke-c2tag-{RID}", f"zz-smoke-c2taggrp-{RID}", "PROTECTED_B",
     ["documents.compartment", "source.upload", "source.view", "query.run"], True),
    (f"zz-smoke-c2mgr-{RID}", f"zz-smoke-c2mgrgrp-{RID}", "PROTECTED_B",
     ["documents.compartment", "compartments.manage", "source.upload",
      "source.view"], False),
    (f"zz-smoke-c2mem-{RID}", f"zz-smoke-c2memgrp-{RID}", "PROTECTED_B",
     ["query.run", "source.view"], True),
    (f"zz-smoke-c2non-{RID}", f"zz-smoke-c2nongrp-{RID}", "PROTECTED_B",
     ["query.run", "source.upload", "source.view"], False),
]


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for username, group, ceiling, slugs, member in ACCOUNTS:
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
                    "VALUES (:g, 'ephemeral WP-C2 tagging-checkpoint group') "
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
            if member:
                await conn.execute(
                    text(
                        "INSERT INTO group_compartments (group_id, compartment_id) "
                        "SELECT g.id, c.id FROM groups g, compartments c "
                        "WHERE g.name = :g AND c.key = :k ON CONFLICT DO NOTHING"
                    ),
                    {"g": group, "k": COMP_KEY},
                )
        # Second standing fixture compartment (see module docstring).
        await conn.execute(
            text(
                "INSERT INTO compartments (key, label, active) "
                "VALUES ('ia-case-heron', 'IA Case — Heron', true) "
                "ON CONFLICT (key) DO NOTHING"
            )
        )
    await invalidate_permissions()
    r = get_redis()
    for username, _g, _c, _s, _m in ACCOUNTS:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"WP-C2 tagging-checkpoint setup done (rid {RID})")


asyncio.run(main())

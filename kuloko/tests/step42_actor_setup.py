"""W1 step-42 fixture — the two EPHEMERAL accounts, run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/step42_actor_setup.py

Creates two run-scoped accounts, both swept by wp_teardown (every zz-smoke-*):

  zz-smoke-step42-adm-<rid>     ACTOR — groups.manage + compartments.manage
                                (+ query.run so a failed login is
                                distinguishable from a missing slug). It makes
                                the two grants THROUGH THE API, so both land in
                                audit_log. groups.manage is admin_only, so the
                                API refuses to grant it: seeding this group's
                                permission set is the one step that has to be
                                SQL. The grants themselves are not.

  zz-smoke-step42-shadow-<rid>  SHADOW ALBA — placed in exactly Alba's three
                                groups (All Users, Class Two Outside,
                                Classification 1) and nothing else, so it
                                inherits her permissions, her clearance and her
                                compartment coverage identically. It exists so
                                GET /api/compartments can be verified over real
                                HTTPS through the real dependency chain without
                                anyone's standing credential. The definitive
                                statement about Alba herself is made in-process
                                against her own user_id; this account proves the
                                endpoint, not just the query.

WHY A SHADOW RATHER THAN ALBA: Alba is a standing hand-check account. Resetting
her password to script a login would mutate the account the sheet depends on.
The shadow is identical where it matters (same groups => same
assignable_compartments result) and disposable.

This script creates NO compartment grant and NO permission grant on any standing
group. Class Two Outside is changed only by the audited API calls in
tests/step42_picker_fixture.sh.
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

ADM = f"zz-smoke-step42-adm-{RID}"
ADM_GRP = f"zz-smoke-step42-admgrp-{RID}"
SHADOW = f"zz-smoke-step42-shadow-{RID}"

ADM_SLUGS = ["groups.manage", "compartments.manage", "query.run"]
# Alba's groups, verbatim. If this list ever drifts from her real membership the
# shadow stops being a shadow, so the script asserts it below.
ALBA_GROUPS = ["All Users", "Class Two Outside", "Classification 1"]


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        # ── ACTOR account + its own group ────────────────────────────────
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
                "VALUES (:g, 'ephemeral W1 step-42 fixture actor group') "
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

        # ── SHADOW ALBA ───────────────────────────────────────────────────
        # Assert Alba's membership is what we think BEFORE mirroring it: a
        # shadow built from a stale list would verify the wrong actor and the
        # step-42 check would be vacuous a second time.
        real = [
            r[0]
            for r in (
                await conn.execute(
                    text(
                        "SELECT g.name FROM users u "
                        "JOIN group_members gm ON gm.user_id = u.id "
                        "JOIN groups g ON g.id = gm.group_id "
                        "WHERE lower(u.username) = 'alba' ORDER BY g.name"
                    )
                )
            ).all()
        ]
        if real != sorted(ALBA_GROUPS):
            raise SystemExit(
                f"FATAL: Alba's groups are {real}, expected {sorted(ALBA_GROUPS)}. "
                "The shadow would not mirror her — fix the list or the fixture."
            )

        await conn.execute(
            text(
                "INSERT INTO users (username, display_name, password_hash) "
                "VALUES (:u, :u, :h) "
                "ON CONFLICT (username) DO UPDATE SET password_hash = :h, "
                "is_active = true, must_change_password = false, "
                "totp_enabled = false, totp_secret = NULL"
            ),
            {"u": SHADOW, "h": hash_password(PW)},
        )
        # Exactly Alba's groups, and nothing else — remove any residue first so
        # a re-run cannot leave the shadow over-privileged.
        await conn.execute(
            text(
                "DELETE FROM group_members WHERE user_id = "
                "(SELECT id FROM users WHERE username = :u)"
            ),
            {"u": SHADOW},
        )
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = ANY(CAST(:gs AS text[])) AND u.username = :u "
                "ON CONFLICT DO NOTHING"
            ),
            {"gs": ALBA_GROUPS, "u": SHADOW},
        )

        # The two compartments the check turns on must both be ACTIVE. A
        # dormant kestrel would be hidden by the lifecycle filter rather than
        # the no-oracle rule — which is exactly how step 42 passed vacuously
        # the first time.
        states = dict(
            (
                await conn.execute(
                    text(
                        "SELECT key, active FROM compartments "
                        "WHERE key IN ('ia-case-heron', 'ia-case-kestrel')"
                    )
                )
            ).all()
        )
        for key in ("ia-case-heron", "ia-case-kestrel"):
            if states.get(key) is not True:
                raise SystemExit(
                    f"FATAL: compartment {key} is {states.get(key, 'MISSING')!r}, "
                    "expected active=True. Step 42 would be vacuous again."
                )

    await invalidate_permissions()
    r = get_redis()
    for u in (ADM, SHADOW):
        await r.delete(
            f"kuloko:rl:user:{u}", f"kuloko:lock:user:{u}", f"kuloko:lockn:user:{u}"
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"W1 step-42 fixture actors ready (rid {RID}): {ADM}, {SHADOW}")


asyncio.run(main())

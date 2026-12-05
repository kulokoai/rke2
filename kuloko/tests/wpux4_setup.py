"""WP-UX4 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpux4_setup.py

Creates the run-scoped EPHEMERAL fixtures the Groups & Permissions checkpoint
(docs/checkpoint_wp_ux4.sh) needs, all swept by wp_teardown (the zz-smoke-
prefix is the sweeper's contract):

  zz-smoke-ux4-adm-<rid>     ADM — groups.manage + query.run, ceiling
                             PROTECTED_B. The actor for every line: it reads
                             GET /api/groups (now carrying permission_catalog
                             and each group's compartments) and drives the
                             permission and member writers.

  zz-smoke-ux4-tgt-<rid>     TGT — a NON-SYSTEM group starting with exactly
                             one slug (query.run). Lines 3 and 4 grant and
                             revoke against it and diff group_permissions, so
                             it must be disposable: doing that to a standing
                             group would mutate live access control as a side
                             effect of a test.

  zz-smoke-ux4-agoff-<rid>   A DISABLED agent that IS a member of TGT.
  zz-smoke-ux4-agon-<rid>    An ENABLED agent, NOT a member of TGT.

WHY THE TWO AGENTS EXIST, AND WHY THE DISABLED ONE IS PRE-JOINED — this is
acceptance line 5, the trap:

  PUT /api/groups/{id}/members has WHOLE-SET semantics for agents (WP-A1):
  an absent agent_ids means "leave agents alone", a populated one means "make
  the agent set exactly this". UX4-delta hides disabled agents from the
  picker. If that filtering ever reaches agentMemberIds rather than only the
  rendered roster, then the next save that touches ANY agent sends a whole set
  with the hidden member missing — silently evicting it, reporting success,
  and reintroducing the exact defect WP-A1 fixed (`checkpoint-desk` dropped
  from Administrators) through the UI instead of the API.

  Measured at d618cba: all 7 disabled agents on this box hold ZERO group
  memberships, so the condition does not occur naturally and a test that
  merely looked would pass vacuously. This setup CREATES it: agoff is
  disabled AND joined to TGT. agon is enabled and unjoined, so the checkpoint
  can make a real agent change (ticking agon) and prove agoff survived it.

Also grants TGT a compartment (the standing ia-case-kestrel fixture) so
UX4-epsilon's read-only panel has something to render and line 7 is not
vacuous. The grant is on the EPHEMERAL group, so no standing access changes.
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

ADM = f"zz-smoke-ux4-adm-{RID}"
ADM_GRP = f"zz-smoke-ux4-admgrp-{RID}"
TGT_GRP = f"zz-smoke-ux4-tgt-{RID}"
AG_OFF = f"zz-smoke-ux4-agoff-{RID}"
AG_ON = f"zz-smoke-ux4-agon-{RID}"

ADM_SLUGS = ["groups.manage", "query.run"]
TGT_SLUGS = ["query.run"]          # line 4's positive control starts from this
CEILING = "PROTECTED_B"
COMP_KEY = "ia-case-kestrel"       # standing C-series fixture compartment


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
        for grp, desc in (
            (ADM_GRP, "ephemeral WP-UX4 checkpoint admin group"),
            (TGT_GRP, "ephemeral WP-UX4 permission-write target group"),
        ):
            await conn.execute(
                text(
                    "INSERT INTO groups (name, description) VALUES (:g, :d) "
                    "ON CONFLICT (name) DO NOTHING"
                ),
                {"g": grp, "d": desc},
            )
        await conn.execute(
            text(
                "INSERT INTO group_members (group_id, user_id) "
                "SELECT g.id, u.id FROM groups g, users u "
                "WHERE g.name = :g AND u.username = :u ON CONFLICT DO NOTHING"
            ),
            {"g": ADM_GRP, "u": ADM},
        )
        for grp in (ADM_GRP, TGT_GRP):
            # WP-AC3a (A-11): a group holds a SET of levels (group_levels);
            # group_classifications is frozen and read by nothing. Grant every
            # level at or below the code: the migration's backfill rule, so
            # the access is identical. Was a group_classifications upsert.
            await conn.execute(
                text(
                    "DELETE FROM group_levels "
                    "WHERE group_id = (SELECT id FROM groups WHERE name = :g)"
                ),
                {"g": grp},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_levels (group_id, classification_id) "
                    "SELECT g.id, c.id FROM groups g, classifications c "
                    "WHERE g.name = :g AND c.rank <= "
                    "(SELECT rank FROM classifications WHERE code = :code) "
                    "ON CONFLICT DO NOTHING"
                ),
                {"g": grp, "code": CEILING},
            )
        for grp, slugs in ((ADM_GRP, ADM_SLUGS), (TGT_GRP, TGT_SLUGS)):
            await conn.execute(
                text(
                    "DELETE FROM group_permissions WHERE group_id = "
                    "(SELECT id FROM groups WHERE name = :g)"
                ),
                {"g": grp},
            )
            await conn.execute(
                text(
                    "INSERT INTO group_permissions (group_id, permission_slug) "
                    "SELECT id, s FROM groups, unnest(CAST(:slugs AS text[])) s "
                    "WHERE name = :g"
                ),
                {"g": grp, "slugs": slugs},
            )

        # ── The two agents. agoff is DISABLED; agon is ENABLED. ───────────
        for name, enabled in ((AG_OFF, False), (AG_ON, True)):
            await conn.execute(
                text(
                    "INSERT INTO agents (name, description, clearance_id, enabled) "
                    "SELECT :n, 'ephemeral WP-UX4 checkpoint agent', c.id, :e "
                    "FROM classifications c WHERE c.code = :code "
                    "ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, "
                    "clearance_id = EXCLUDED.clearance_id"
                ),
                {"n": name, "e": enabled, "code": CEILING},
            )
            # WP-AC3a (A-11, γ): an agent holds a SET of levels (agent_levels);
            # an agent with none holds only the lowest level. Grant every level at
            # or below its clearance_id: the migration's backfill rule, so the
            # agent's access is identical.
            await conn.execute(
                text(
                    "DELETE FROM agent_levels "
                    "WHERE agent_id = (SELECT id FROM agents WHERE name = :n)"
                ),
                {"n": name},
            )
            await conn.execute(
                text(
                    "INSERT INTO agent_levels (agent_id, classification_id) "
                    "SELECT a.id, c.id FROM agents a "
                    "JOIN classifications ac ON ac.id = a.clearance_id "
                    "JOIN classifications c ON c.rank <= ac.rank "
                    "WHERE a.name = :n ON CONFLICT DO NOTHING"
                ),
                {"n": name},
            )
        # THE TRAP CONDITION: the disabled agent is already a member of TGT.
        await conn.execute(
            text(
                "INSERT INTO agent_group_members (group_id, agent_id) "
                "SELECT g.id, a.id FROM groups g, agents a "
                "WHERE g.name = :g AND a.name = :a ON CONFLICT DO NOTHING"
            ),
            {"g": TGT_GRP, "a": AG_OFF},
        )
        # ...and the enabled one is deliberately NOT a member, so the
        # checkpoint has a real agent change available to make.
        await conn.execute(
            text(
                "DELETE FROM agent_group_members WHERE group_id = "
                "(SELECT id FROM groups WHERE name = :g) AND agent_id = "
                "(SELECT id FROM agents WHERE name = :a)"
            ),
            {"g": TGT_GRP, "a": AG_ON},
        )

        # ── epsilon's subject: a compartment grant on the ephemeral group ──
        await conn.execute(
            text(
                "INSERT INTO compartments (key, label, active) "
                "VALUES (:k, 'IA Case — Kestrel', true) "
                "ON CONFLICT (key) DO NOTHING"
            ),
            {"k": COMP_KEY},
        )
        await conn.execute(
            text(
                "INSERT INTO group_compartments (group_id, compartment_id) "
                "SELECT g.id, c.id FROM groups g, compartments c "
                "WHERE g.name = :g AND c.key = :k ON CONFLICT DO NOTHING"
            ),
            {"g": TGT_GRP, "k": COMP_KEY},
        )

        # Non-vacuity guards: every one of these makes a line meaningless if
        # it is not true, and each has been wrong at least once in this repo.
        n_seeded = (
            await conn.execute(text("SELECT count(*) FROM permissions"))
        ).scalar_one()
        if n_seeded < 23:
            raise SystemExit(
                f"FATAL: only {n_seeded} rows in permissions. UX4 exists because the UI "
                "rendered 22 of 29; with a short catalog lines 1-3 prove nothing."
            )
        joined = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM agent_group_members agm "
                    "JOIN agents a ON a.id = agm.agent_id "
                    "JOIN groups g ON g.id = agm.group_id "
                    "WHERE g.name = :g AND a.name = :a AND a.enabled = false"
                ),
                {"g": TGT_GRP, "a": AG_OFF},
            )
        ).scalar_one()
        if joined != 1:
            raise SystemExit(
                "FATAL: the disabled agent is not a member of the target group. "
                "Acceptance line 5 (delta's trap) would pass vacuously."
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
    print(f"WP-UX4 Groups & Permissions checkpoint setup done (rid {RID})")


asyncio.run(main())

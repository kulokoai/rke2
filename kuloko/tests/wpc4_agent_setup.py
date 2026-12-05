"""WP-C4 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpc4_agent_setup.py

Creates the run-scoped EPHEMERAL principals the WP-C4 agent-intersection
checkpoint (docs/checkpoint_wp_c4.sh) needs, against the STANDING
ia-case-kestrel fixture (compartment + ingested IA_Case_Kestrel_Brief.txt —
asserted present, never created here). All Protected B; zz-smoke users are
swept by wp_teardown; the checkpoint deletes the fixture agents' runs.

  zz-smoke-c4mem-<rid>   INVOKER-MEMBER      agent.run + query.run; kestrel
                         member via own group (covers X)
  zz-smoke-c4non-<rid>   INVOKER-NON-MEMBER  agent.run + query.run; NO
                         compartment coverage
  zz-smoke-c4mgr-<rid>   MANAGER             compartments.manage (grant/
                         revoke) + groups.manage (agent membership PUT)

  zz-smoke-c4ag-granted-<rid>  AGENT, ceiling PROTECTED_B, member of the
                         agent group below, which is GRANTED kestrel
  zz-smoke-c4ag-plain-<rid>    AGENT, ceiling PROTECTED_B, NO group, NO
                         compartment grant

  zz-smoke-c4aggrp-<rid> the granted agent's group; holds the kestrel
                         group_compartments row. Carries NO permissions and
                         NO ceiling — proves agent group membership feeds
                         compartment resolution ONLY.

Agent bounds are pinned tight (1 sub-question / 1 retrieval) so each
checkpoint run is one plan + one gather + one synthesis — fast and
deterministic enough for the canary probe the C1 checkpoint already uses.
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
CEILING = "PROTECTED_B"

USERS = [
    # (username, group, slugs, member-of-kestrel)
    (f"zz-smoke-c4mem-{RID}", f"zz-smoke-c4memgrp-{RID}",
     ["agent.run", "query.run", "source.view"], True),
    (f"zz-smoke-c4non-{RID}", f"zz-smoke-c4nongrp-{RID}",
     ["agent.run", "query.run", "source.view"], False),
    (f"zz-smoke-c4mgr-{RID}", f"zz-smoke-c4mgrgrp-{RID}",
     ["compartments.manage", "groups.manage"], False),
]

AGENTS = [
    # (name, in-agent-group)
    (f"zz-smoke-c4ag-granted-{RID}", True),
    (f"zz-smoke-c4ag-plain-{RID}", False),
]
AGENT_GROUP = f"zz-smoke-c4aggrp-{RID}"
BOUNDS = '{"max_sub_questions": 1, "max_retrievals": 1, "max_minutes": 5}'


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
        tagged = (
            await conn.execute(
                text(
                    "SELECT 1 FROM document_labels "  # WP-AC4a: was document_compartments (frozen)
                    "WHERE document_name = 'IA_Case_Kestrel_Brief.txt' "
                    "AND compartment_id = :c"
                ),
                {"c": str(comp[0])},
            )
        ).first()
        assert tagged, (
            "IA_Case_Kestrel_Brief.txt is not tagged into ia-case-kestrel — "
            "restore the standing fixture before running the checkpoint")

        for username, group, slugs, member in USERS:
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
                    "VALUES (:g, 'ephemeral WP-C4 agent-checkpoint group') "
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

        # ── Agent principals (ceiling PROTECTED_B, tight bounds) ────────────
        for name, _in_group in AGENTS:
            await conn.execute(
                text(
                    "INSERT INTO agents (name, description, clearance_id, bounds) "
                    "SELECT :n, 'ephemeral WP-C4 checkpoint agent', c.id, "
                    "CAST(:b AS jsonb) FROM classifications c WHERE c.code = :code "
                    "ON CONFLICT (name) DO UPDATE SET enabled = true, "
                    "bounds = EXCLUDED.bounds, "
                    "clearance_id = EXCLUDED.clearance_id, model_tag = NULL"
                ),
                {"n": name, "b": BOUNDS, "code": CEILING},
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

        # ── The granted agent's group: kestrel grant + agent membership.
        # NO permissions, NO ceiling row — compartment resolution only.
        await conn.execute(
            text(
                "INSERT INTO groups (name, description) "
                "VALUES (:g, 'ephemeral WP-C4 agent compartment group') "
                "ON CONFLICT (name) DO NOTHING"
            ),
            {"g": AGENT_GROUP},
        )
        await conn.execute(
            text(
                "INSERT INTO group_compartments (group_id, compartment_id) "
                "SELECT g.id, :c FROM groups g WHERE g.name = :g "
                "ON CONFLICT DO NOTHING"
            ),
            {"g": AGENT_GROUP, "c": str(comp[0])},
        )
        for name, in_group in AGENTS:
            if in_group:
                await conn.execute(
                    text(
                        "INSERT INTO agent_group_members (group_id, agent_id) "
                        "SELECT g.id, a.id FROM groups g, agents a "
                        "WHERE g.name = :g AND a.name = :n "
                        "ON CONFLICT DO NOTHING"
                    ),
                    {"g": AGENT_GROUP, "n": name},
                )

    await invalidate_permissions()
    r = get_redis()
    for username, _g, _s, _m in USERS:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print(f"WP-C4 agent-checkpoint setup done (rid {RID})")


asyncio.run(main())

"""WP-C6.1 checkpoint setup — run inside kuloko-api:

    docker exec -i -e SMOKE_RUN_ID=... kuloko-api python - < tests/wpc61_setup.py

Creates the run-scoped EPHEMERAL principals the WP-C6.1 remediation
checkpoint (docs/checkpoint_wp_c6_1.sh) needs. Compartments, documents, and
agent runs are created LIVE by the checkpoint itself (the C3/C6 idiom) —
this script only seeds accounts, groups, and the one fixture agent the
brief-sweep re-key tests (acceptance lines 6-8) need.

  GOVLOW  zz-smoke-c61-govlow-<rid>  documents.govern ONLY, ceiling
                                     UNCLASSIFIED, no memberships — the
                                     non-entitled/below-clearance holder
                                     for the leak-gated lines 1/2/5
  GOVHI   zz-smoke-c61-govhi-<rid>   documents.govern + documents.compartment
                                     + compartments.manage + documents.purge,
                                     ceiling PROTECTED_C — the entitled,
                                     cleared holder for the positive
                                     controls (lines 3/4), and manages the
                                     fixture compartments (creates, grants,
                                     purges) since this is the only
                                     compartment-related account C6.1 needs
  INV     zz-smoke-c61-inv-<rid>     agent.run + query.run + source.upload
                                     + compartments.manage + documents.compartment
                                     + documents.legalhold — triggers the
                                     fixture agent's runs (lines 6-9),
                                     uploads/tags DOC_BULK, and performs the
                                     compartment-bulk hold/release that
                                     exercises the re-keyed sweep

  AGENT   zz-smoke-c61-agent-<rid>   ceiling PROTECTED_B, bounds pinned to 1
                                     sub-question/1 retrieval (fast,
                                     deterministic), member of AGGRP below
  AGGRP   zz-smoke-c61-aggrp-<rid>   the agent's group — carries NO
                                     permissions and NO ceiling (the C4/C6
                                     idiom: agent group membership feeds
                                     compartment resolution only)

Three real agent runs happen during the checkpoint (revoked-grant, still-
granted, and empty-set cases) — each ~30-90s; expect the compartment-bulk
sections to take a few minutes total.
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
    (f"zz-smoke-c61-govlow-{RID}", f"zz-smoke-c61-govlowgrp-{RID}", "UNCLASSIFIED",
     ["documents.govern", "source.upload", "source.view"]),
    (f"zz-smoke-c61-govhi-{RID}", f"zz-smoke-c61-govhigrp-{RID}", "PROTECTED_C",
     ["documents.govern", "documents.compartment", "compartments.manage",
      "documents.purge", "source.upload", "source.view"]),
    (f"zz-smoke-c61-inv-{RID}", f"zz-smoke-c61-invgrp-{RID}", "PROTECTED_B",
     ["agent.run", "query.run", "source.upload", "source.view",
      "compartments.manage", "documents.compartment", "documents.legalhold"]),
]

AGENT = f"zz-smoke-c61-agent-{RID}"
AGENT_GROUP = f"zz-smoke-c61-aggrp-{RID}"
BOUNDS = '{"max_sub_questions": 1, "max_retrievals": 1, "max_minutes": 5}'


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
                    "VALUES (:g, 'ephemeral WP-C6.1 remediation checkpoint group') "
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

        b_row = (
            await conn.execute(
                text("SELECT id FROM classifications WHERE code = 'PROTECTED_B'")
            )
        ).first()
        await conn.execute(
            text(
                "INSERT INTO agents (name, description, clearance_id, bounds) "
                "VALUES (:n, 'ephemeral WP-C6.1 checkpoint agent', :cid, "
                "CAST(:b AS jsonb)) "
                "ON CONFLICT (name) DO UPDATE SET clearance_id = EXCLUDED.clearance_id, "
                "bounds = EXCLUDED.bounds, enabled = true"
            ),
            {"n": AGENT, "cid": str(b_row[0]), "b": BOUNDS},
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
            {"n": AGENT},
        )
        await conn.execute(
            text(
                "INSERT INTO agent_levels (agent_id, classification_id) "
                "SELECT a.id, c.id FROM agents a "
                "JOIN classifications ac ON ac.id = a.clearance_id "
                "JOIN classifications c ON c.rank <= ac.rank "
                "WHERE a.name = :n ON CONFLICT DO NOTHING"
            ),
            {"n": AGENT},
        )
        await conn.execute(
            text(
                "INSERT INTO groups (name, description) "
                "VALUES (:g, 'ephemeral WP-C6.1 agent group — no perms/ceiling') "
                "ON CONFLICT (name) DO NOTHING"
            ),
            {"g": AGENT_GROUP},
        )
        await conn.execute(
            text(
                "INSERT INTO agent_group_members (group_id, agent_id) "
                "SELECT g.id, a.id FROM groups g, agents a "
                "WHERE g.name = :g AND a.name = :a ON CONFLICT DO NOTHING"
            ),
            {"g": AGENT_GROUP, "a": AGENT},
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
    print(f"WP-C6.1 remediation checkpoint setup done (rid {RID})")


asyncio.run(main())

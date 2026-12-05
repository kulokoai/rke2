"""Retrieval-eval account setup — run inside kuloko-api:

    docker exec -i -e EVAL_RUN_ID=... kuloko-api python - < tests/retrieval-eval/eval_setup.py

Creates run-scoped EPHEMERAL query-only accounts, one per clearance rung the
golden question set runs at (swept by tests/wp_teardown.py — the zz-smoke-
prefix is the sweeper's contract):

  zz-smoke-eval-u-<rid>   ceiling UNCLASSIFIED
  zz-smoke-eval-a-<rid>   ceiling PROTECTED_A
  zz-smoke-eval-b-<rid>   ceiling PROTECTED_B
  zz-smoke-eval-bm-<rid>  ceiling PROTECTED_B + MEMBER of the 'ia-case-kestrel'
                          compartment (WP-C1 — the IA-scenario investigator;
                          plain -b- is the same-clearance NON-member)

Each account gets ONLY query.run — the eval harness is read-only by design
(no upload, no purge, no admin). Same account-creation idiom as
tests/wp1a1_classified_setup.py.

WP-C1 compartment fixture (idempotent): ensures the 'ia-case-kestrel'
compartment exists and that the permanent fixture document
IA_Case_Kestrel_Brief.txt (ingested at Protected B; see questions.yaml) is
tagged into it, then grants the compartment to the bm account's group. The
compartment row and document tag PERSIST between runs (they are the standing
fixture, like the expired-procedures doc); the membership grant lives on the
run-scoped group and is swept with it by wp_teardown.
"""

import asyncio
import os

from sqlalchemy import text

from kuloko_api.db import get_engine
from kuloko_api.rbac import invalidate_permissions
from kuloko_api.redis_client import get_redis
from kuloko_api.security import hash_password

RID = os.environ.get("EVAL_RUN_ID", "local")
PW = "retrieval-eval-password-55"
ACCOUNTS = [
    # (username, group, ceiling code)
    (f"zz-smoke-eval-u-{RID}", f"zz-smoke-evalgrp-u-{RID}", "UNCLASSIFIED"),
    (f"zz-smoke-eval-a-{RID}", f"zz-smoke-evalgrp-a-{RID}", "PROTECTED_A"),
    (f"zz-smoke-eval-b-{RID}", f"zz-smoke-evalgrp-b-{RID}", "PROTECTED_B"),
    (f"zz-smoke-eval-bm-{RID}", f"zz-smoke-evalgrp-bm-{RID}", "PROTECTED_B"),
]
SLUGS = ["query.run"]

# WP-C1 standing compartment fixture (key, label, tagged fixture document).
COMP_KEY = "ia-case-kestrel"
COMP_LABEL = "IA Case — Kestrel"
COMP_DOC = "IA_Case_Kestrel_Brief.txt"
MEMBER_GROUP = f"zz-smoke-evalgrp-bm-{RID}"


async def main():
    eng = get_engine()
    async with eng.begin() as conn:
        for username, group, ceiling in ACCOUNTS:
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
                    "VALUES (:g, 'ephemeral retrieval-eval group') "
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
                {"g": group, "slugs": SLUGS},
            )
        # WP-C1: compartment fixture + the bm membership grant. created_by /
        # granted_by / tagged_by stay NULL — harness provisioning, not a
        # person; the columns are SET NULL on account deletion anyway.
        await conn.execute(
            text(
                "INSERT INTO compartments (key, label, active) "
                "VALUES (:k, :l, true) ON CONFLICT (key) DO NOTHING"
            ),
            {"k": COMP_KEY, "l": COMP_LABEL},
        )
        # WP-AC4a: the tag is a document_labels row (document_compartments is
        # frozen — this runs as the app role, which lost INSERT/UPDATE there).
        # Same end state as the old upsert: COMP_DOC carries exactly COMP_KEY.
        await conn.execute(
            text(
                "DELETE FROM document_labels WHERE document_name = :d "
                "AND compartment_id <> (SELECT id FROM compartments WHERE key = :k)"
            ),
            {"d": COMP_DOC, "k": COMP_KEY},
        )
        await conn.execute(
            text(
                "INSERT INTO document_labels (document_name, compartment_id) "
                "SELECT :d, c.id FROM compartments c WHERE c.key = :k "
                "ON CONFLICT DO NOTHING"
            ),
            {"d": COMP_DOC, "k": COMP_KEY},
        )
        await conn.execute(
            text(
                "INSERT INTO group_compartments (group_id, compartment_id) "
                "SELECT g.id, c.id FROM groups g, compartments c "
                "WHERE g.name = :g AND c.key = :k ON CONFLICT DO NOTHING"
            ),
            {"g": MEMBER_GROUP, "k": COMP_KEY},
        )
    await invalidate_permissions()
    r = get_redis()
    for username, _g, _c in ACCOUNTS:
        await r.delete(
            f"kuloko:rl:user:{username}",
            f"kuloko:lock:user:{username}",
            f"kuloko:lockn:user:{username}",
        )
    async for key in r.scan_iter("kuloko:rl:ip:*"):
        await r.delete(key)
    async for key in r.scan_iter("kuloko:lock:ip:*"):
        await r.delete(key)
    print("retrieval-eval setup done")


asyncio.run(main())

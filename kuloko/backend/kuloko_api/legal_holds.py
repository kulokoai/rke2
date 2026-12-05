"""WP-C6 (C6-delta, revised by §3a) — legal/evidentiary hold lookups.

PURE APPEND-ONLY EVENT LOG (not an object with a mutable release column):
every row is one event, 'applied' or 'released'. An artifact is currently
held iff its MOST RECENT event row (by occurred_at, id as tiebreak) is
'applied'. Releasing therefore INSERTS a new 'released' row — it never
touches the row that opened the hold — which is what lets kuloko_api's
grant be SELECT, INSERT ONLY (no UPDATE, no DELETE — the strict audit_log
idiom, checked in SQL by acceptance line 9). A later re-apply after a
release is simply another 'applied' row; the full history (every apply and
release, who, when, why) is always there for attestation, never destroyed.

Artifact-typed from the outset (§3a: the governing distinction is that
Kuloko HOLDS copies of source documents but CREATES agent briefs — the
derivative work exists nowhere else, so protection is weighted toward it):

    artifact_type='document'    artifact_id = the PARENT document name
                                 (governance.parent_of — split pages
                                 inherit the parent's hold, the same
                                 inheritance compartment tags and
                                 governance already use)
    artifact_type='agent_brief' artifact_id = str(agent_runs.id) (the
                                 run id; agent_run_briefs.run_id is its PK)

This module holds only lookups + the two writes (apply/release); the
ENFORCEMENT consumer is routers/purge.py (documents.purge refuses a held
document — C6-epsilon). No caching: an evidentiary hold that read stale
would be exactly the class of bug D4/C1 avoid by never caching membership.
"""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

ARTIFACT_TYPES = ("document", "agent_brief")


async def current_hold(conn: AsyncConnection, artifact_type: str,
                       artifact_id: str) -> dict | None:
    """The artifact's latest event, if it is an OPEN hold — {id, reason,
    actor_user_id, occurred_at} — else None (no rows yet, or the latest
    event is 'released')."""
    row = (
        await conn.execute(
            text(
                "SELECT id, reason, actor_user_id, occurred_at, event "
                "FROM legal_holds WHERE artifact_type = :t AND artifact_id = :a "
                "ORDER BY occurred_at DESC, id DESC LIMIT 1"
            ),
            {"t": artifact_type, "a": artifact_id},
        )
    ).mappings().first()
    if row is None or row["event"] != "applied":
        return None
    return {"id": row["id"], "reason": row["reason"],
            "applied_by": row["actor_user_id"], "applied_at": row["occurred_at"]}


async def held_ids(conn: AsyncConnection, artifact_type: str) -> set[str]:
    """Every artifact_id of this type currently under hold — the SAME rule
    as current_hold() (latest event decides, id as tiebreak), evaluated
    for all artifacts in one query. DOC-09: the register's "held" filter
    needs the set before it slices a page, where current_hold() per row
    would only see the rows already on the page."""
    rows = (
        await conn.execute(
            text(
                "SELECT DISTINCT ON (artifact_id) artifact_id, event "
                "FROM legal_holds WHERE artifact_type = :t "
                "ORDER BY artifact_id, occurred_at DESC, id DESC"
            ),
            {"t": artifact_type},
        )
    ).all()
    return {r[0] for r in rows if r[1] == "applied"}


async def apply_hold(conn: AsyncConnection, artifact_type: str,
                     artifact_id: str, reason: str, actor_id) -> dict:
    """INSERT a fresh 'applied' event. Caller must have already checked
    current_hold() is None (refused on an already-held artifact — the
    natural read-before-write the append-only shape wants: the LATEST row
    decides state, so re-applying while already open would just be a
    same-effect no-op that clutters history for nothing)."""
    row = (
        await conn.execute(
            text(
                "INSERT INTO legal_holds "
                "(artifact_type, artifact_id, event, reason, actor_user_id) "
                "VALUES (:t, :a, 'applied', :r, :u) "
                "RETURNING id, occurred_at"
            ),
            {"t": artifact_type, "a": artifact_id, "r": reason,
             "u": str(actor_id)},
        )
    ).mappings().first()
    return dict(row)


async def release_hold(conn: AsyncConnection, artifact_type: str,
                       artifact_id: str, reason: str | None, actor_id) -> dict:
    """INSERT a fresh 'released' event — an ADDED row, never a mutation of
    the 'applied' row it closes. Caller must have already checked
    current_hold() is not None."""
    row = (
        await conn.execute(
            text(
                "INSERT INTO legal_holds "
                "(artifact_type, artifact_id, event, reason, actor_user_id) "
                "VALUES (:t, :a, 'released', :r, :u) "
                "RETURNING id, occurred_at"
            ),
            {"t": artifact_type, "a": artifact_id, "r": reason or "released",
             "u": str(actor_id)},
        )
    ).mappings().first()
    return dict(row)


async def hold_history(conn: AsyncConnection, artifact_type: str,
                       artifact_id: str) -> list[dict]:
    """The full apply/release timeline for one artifact, oldest first — the
    attestable record §3a asks for (who held it, when, why, when released,
    by whom)."""
    rows = (
        await conn.execute(
            text(
                "SELECT event, reason, actor_user_id, occurred_at "
                "FROM legal_holds WHERE artifact_type = :t AND artifact_id = :a "
                "ORDER BY occurred_at, id"
            ),
            {"t": artifact_type, "a": artifact_id},
        )
    ).mappings().all()
    return [dict(r) for r in rows]

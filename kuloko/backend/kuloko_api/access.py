"""WP-AC5a — restricted cases in the one coverage predicate.

docs/WP-AC5_RestrictedCases_Kickoff.md §3 (AC0 design §3.2, §3.4, §3.6).

visible(P, d) ⇔ level ∧ labels ∧ rcases(d) ⊆ C(P)

A restricted case behaves like one more need-to-know LABEL on each of its documents, held only by
the case's active members. So the case rule rides the existing label machinery instead of a second
predicate:

- `member_case_tokens(user)` — C(u): one token per restricted case, in state open or closed, where
  the user is an active member. compartments.user_compartment_set() adds these to the user's
  label set, so every caller that already passes "the caller's set" gets cases for free.
- `case_document_tokens(names)` — rcases(d): the token of every restricted, non-retired case a
  document is actively assigned to. compartments.document_tags() adds them, so covered() — "hold
  EVERY label" — is the conjunctive case rule too (variant d: in two cases, visible only to members
  of both).
- `case_hidden_names(allowed)` — the enumeration side, unioned into hidden_document_names().

Default deny by construction: a caller that passes no set (or an agent's set — agents are never case
members, Q-14) holds no case token, so every restricted case document is hidden. Archived cases have
no reader (state not in open/closed), so their documents go dark for everyone (C6-α's "states
darken").

Tokens never leave the server: audit rows that record a caller's set strip them
(`labels_only`), so a case's id never appears in an unscoped audit row (Q-15).
"""

from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

CASE_PREFIX = "case:"
_READABLE_STATES = ("open", "closed")


def case_token(case_id) -> str:
    return f"{CASE_PREFIX}{case_id}"


def labels_only(tokens) -> list[str]:
    """The label ids of a caller's set, without case tokens (for audit rows)."""
    return sorted(t for t in tokens if not str(t).startswith(CASE_PREFIX))


async def member_case_tokens(conn: AsyncConnection, user_id) -> frozenset[str]:
    rows = (
        await conn.execute(
            text("SELECT DISTINCT k.id FROM case_members m JOIN cases k ON k.id = m.case_id "
                 "WHERE m.user_id = :u AND m.removed_at IS NULL AND k.restricted "
                 "AND k.state = ANY(:states)"),
            {"u": str(user_id), "states": list(_READABLE_STATES)},
        )
    ).all()
    return frozenset(case_token(r[0]) for r in rows)


async def case_document_tokens(conn: AsyncConnection,
                               names: list[str]) -> dict[str, set[str]]:
    if not names:
        return {}
    rows = (
        await conn.execute(
            text("SELECT cd.document_name, cd.case_id FROM case_documents cd "
                 "JOIN cases k ON k.id = cd.case_id "
                 "WHERE cd.document_name = ANY(:names) AND cd.removed_at IS NULL "
                 "AND k.restricted AND k.state <> 'retired'"),
            {"names": list(names)},
        )
    ).all()
    out: dict[str, set[str]] = {}
    for r in rows:
        out.setdefault(r[0], set()).add(case_token(r[1]))
    return out


async def case_hidden_names(conn: AsyncConnection, allowed: frozenset[str]) -> set[str]:
    held = [t[len(CASE_PREFIX):] for t in allowed if str(t).startswith(CASE_PREFIX)]
    rows = (
        await conn.execute(
            text("SELECT DISTINCT cd.document_name FROM case_documents cd "
                 "JOIN cases k ON k.id = cd.case_id "
                 "WHERE cd.removed_at IS NULL AND k.restricted AND k.state <> 'retired' "
                 "AND NOT (CAST(k.id AS text) = ANY(:held))"),
            {"held": held},
        )
    ).all()
    return {r[0] for r in rows}


# ── Case reads for the routers (AC0 §3.6: every case read goes through here) ──

async def member_case_ids(conn: AsyncConnection, user_id) -> set[str]:
    """C(u) as case-id strings (the audit reader's membership test)."""
    toks = await member_case_tokens(conn, user_id)
    return {t[len(CASE_PREFIX):] for t in toks}


async def live_case_count(conn: AsyncConnection) -> int:
    """WP-AC5F-1: restricted cases that are open, closed or archived (the
    switch may not be turned off while any exists)."""
    return int((await conn.execute(
        text("SELECT count(*) FROM cases WHERE restricted "
             "AND state IN ('open', 'closed', 'archived')"))).scalar() or 0)


async def custodian_exists(conn: AsyncConnection) -> bool:
    """Q-5 safeguards 2 and 3: does any ACTIVE user hold cases.custodian?"""
    row = (
        await conn.execute(
            text("SELECT 1 FROM group_permissions gp "
                 "JOIN group_members gm ON gm.group_id = gp.group_id "
                 "JOIN users u ON u.id = gm.user_id "
                 "WHERE gp.permission_slug = 'cases.custodian' AND u.is_active LIMIT 1")
        )
    ).first()
    return row is not None


async def creatable_case_types(conn: AsyncConnection, user_id) -> list[dict]:
    """The ACTIVE restricted case types one of the user's roles may create
    (case_type_roles, Q-23). Holding cases.create is checked by the caller.
    [{id, name, review_interval_days}], name-ordered."""
    rows = (
        await conn.execute(
            text("SELECT DISTINCT t.id, t.name, t.review_interval_days FROM case_types t "
                 "JOIN case_type_roles r ON r.case_type_id = t.id "
                 "JOIN group_members gm ON gm.group_id = r.group_id "
                 "WHERE gm.user_id = :u AND t.active AND t.restricted "
                 "ORDER BY t.name"),
            {"u": str(user_id)},
        )
    ).mappings().all()
    return [{"id": str(r["id"]), "name": r["name"],
             "review_interval_days": r["review_interval_days"]} for r in rows]


async def member_open_cases(conn: AsyncConnection, user_id) -> list[dict]:
    """AC0 §4 rows 17/31: the case picker — OPEN restricted cases where the
    user is an active member. [{id, handle, name}], name-ordered."""
    rows = (
        await conn.execute(
            text("SELECT k.id, k.handle, k.name FROM case_members m "
                 "JOIN cases k ON k.id = m.case_id "
                 "WHERE m.user_id = :u AND m.removed_at IS NULL AND k.restricted "
                 "AND k.state = 'open' ORDER BY lower(k.name), k.handle"),
            {"u": str(user_id)},
        )
    ).mappings().all()
    return [{"id": str(r["id"]), "handle": r["handle"], "name": r["name"]} for r in rows]


async def member_case_by_handle(conn: AsyncConnection, user_id, handle: str,
                                states=_READABLE_STATES) -> dict | None:
    """The restricted case `handle` IF the user is an active member and its
    state is in `states`; else None. Callers turn None into the one uniform
    404 "case not found" — missing and not-a-member are the same answer."""
    row = (
        await conn.execute(
            text("SELECT k.id, k.handle, k.name, k.state, k.restricted, "
                 "k.owner_user_id, k.deputy_user_id, k.case_type_id, k.created_at, "
                 "k.created_by, k.review_due "
                 "FROM cases k JOIN case_members m ON m.case_id = k.id "
                 "WHERE k.handle = :h AND m.user_id = :u AND m.removed_at IS NULL "
                 "AND k.restricted AND k.state = ANY(:states)"),
            {"h": handle, "u": str(user_id), "states": list(states)},
        )
    ).mappings().first()
    return dict(row) if row else None


async def document_case_scope(conn: AsyncConnection, names: list[str]) -> list[str]:
    """Q-15: the restricted, non-retired cases any of `names` is actively
    assigned to — the `scope_case_ids` an audit row about them carries."""
    if not names:
        return []
    rows = (
        await conn.execute(
            text("SELECT DISTINCT cd.case_id FROM case_documents cd "
                 "JOIN cases k ON k.id = cd.case_id "
                 "WHERE cd.document_name = ANY(:names) AND cd.removed_at IS NULL "
                 "AND k.restricted AND k.state <> 'retired'"),
            {"names": list(names)},
        )
    ).all()
    return sorted(str(r[0]) for r in rows)


async def restricted_cases_of(conn: AsyncConnection, name: str) -> list[dict]:
    """Q-16: the restricted, non-retired cases document `name` sits in, with
    each case's owner (the per-document hold gate)."""
    rows = (
        await conn.execute(
            text("SELECT k.id, k.handle, k.owner_user_id FROM case_documents cd "
                 "JOIN cases k ON k.id = cd.case_id "
                 "WHERE cd.document_name = :n AND cd.removed_at IS NULL "
                 "AND k.restricted AND k.state <> 'retired'"),
            {"n": name},
        )
    ).mappings().all()
    return [dict(r) for r in rows]


async def case_handles(conn: AsyncConnection, ids) -> dict[str, str]:
    """case id -> handle (never the name): what a custodian's audit view shows."""
    wanted = sorted({str(i) for i in ids if i})
    if not wanted:
        return {}
    rows = (
        await conn.execute(
            text("SELECT id, handle FROM cases WHERE id = ANY(CAST(:ids AS uuid[]))"),
            {"ids": wanted},
        )
    ).all()
    return {str(r[0]): r[1] for r in rows}

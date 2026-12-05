"""WP-C1 — compartment lookups (docs/Kuloko_Compartments_Kickoff_Brief_v2_LOCKED.md).

Compartments are the third axis: need-to-know walls within a clearance level
(D1). This module holds the LOOKUPS only — membership resolution and document
tags. The ENFORCEMENT lives in exactly one place, inside
retrieval.classified_retrieve (D2: one predicate, never a second path), plus
the no-oracle direct-fetch gate in routers/documents.py (D4), both of which
consume these lookups.

Postgres is the query-time authority (design decision C1-alpha, resolved (B)
by Mub 2026-07-22): document tags are read from document_compartments on
every query — no copy in Qdrant payloads, so no sync class of bug. WP-AC1
pushes Postgres's ANSWER (the hidden names) into each Qdrant request
(qdrant_exclusion_filter); the tags themselves still never leave Postgres.

No caching: membership is a cheap indexed join at appliance scale, and the
query path already round-trips Postgres (policies, governance). A stale
cached set here would be a leak-shaped bug; correctness wins.
"""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from .access import case_document_tokens, case_hidden_names, member_case_tokens
from .db import get_engine
from .governance import parent_of


async def user_compartment_set(user_id) -> frozenset[str]:
    """The caller's resolved compartment membership: union of compartments
    granted to the user's groups (D5 — membership via groups, mirroring
    clearance). Only ACTIVE compartments grant access: deactivating a
    compartment (WP-C3) darkens its documents for everyone — the safe
    direction. Returned as compartment-id strings.

    This is resolved by the CALLER of classified_retrieve, never inside it:
    WP-C4 passes a different (intersected) set for agent runs — the predicate
    stays caller-agnostic."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT DISTINCT gc.compartment_id "
                    "FROM group_compartments gc "
                    "JOIN group_members gm ON gm.group_id = gc.group_id "
                    "JOIN compartments c ON c.id = gc.compartment_id "
                    "WHERE gm.user_id = :uid AND c.active"
                ),
                {"uid": str(user_id)},
            )
        ).all()
        # WP-AC5a: the user's restricted cases ride the same set as one more
        # label each (access.py) — every caller gets the case rule for free.
        cases = await member_case_tokens(conn, user_id)
    return frozenset(str(r[0]) for r in rows) | cases


async def agent_compartment_set(agent_id) -> frozenset[str]:
    """WP-C4 — the agent principal's own granted compartment set: the same
    resolution as user_compartment_set with agent_group_members (0017) in
    place of group_members. One membership mechanism (D5): an agent's groups
    hold group_compartments rows granted/revoked through the C3 surface
    unchanged. Active-only, uncached, read fresh per run — revoking either
    the agent's or the invoker's membership is live on the NEXT run.

    The caller (routers/agents.py start_run) intersects this with the
    invoker's user_compartment_set (C4-α: agent-set ∩ invoker-set, empty on
    either side ⇒ empty) and passes the result into classified_retrieve —
    the predicate stays caller-agnostic."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT DISTINCT gc.compartment_id "
                    "FROM group_compartments gc "
                    "JOIN agent_group_members agm ON agm.group_id = gc.group_id "
                    "JOIN compartments c ON c.id = gc.compartment_id "
                    "WHERE agm.agent_id = :aid AND c.active"
                ),
                {"aid": str(agent_id)},
            )
        ).all()
    return frozenset(str(r[0]) for r in rows)


async def document_tags(conn: AsyncConnection,
                        names: list[str]) -> dict[str, frozenset[str]]:
    """WP-AC4a: document_name -> the SET of its label ids (as str) for every
    labelled name in `names` (document_labels; many per document). Unlabelled
    names are simply absent (D3: unlabelled = visible at its level)."""
    if not names:
        return {}
    rows = (
        await conn.execute(
            text(
                "SELECT document_name, compartment_id "
                "FROM document_labels WHERE document_name = ANY(:names)"
            ),
            {"names": list(names)},
        )
    ).all()
    out: dict[str, set[str]] = {}
    for r in rows:
        out.setdefault(r[0], set()).add(str(r[1]))
    # WP-AC5a: a restricted case is one more label on each of its documents.
    for name, toks in (await case_document_tokens(conn, list(names))).items():
        out.setdefault(name, set()).update(toks)
    return {k: frozenset(v) for k, v in out.items()}


async def assignable_compartments(conn: AsyncConnection, user_id,
                                  manager: bool) -> list[dict]:
    """WP-C2 (C2-beta, no-oracle picker): the compartments this actor may
    ASSIGN — the ones they are a member of via groups, or ALL active ones
    when they hold compartments.manage. A plain documents.compartment holder
    never learns the name of a compartment they are not in (knowing
    'ia-case-kestrel' exists is itself a leak, D4). Inactive compartments
    are assignable by no one — deactivation darkens, never a write target.
    Returns [{id, key, label, visibility}], label-ordered for the picker."""
    if manager:
        rows = (
            await conn.execute(
                text(
                    "SELECT id, key, label, visibility FROM compartments "
                    "WHERE active ORDER BY lower(label), key"
                )
            )
        ).mappings().all()
    else:
        rows = (
            await conn.execute(
                text(
                    # WP-AC4a (decision 2): need-to-know labels the actor
                    # holds through a group, plus EVERY active OPEN label —
                    # department labels are not secret and filing to HR is
                    # the point. Need-to-know names stay member-only (D4).
                    "SELECT DISTINCT c.id, c.key, c.label, c.visibility FROM compartments c "
                    "WHERE c.active AND (c.visibility = 'open' OR EXISTS ("
                    "  SELECT 1 FROM group_compartments gc "
                    "  JOIN group_members gm ON gm.group_id = gc.group_id "
                    "  WHERE gc.compartment_id = c.id AND gm.user_id = :uid)) "
                    # plain columns: SELECT DISTINCT forbids ordering by an
                    # expression (lower()) that is not in the select list
                    "ORDER BY c.label, c.key"
                ),
                {"uid": str(user_id)},
            )
        ).mappings().all()
    return [{"id": str(r["id"]), "key": r["key"], "label": r["label"],
             "visibility": r["visibility"]}
            for r in rows]


async def hidden_document_names(conn: AsyncConnection,
                                allowed: frozenset[str]) -> set[str]:
    """WP-C2.1 — the enumeration-side complement of covered(): every
    document_name carrying ANY label the caller's set does not hold
    (WP-AC4a: many labels per document; hidden unless EVERY label is held),
    including labels in deactivated compartments — dark for everyone.

    This is THE compartment guard for listing/count/event surfaces — the
    register, the governance/freshness register and review queue, filename
    search, totals, and the pipeline-events feed all subtract this set, the
    same single-predicate discipline retrieval gets from classified_retrieve.
    A name is hidden when IT or ITS PARENT is in the set (use name_hidden());
    absence is the only output — no placeholder, no count residue (D4).
    One indexed query over a small table; computed fresh per request, never
    cached (a stale hide-set is a leak-shaped bug)."""
    if allowed:
        rows = (
            await conn.execute(
                text(
                    "SELECT DISTINCT document_name FROM document_labels "
                    "WHERE NOT (CAST(compartment_id AS text) = ANY(:ids))"
                ),
                {"ids": sorted(allowed)},
            )
        ).all()
    else:
        rows = (
            await conn.execute(
                text("SELECT DISTINCT document_name FROM document_labels")
            )
        ).all()
    # WP-AC5a: documents in restricted cases the caller is not a member of.
    return {r[0] for r in rows} | await case_hidden_names(conn, allowed)


async def covered_compartment_labels(conn: AsyncConnection, names: list[str],
                                     allowed: frozenset[str]) -> dict[str, list[dict]]:
    """WP-C5 — THE chip gate, the render-time mirror of covered(): for each
    name whose governing tag (its own, else its parent's — split pages
    inherit) is IN the viewer's covered set, return name -> {key, label}
    with the compartment's CURRENT label (C5-β: label-driven, a C3 relabel
    is reflected live; never the slug/UUID alone).

    Every chip site consumes this one helper — a chip renders ONLY for a
    covered viewer, gated by the same resolved set C1 retrieval and the
    C2.1 enumeration guard use (C5-α). Names that are untagged (D3), not
    covered, or tagged into an inactive compartment are simply ABSENT from
    the result — the caller emits no field, no placeholder, no null (D4:
    a non-coverer's payload is byte-identical to pre-C5). Presentation
    only: callers attach labels to rows already chosen for return; this
    helper must never influence which rows render or any count."""
    if not names or not allowed:
        return {}
    lookup = {n for name in names for n in source_tag_names(name)}
    rows = (
        await conn.execute(
            text(
                "SELECT dl.document_name, c.key, c.label "
                "FROM document_labels dl "
                "JOIN compartments c ON c.id = dl.compartment_id "
                "WHERE dl.document_name = ANY(:names) "
                "AND CAST(dl.compartment_id AS text) = ANY(:ids) "
                "ORDER BY lower(c.label), c.key"
            ),
            {"names": sorted(lookup), "ids": sorted(allowed)},
        )
    ).all()
    # WP-AC4a: a LIST of the labels that apply (own and parent's), only those
    # the viewer holds. A document the viewer can see carries only held
    # labels, so this is its full list for them.
    by_tagged: dict[str, list[dict]] = {}
    for r in rows:
        by_tagged.setdefault(r[0], []).append({"key": r[1], "label": r[2]})
    out: dict[str, list[dict]] = {}
    for name in names:
        seen: dict[str, dict] = {}
        for n in source_tag_names(name):
            for lab in by_tagged.get(n, []):
                seen.setdefault(lab["key"], lab)
        if seen:
            out[name] = list(seen.values())
    return out


def qdrant_exclusion_filter(hidden: set[str], key: str = "document_name") -> dict | None:
    """WP-AC1 (AC1-α) — the hidden set pushed INTO a Qdrant request, so a
    hidden chunk never takes a fetch slot (the starvation and rank leak a
    post-filter has). Postgres still decides: `hidden` is exactly
    hidden_document_names(), and the post-filter stays behind it as the
    authority. `document_name` is the payload field the flow stamps with a
    chunk's governing document (its parent for split pages); faces pass
    key="source". No hidden names -> no filter, the request is unchanged."""
    if not hidden:
        return None
    return {"must_not": [{"key": key, "match": {"any": sorted(hidden)}}]}


async def visible_names(conn: AsyncConnection, names: list[str],
                        levels,
                        allowed: frozenset[str]) -> list[str]:
    """WP-AC1 (AC1-ι) — the subset of `names` the caller may see: not hidden
    by the compartment guard, and mapped at or below the caller's clearance
    (an unmapped name sits at the ladder floor, as document_rank() has it).
    For replies that act on documents the caller cannot see (a compartment-
    wide hold) and must say nothing about them. Order is preserved."""
    if not names:
        return []
    hidden = await hidden_document_names(conn, allowed)
    rows = (
        await conn.execute(
            text(
                "SELECT dc.document_name, c.rank FROM document_classifications dc "
                "JOIN classifications c ON c.id = dc.classification_id "
                "WHERE dc.document_name = ANY(:names)"
            ),
            {"names": sorted({n for name in names for n in source_tag_names(name)})},
        )
    ).all()
    rank_of = {r[0]: int(r[1]) for r in rows}
    out = []
    for name in names:
        if name_hidden(name, hidden):
            continue
        ranks = [rank_of[n] for n in source_tag_names(name) if n in rank_of]
        # A document's level is the most sensitive of its own and its
        # parent's mapping (document_rank's rule); it must be held (AC3a).
        if ranks and not levels.holds_rank(max(ranks)):
            continue
        out.append(name)
    return out


def name_hidden(name: str, hidden: set[str]) -> bool:
    """Is this name (or its parent document — split pages inherit) in the
    hidden set?"""
    return name in hidden or parent_of(name) in hidden


def source_tag_names(source: str) -> list[str]:
    """The names whose tags govern a retrieved chunk: the chunk's own source
    plus its parent document (split-PDF pages inherit the parent's tag — the
    same inheritance classification and governance use)."""
    parent = parent_of(source)
    return [source] if parent == source else [source, parent]


def covered(source: str, tags: dict[str, frozenset[str]], allowed: frozenset[str]) -> bool:
    """THE per-document label rule (WP-AC4a): keep iff EVERY label that
    applies to it (own name or parent's) is in the caller's set. Unlabelled
    -> nothing applies -> visible. Every gate calls this — no inline copy.
    Unknown/error never reaches this function — lookup failures propagate
    and fail CLOSED."""
    return all(
        tags[n] <= allowed for n in source_tag_names(source) if n in tags
    )

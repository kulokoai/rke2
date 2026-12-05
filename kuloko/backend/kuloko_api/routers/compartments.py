"""/api/compartments — the no-oracle picker (WP-C2) + management surface (WP-C3).

GET /api/compartments (WP-C2) serves the upload selector and the tag/untag
editor. Gated by documents.compartment (C2-alpha: only assigners need the
list), and the C2-beta visibility rule is applied SERVER-SIDE: members see
their own compartments; holders of compartments.manage see all active ones.
A plain tagger never receives the name of a compartment they are not in —
the UI hiding options is convenience, this response shape is the guarantee.

WP-C3 adds the governed management surface, every route server-enforced by
compartments.manage (403 for anyone else — the surface's existence is not
secret, compartment names are, and a 403 carries none):

- create / relabel / deactivate. Identity is the UUID id + stable key;
  relabel touches ONLY the display label (C3-β — document_compartments
  links by compartment_id, so linkage never moves). Deactivate is soft
  (C3-α): active=false darkens the compartment's documents for everyone
  (user_compartment_set and assignable_compartments both filter c.active)
  and drops it from pickers; tags and audit lineage are preserved, and the
  document_compartments FK is ON DELETE RESTRICT so hard-delete of a
  tagging compartment is impossible at the schema layer. No reactivate and
  no delete are offered — deactivation is the one-way safe direction.
- membership grant/revoke, via GROUPS (D5: one membership mechanism,
  mirroring clearance-via-groups). The C1 resolver reads group_compartments
  fresh per request (uncached by design), so revocation is live on the
  target users' next retrieval.
- group-candidates: the grant picker's principal list (id + name only) —
  the WPA2 owner-candidates idiom: a purpose-scoped list behind the
  capability that uses it, not a groups.manage dependency.

Every mutation writes an audit_log row (audit_log has no created_at —
read it ORDER BY id DESC).
"""

import re
from uuid import UUID as UUIDv

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..compartments import assignable_compartments
from ..db import get_engine
from ..deps import AuthContext
from ..group_guards import is_everyone_group, reject_everyone_group
from ..rbac import effective_levels, require
from .documents import _document_exists, document_rank

router = APIRouter(prefix="/api", tags=["compartments"])

_KEY_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$")

# The grant writer's refusal for the everyone group, shared with the CMP-03
# reach preview so the two can never word it differently.
_EVERYONE_GRANT_REFUSAL = (
    "a compartment cannot be granted to the group every account "
    "belongs to — that removes need-to-know rather than widening it"
)


class CreateCompartmentBody(BaseModel):
    key: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=256)
    # WP-AC4b: 'need_to_know' (default; the name is shown only to holders and
    # label managers) or 'open' (a department label any labeller may see).
    visibility: str = Field(default="need_to_know", pattern="^(open|need_to_know)$")


class VisibilityBody(BaseModel):
    visibility: str = Field(pattern="^(open|need_to_know)$")


class RelabelBody(BaseModel):
    label: str = Field(min_length=1, max_length=256)


@router.get("/compartments")
async def list_compartments(
    ctx: AuthContext = Depends(require("documents.compartment")),
):
    manager = "compartments.manage" in (ctx.permissions or set())
    async with get_engine().connect() as conn:
        rows = await assignable_compartments(conn, ctx.user["id"], manager)
    return {"compartments": rows}


# ── WP-C3 management surface (compartments.manage on every route) ───────────
# Literal paths registered before the /{compartment_id} routes.


def _lifecycle_state(active: bool, retired_at) -> str:
    """C6-alpha's three states, computed the same way everywhere they're
    surfaced: active stays the enforcement column (untouched); retired_at
    is the new, independent marker. Never invert this: active=true implies
    retired_at IS NULL by construction (retire always sets both)."""
    if retired_at is not None:
        return "retired"
    return "active" if active else "dormant"


@router.get("/compartments/manage")
async def manage_list(ctx: AuthContext = Depends(require("compartments.manage"))):
    """The manager's register: ALL compartments including deactivated/retired
    ones (a manager governs the lifecycle, so seeing that a deactivation
    held is the point), each with its member groups, tagged-document count,
    and its C6-alpha lifecycle state."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT c.id, c.key, c.label, c.active, c.retired_at, "
                    "c.created_at, "
                    # CMP-07: who created / retired it. Both columns were
                    # always written (create, retire) and never returned.
                    # Identity only (username + display name) — the same
                    # pair the audit screen already shows for these actions.
                    "cu.username AS created_by_username, "
                    "cu.display_name AS created_by_display_name, "
                    "ru.username AS retired_by_username, "
                    "ru.display_name AS retired_by_display_name, "
                    "(SELECT count(*) FROM document_labels dl "
                    " WHERE dl.compartment_id = c.id) AS document_count, "
                    "c.visibility "
                    "FROM compartments c "
                    "LEFT JOIN users cu ON cu.id = c.created_by "
                    "LEFT JOIN users ru ON ru.id = c.retired_by "
                    "ORDER BY c.active DESC, c.retired_at NULLS FIRST, lower(c.label)"
                )
            )
        ).mappings().all()
        grants = (
            await conn.execute(
                text(
                    "SELECT gc.compartment_id, g.id, g.name, gc.granted_at, "
                    "gu.username, gu.display_name "
                    "FROM group_compartments gc "
                    "JOIN groups g ON g.id = gc.group_id "
                    "LEFT JOIN users gu ON gu.id = gc.granted_by "
                    "ORDER BY g.name"
                )
            )
        ).all()
    groups_by_comp: dict[str, list[dict]] = {}
    for comp_id, gid, gname, granted_at, gb_user, gb_display in grants:
        # CMP-07: granted_by/granted_at have been written on every grant
        # since C3; returning them answers "when was X given access".
        groups_by_comp.setdefault(str(comp_id), []).append(
            {"id": str(gid), "name": gname,
             "granted_at": granted_at.isoformat() if granted_at else None,
             "granted_by_username": gb_user,
             "granted_by_display_name": gb_display}
        )
    return {"compartments": [
        {
            "id": str(r["id"]), "key": r["key"], "label": r["label"],
            "active": r["active"],
            "state": _lifecycle_state(r["active"], r["retired_at"]),
            "retired_at": r["retired_at"].isoformat() if r["retired_at"] else None,
            "created_at": r["created_at"].isoformat(),
            "created_by_username": r["created_by_username"],
            "created_by_display_name": r["created_by_display_name"],
            "retired_by_username": r["retired_by_username"],
            "retired_by_display_name": r["retired_by_display_name"],
            "document_count": r["document_count"],
            "visibility": r["visibility"],  # WP-AC4b
            "groups": groups_by_comp.get(str(r["id"]), []),
        }
        for r in rows
    ]}


@router.get("/compartments/group-candidates")
async def group_candidates(
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """Grant-picker principals: group id + name ONLY (owner-candidates
    idiom). No memberships, permissions, or ceilings ride along.

    CMP-04: the everyone group is left out — grant_membership always refuses
    it (reject_everyone_group), so offering it only produced an error chip.
    Same is_everyone_group predicate the grant guard uses, not a second
    definition; the server-side refusal stays the control."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT id, name FROM groups ORDER BY name")
            )
        ).mappings().all()
    return {"groups": [{"id": str(r["id"]), "name": r["name"]}
                       for r in rows if not is_everyone_group(r)]}


async def _group_reach(conn, group_ids: list[str]) -> dict[str, dict]:
    """CMP-03: the principals a set of groups puts behind a compartment —
    ACTIVE user accounts (group_members) and ENABLED agents
    (agent_group_members, the C4 path that also resolves compartments).
    Names only: no clearance, permission, or ceiling rides along.

    The everyone group is never expanded: it is every account by
    construction, so listing it would turn this into a full user directory.
    It reports `everyone: true` instead (only reachable for a legacy grant
    row — new grants to it are refused)."""
    if not group_ids:
        return {}
    groups = (
        await conn.execute(
            text("SELECT id, name FROM groups WHERE id = ANY(CAST(:ids AS uuid[]))"),
            {"ids": group_ids},
        )
    ).mappings().all()
    out = {str(g["id"]): {"id": str(g["id"]), "name": g["name"],
                          "everyone": is_everyone_group(g),
                          "users": [], "agents": []}
           for g in groups}
    expand = [gid for gid, g in out.items() if not g["everyone"]]
    if not expand:
        return out
    users = (
        await conn.execute(
            text(
                "SELECT gm.group_id, u.id, u.username, u.display_name "
                "FROM group_members gm JOIN users u ON u.id = gm.user_id "
                "WHERE gm.group_id = ANY(CAST(:ids AS uuid[])) AND u.is_active "
                "ORDER BY lower(coalesce(u.display_name, u.username))"
            ),
            {"ids": expand},
        )
    ).all()
    for gid, uid, uname, dname in users:
        out[str(gid)]["users"].append(
            {"id": str(uid), "username": uname, "display_name": dname})
    agents = (
        await conn.execute(
            text(
                "SELECT agm.group_id, a.id, a.name "
                "FROM agent_group_members agm JOIN agents a ON a.id = agm.agent_id "
                "WHERE agm.group_id = ANY(CAST(:ids AS uuid[])) AND a.enabled "
                "ORDER BY lower(a.name)"
            ),
            {"ids": expand},
        )
    ).all()
    for gid, aid, aname in agents:
        out[str(gid)]["agents"].append({"id": str(aid), "name": aname})
    return out


async def _compartment_or_404(conn, compartment_id: UUIDv) -> dict:
    row = (
        await conn.execute(
            text(
                "SELECT id, key, label, active, retired_at "
                "FROM compartments WHERE id = :id"
            ),
            {"id": str(compartment_id)},
        )
    ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="compartment not found")
    return dict(row)


async def _live_and_orphaned_tags(conn, compartment_id: UUIDv) -> tuple[list[str], list[str]]:
    """WP-C6.2 (gamma): every document_compartments row split into LIVE
    (the tagged name still exists — document_classifications, ingest_files,
    or bytes on disk) and ORPHANED (purge deletes the first two and moves
    the file out of every _SUBDIRS location, but never touches
    document_compartments — there is no FK to any documents table, so a
    purged document's tag survives forever unless something clears it).
    Reuses _document_exists verbatim — the SAME notion of "exists" purge's
    own no-oracle check and the individual C2 editor already use, not a
    second one invented here."""
    names = (
        await conn.execute(
            text("SELECT document_name FROM document_labels "
                 "WHERE compartment_id = :id"),
            {"id": str(compartment_id)},
        )
    ).scalars().all()
    live, orphaned = [], []
    for n in names:
        (live if await _document_exists(n) else orphaned).append(n)
    return live, orphaned


@router.post("/compartments", status_code=201)
async def create_compartment(
    body: CreateCompartmentBody,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    key = body.key.strip()
    label = body.label.strip()
    if not _KEY_RE.match(key):
        raise HTTPException(
            status_code=422,
            detail="key must be lowercase letters/digits/hyphens (no leading/"
                   "trailing hyphen), max 64 chars",
        )
    if not label:
        raise HTTPException(status_code=422, detail="label must not be blank")
    async with get_engine().begin() as conn:
        dup = (
            await conn.execute(
                text("SELECT 1 FROM compartments WHERE key = :k"), {"k": key}
            )
        ).first()
        if dup:
            raise HTTPException(status_code=409, detail="key already exists")
        row = (
            await conn.execute(
                text(
                    "INSERT INTO compartments (key, label, created_by, visibility) "
                    "VALUES (:k, :l, CAST(:u AS uuid), :v) "
                    "RETURNING id, key, label, active, visibility"
                ),
                {"k": key, "l": label, "u": str(ctx.user["id"]),
                 "v": body.visibility},
            )
        ).mappings().first()
    await audit(
        "compartment.created", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(row["id"]),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": key, "label": label, "visibility": row["visibility"]},
    )
    return {"id": str(row["id"]), "key": row["key"], "label": row["label"],
            "active": row["active"], "visibility": row["visibility"]}


@router.put("/compartments/{compartment_id}/visibility")
async def set_visibility(
    compartment_id: UUIDv, body: VisibilityBody,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """WP-AC4b: make a label open (its name visible to every labeller) or
    need-to-know (holders and label managers only). Visibility never changes
    who sees a DOCUMENT — only who sees and may assign the label. Audited."""
    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        old = (await conn.execute(
            text("SELECT visibility FROM compartments WHERE id = :id"),
            {"id": str(compartment_id)})).scalar()
        if old == body.visibility:
            return {"status": "unchanged", "visibility": old}
        await conn.execute(
            text("UPDATE compartments SET visibility = :v WHERE id = :id"),
            {"v": body.visibility, "id": str(compartment_id)})
    await audit(
        "compartment.visibility.updated", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(compartment_id),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": comp["key"], "from": old, "to": body.visibility},
    )
    return {"status": "ok", "visibility": body.visibility}


@router.patch("/compartments/{compartment_id}")
async def relabel_compartment(
    compartment_id: UUIDv, body: RelabelBody,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """C3-β: relabel changes the DISPLAY LABEL only. Identity (id/key) and
    every document_compartments/group_compartments linkage ride the UUID and
    are untouched by construction."""
    label = body.label.strip()
    if not label:
        raise HTTPException(status_code=422, detail="label must not be blank")
    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        if label != comp["label"]:
            await conn.execute(
                text("UPDATE compartments SET label = :l WHERE id = :id"),
                {"l": label, "id": str(compartment_id)},
            )
    if label == comp["label"]:
        return {"status": "unchanged", "label": label}
    await audit(
        "compartment.relabeled", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(compartment_id),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": comp["key"], "old_label": comp["label"],
                "new_label": label},
    )
    return {"status": "ok", "label": label}


@router.post("/compartments/{compartment_id}/deactivate")
async def deactivate_compartment(
    compartment_id: UUIDv,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """C3-α: soft deactivate — "dormant" in WP-C6's three-state model. Tagged
    docs go dark for EVERYONE (the safe direction — user_compartment_set
    only grants through active compartments); tags, memberships, and audit
    lineage are preserved; the compartment leaves the assign picker
    (assignable_compartments filters active). One-way *in C3*: WP-C6 adds
    the reactivate endpoint below that reverses exactly this — dormancy was
    always meant to be reversible, C3 just hadn't built the other half yet."""
    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        if not comp["active"]:
            raise HTTPException(status_code=409, detail="already deactivated")
        await conn.execute(
            text("UPDATE compartments SET active = false WHERE id = :id"),
            {"id": str(compartment_id)},
        )
    await audit(
        "compartment.deactivated", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(compartment_id),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": comp["key"], "label": comp["label"],
                "active": "true->false"},
    )
    return {"status": "ok", "active": False}


@router.put("/compartments/{compartment_id}/groups/{group_id}")
async def grant_membership(
    compartment_id: UUIDv, group_id: UUIDv,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """Grant a group membership in a compartment (D5). Live: the C1
    resolver joins group_compartments fresh per request, so the group's
    users cover the compartment on their next retrieval. Idempotent — a
    repeat grant changes nothing and writes no audit noise."""
    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        if not comp["active"]:
            # Deactivation darkens; a dark compartment is not a grant target.
            raise HTTPException(status_code=409, detail="compartment deactivated")
        grp = (
            await conn.execute(
                text("SELECT id, name, is_system FROM groups WHERE id = :id"),
                {"id": str(group_id)},
            )
        ).mappings().first()
        if grp is None:
            raise HTTPException(status_code=404, detail="group not found")
        # WP-UX2.1a-0 SECURITY FIX: this writer had NO group predicate at all,
        # so a compartment could be granted to All Users — every account on the
        # appliance covering it, i.e. the compartment abolished rather than
        # widened, through one routine call that audits as a success. Worse than
        # the §8.1 hole because compartments.manage is NOT admin_only, so the
        # slug is itself grantable to any group.
        #
        # "EVERYONE", NOT "SYSTEM" — Administrators stays grantable on purpose
        # (it holds cassie / ia-case-heron / ia-case-kestrel today). See
        # group_guards.py before collapsing this into reject_system_group.
        reject_everyone_group(grp, detail=_EVERYONE_GRANT_REFUSAL)
        inserted = (
            await conn.execute(
                text(
                    "INSERT INTO group_compartments "
                    "(group_id, compartment_id, granted_by) "
                    "VALUES (CAST(:g AS uuid), CAST(:c AS uuid), CAST(:u AS uuid)) "
                    "ON CONFLICT DO NOTHING"
                ),
                {"g": str(group_id), "c": str(compartment_id),
                 "u": str(ctx.user["id"])},
            )
        ).rowcount
    if not inserted:
        return {"status": "already-granted"}
    await audit(
        "compartment.membership.granted", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(compartment_id),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": comp["key"], "group_id": str(group_id),
                "group_name": grp["name"], "change": "grant"},
    )
    return {"status": "ok"}


@router.get("/compartments/{compartment_id}/reach")
async def compartment_reach(
    compartment_id: UUIDv,
    group_id: UUIDv | None = None,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """CMP-03 / CMP-10: who a grant actually reaches. For each group holding
    a grant on this compartment, the active accounts and enabled agents in
    it (names only, _group_reach). With `group_id`, the same for ONE
    candidate group the manager is about to grant — the preview step.

    Scope is deliberately narrow: only groups that hold, or are being given,
    a grant on a compartment this manager governs. It is not a group
    directory (group-candidates still carries id + name only). The candidate
    is held to the grant writer's own guards — 404 for an unknown group,
    409 for the everyone group with the grant refusal's own wording — so a
    preview never reveals more than the grant itself would act on."""
    async with get_engine().connect() as conn:
        await _compartment_or_404(conn, compartment_id)
        granted = (
            await conn.execute(
                text("SELECT CAST(group_id AS text) FROM group_compartments "
                     "WHERE compartment_id = :id"),
                {"id": str(compartment_id)},
            )
        ).scalars().all()
        candidate = None
        if group_id is not None:
            grp = (
                await conn.execute(
                    text("SELECT id, name, is_system FROM groups WHERE id = :id"),
                    {"id": str(group_id)},
                )
            ).mappings().first()
            if grp is None:
                raise HTTPException(status_code=404, detail="group not found")
            reject_everyone_group(grp, detail=_EVERYONE_GRANT_REFUSAL)
        reach =await _group_reach(
            conn, list(granted) + ([str(group_id)] if group_id else []))
    if group_id is not None:
        candidate = reach.get(str(group_id))
    groups = sorted((reach[g] for g in granted if g in reach),
                    key=lambda g: g["name"].lower())
    return {"groups": groups, "candidate": candidate}


@router.delete("/compartments/{compartment_id}/groups/{group_id}")
async def revoke_membership(
    compartment_id: UUIDv, group_id: UUIDv,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """Revoke a group's membership. Live on next retrieval (resolver reads
    fresh). Allowed even on a deactivated compartment — revoking from a
    dark compartment only ever narrows. 404 when there is no membership
    row (nothing to revoke)."""
    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        grp = (
            await conn.execute(
                text("SELECT id, name FROM groups WHERE id = :id"),
                {"id": str(group_id)},
            )
        ).first()
        if grp is None:
            raise HTTPException(status_code=404, detail="group not found")
        deleted = (
            await conn.execute(
                text(
                    "DELETE FROM group_compartments "
                    "WHERE group_id = CAST(:g AS uuid) "
                    "AND compartment_id = CAST(:c AS uuid)"
                ),
                {"g": str(group_id), "c": str(compartment_id)},
            )
        ).rowcount
    if not deleted:
        raise HTTPException(status_code=404, detail="membership not found")
    await audit(
        "compartment.membership.revoked", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(compartment_id),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": comp["key"], "group_id": str(group_id),
                "group_name": grp[1], "change": "revoke"},
    )
    return {"status": "ok"}


# ── WP-C6 (C6-β/γ/ζ): the lifecycle completion — reactivate, contents,
# bulk retag/release, retire. Every route below stays compartments.manage
# (the same surface as create/relabel/deactivate/grant/revoke above); no new
# gate, no new predicate — C2-β's assignable_compartments (manager branch,
# ALL active compartments) decides every retag target, and clearance
# (effective_clearance/document_rank, the WP1a-3 download-gate idiom) decides
# which document NAMES a manager may see inside a compartment they govern.
# Managing a compartment is not the same as being cleared for everything in
# it (a records/case administrator may hold compartments.manage without
# holding Protected-C clearance) — so contents/retag both split on clearance,
# never on compartment coverage (a manager covers every compartment by
# construction, C2-β).


class ReactivateBody(BaseModel):
    confirm: bool = False


class RetagBody(BaseModel):
    # None = release to uncompartmented (the C2 editor's "clear" semantics).
    target_compartment_id: UUIDv | None = None
    # CMP-08: optional subset. None = every visible document (the original
    # bulk behaviour). A list narrows the move to those names, still
    # intersected with the caller's VISIBLE set — a name above their
    # clearance, or not in this compartment, is ignored exactly like a name
    # that does not exist (no per-name outcome, no oracle).
    document_names: list[str] | None = Field(default=None, max_length=5000)


async def _visible_and_hidden(conn, compartment_id: UUIDv,
                              levels) -> tuple[list[str], int]:
    """Document names tagged into `compartment_id`, split by the CALLER's
    clearance (not compartment coverage — the manager already covers this
    compartment by construction). Visible names are returned in full; the
    rest are a count only (D4-style: a manager below Protected-C must never
    learn the redacted names, only that some exist)."""
    names = (
        await conn.execute(
            text(
                "SELECT document_name FROM document_labels "
                "WHERE compartment_id = :id ORDER BY document_name"
            ),
            {"id": str(compartment_id)},
        )
    ).scalars().all()
    visible: list[str] = []
    hidden = 0
    for n in names:
        rank = await document_rank(n)
        if levels.holds_rank(rank["rank"]):
            visible.append(n)
        else:
            hidden += 1
    return visible, hidden


@router.post("/compartments/{compartment_id}/reactivate")
async def reactivate_compartment(
    compartment_id: UUIDv, body: ReactivateBody,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """C6-beta: dormancy is REVERSIBLE. Deactivation never touched
    group_compartments (confirmed, assumption 1), so reactivating just
    flips active back — coverage resumes for exactly the groups that held
    it before, live on THEIR next query (the same C1-resolver-reads-fresh
    property C3 §5 already proved). Retired is terminal: retired_at set
    means no reactivate, ever (retirement is only reachable once empty; a
    retired compartment holding nothing has nothing to reactivate FOR).

    Without confirm: a dry run — returns the groups that WOULD regain
    access, changes nothing. With confirm: commits and audits the same
    list, so nobody restores coverage blind."""
    async with get_engine().connect() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        if comp["retired_at"] is not None:
            raise HTTPException(
                status_code=409, detail="retired compartments cannot be reactivated")
        if comp["active"]:
            raise HTTPException(status_code=409, detail="already active")
        groups = (
            await conn.execute(
                text(
                    "SELECT g.id, g.name FROM group_compartments gc "
                    "JOIN groups g ON g.id = gc.group_id "
                    "WHERE gc.compartment_id = :id ORDER BY g.name"
                ),
                {"id": str(compartment_id)},
            )
        ).all()
    groups_out = [{"id": str(g[0]), "name": g[1]} for g in groups]

    if not body.confirm:
        return {"active": False, "confirm_required": True,
                "groups_regaining_access": groups_out}

    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        if comp["retired_at"] is not None:
            raise HTTPException(
                status_code=409, detail="retired compartments cannot be reactivated")
        if comp["active"]:
            raise HTTPException(status_code=409, detail="already active")
        await conn.execute(
            text("UPDATE compartments SET active = true WHERE id = :id"),
            {"id": str(compartment_id)},
        )
    await audit(
        "compartment.reactivated", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(compartment_id),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": comp["key"], "label": comp["label"],
                "active": "false->true",
                "groups_regaining_access": groups_out},
    )
    return {"status": "ok", "active": True, "groups_regaining_access": groups_out}


@router.get("/compartments/{compartment_id}/documents")
async def compartment_documents(
    compartment_id: UUIDv,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """C6-gamma: what is in here, before retiring or emptying it. Coverage
    is not the question (a manager covers every compartment, C2-β) —
    CLEARANCE is: a document above the manager's own clearance is named to
    NO ONE, ever, including its own manager (the same rule the download and
    purge gates already enforce). A count-only residue, never a name,
    never a placeholder per name (D4)."""
    async with get_engine().connect() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        levels = await effective_levels(ctx.user["id"])
        clearance = levels.top
        visible, hidden = await _visible_and_hidden(
            conn, compartment_id, levels)
        docs = []
        for n in visible:
            rank = await document_rank(n)
            # CMP-01: a purged document's tag survives purge (no FK) and its
            # rank falls back to the lowest rung, so it lands here looking
            # like an ordinary document. Say so: retire clears these tags,
            # and retag skips them. Same _document_exists as retire/purge.
            purged = not await _document_exists(n)
            docs.append({"name": n, "purged": purged, "classification": {
                "code": rank["code"], "rank": rank["rank"],
                "display_label": rank["display_label"]}})
    live_count = sum(1 for d in docs if not d["purged"]) + hidden
    return {"compartment": {"id": str(comp["id"]), "key": comp["key"],
                            "label": comp["label"], "active": comp["active"]},
            "documents": docs, "hidden_count": hidden,
            "live_count": live_count}


@router.post("/compartments/{compartment_id}/retag")
async def retag_compartment_documents(
    compartment_id: UUIDv, body: RetagBody,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """C6-gamma: bulk retag/release, reusing the C2 editor's own semantics
    per document (set/replace/clear, one compartment per document) and its
    own audit action (document.compartment.updated) so the per-document
    trail is identical to using the editor by hand, just batched. The
    TARGET must be one the actor may assign (C2-beta's assignable set,
    manager branch = every ACTIVE compartment) — an inactive/retired/
    nonexistent target is refused exactly like the single-document editor
    refuses one (404, no existence oracle on a guessed id). Documents above
    the manager's OWN clearance are left untouched and only counted — the
    same split contents() uses; retagging what you cannot even name would
    defeat the point of the clearance gate."""
    manager = "compartments.manage" in (ctx.permissions or set())
    target_row: dict | None = None
    if body.target_compartment_id is not None:
        async with get_engine().connect() as conn:
            assignable = await assignable_compartments(
                conn, ctx.user["id"], manager)
        target_row = next(
            (r for r in assignable
             if r["id"] == str(body.target_compartment_id)), None)
        if target_row is None:
            raise HTTPException(status_code=404, detail="compartment not found")

    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        levels = await effective_levels(ctx.user["id"])
        clearance = levels.top
        visible, hidden = await _visible_and_hidden(
            conn, compartment_id, levels)
        if body.document_names is not None:
            wanted = set(body.document_names)
            visible = [n for n in visible if n in wanted]
        retagged: list[str] = []
        skipped_purged = 0
        for name in visible:
            # CMP-01: never retag (and audit a retag of) a purged document;
            # its orphaned tag is cleared by retire instead.
            if not await _document_exists(name):
                skipped_purged += 1
                continue
            # WP-AC4a: release/retag removes THIS label only — never every
            # label on the document (A-4) — then adds the target, if any.
            await conn.execute(
                text("DELETE FROM document_labels "
                     "WHERE document_name = :n AND compartment_id = :c"),
                {"n": name, "c": str(compartment_id)},
            )
            if target_row is not None:
                await conn.execute(
                    text("INSERT INTO document_labels "
                         "(document_name, compartment_id, tagged_by) "
                         "VALUES (:n, :cid, :uid) ON CONFLICT DO NOTHING"),
                    {"n": name, "cid": target_row["id"],
                     "uid": str(ctx.user["id"])},
                )
            retagged.append(name)
            await audit(
                "document.compartment.updated", actor_user_id=ctx.user["id"],
                ip=ctx.ip, user_agent=ctx.user_agent, success=True,
                target_type="document", target_id=name,
                detail={"filename": name, "from": comp["key"],
                        "to": target_row["key"] if target_row else None,
                        "bulk": True, "bulk_source_compartment": comp["key"]},
            )
    return {"retagged": retagged, "skipped_above_clearance": hidden,
            "skipped_purged": skipped_purged, "target": target_row}


@router.post("/compartments/{compartment_id}/retire")
async def retire_compartment(
    compartment_id: UUIDv,
    ctx: AuthContext = Depends(require("compartments.manage")),
):
    """C6-gamma: the gap this WP closes. document_compartments -> compartments
    is FK RESTRICT (checkpoint_wp_c0.sh SS C), so the database already
    refuses to strand a reference; this endpoint makes that explicit POLICY
    and gives the manager a legitimate way to empty it first (contents +
    retag/release above), rather than a raw kuloko_admin DELETE. Retired is
    terminal: no reactivate (checked above), and active=false keeps it out
    of every picker (D3/D4 unchanged, C6-alpha).

    WP-C6.2 (gamma): the refusal count is now LIVE documents only. Purge
    leaves the document_compartments row behind (no FK to any documents
    table — routers/purge.py never touches this table), so the OLD raw-row
    count could never reach zero once every tagged document had been
    purged — a smaller version of the exact trapdoor C6 existed to close
    (live example: `Indiana Jones.docx` -> `cassie`, purged 2026-08-01,
    audit 16888, tag never cleared). Retiring now CLEARS any orphaned tag
    rows as part of the SAME action, audited by count. Purge behaviour is
    unchanged — the tag surviving purge is harmless once nothing depends on
    it (WP-C6.2-alpha no longer reads it for a purged document), and is
    only ever cleared HERE, on retire, never automatically."""
    async with get_engine().begin() as conn:
        comp = await _compartment_or_404(conn, compartment_id)
        if comp["retired_at"] is not None:
            raise HTTPException(status_code=409, detail="already retired")
        live, orphaned = await _live_and_orphaned_tags(conn, compartment_id)
        if live:
            raise HTTPException(
                status_code=409,
                detail=f"compartment still holds {len(live)} document(s) — "
                       "retag or release them first")
        cleared = 0
        if orphaned:
            result = await conn.execute(
                text("DELETE FROM document_labels WHERE compartment_id = :id"),
                {"id": str(compartment_id)},
            )
            cleared = result.rowcount
        await conn.execute(
            text(
                "UPDATE compartments SET active = false, retired_at = now(), "
                "retired_by = :uid WHERE id = :id"
            ),
            {"uid": str(ctx.user["id"]), "id": str(compartment_id)},
        )
    await audit(
        "compartment.retired", actor_user_id=ctx.user["id"],
        target_type="compartment", target_id=str(compartment_id),
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"key": comp["key"], "label": comp["label"],
                "orphaned_tags_cleared": cleared},
    )
    return {"status": "ok", "active": False, "retired": True,
            "orphaned_tags_cleared": cleared}


@router.get("/upload-profiles")
async def my_upload_profiles(ctx: AuthContext = Depends(require("source.upload"))):
    """WP-AC4b: the upload profiles of the caller's roles — "Upload as…".
    Each lists only default labels the caller may assign; a default the
    caller may not assign is simply left out (D4: never name a need-to-know
    label to a non-holder; δ-2: omitted without explanation)."""
    manager = "compartments.manage" in (ctx.permissions or set())
    async with get_engine().connect() as conn:
        rows = (await conn.execute(
            text("SELECT g.id, g.name, p.default_label_ids FROM role_upload_profiles p "
                 "JOIN groups g ON g.id = p.group_id "
                 "JOIN group_members gm ON gm.group_id = g.id "
                 "WHERE gm.user_id = :u ORDER BY g.name"),
            {"u": str(ctx.user["id"])})).mappings().all()
        assignable = ({r["id"]: r for r in await assignable_compartments(
            conn, ctx.user["id"], manager)}
            if "documents.compartment" in (ctx.permissions or set()) else {})
    out = []
    for r in rows:
        labels = [assignable[str(i)] for i in (r["default_label_ids"] or [])
                  if str(i) in assignable]
        out.append({"group_id": str(r["id"]), "name": r["name"],
                    "default_labels": [{"id": l["id"], "key": l["key"], "label": l["label"]}
                                       for l in labels]})
    return {"profiles": out}

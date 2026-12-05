"""/api/groups — group CRUD, membership, permission grants. Behind
groups.manage; every action audited; permission cache invalidated on change.

Guard rails:
- System groups (All Users, Administrators) are undeletable and unrenameable.
- All Users membership is automatic (every account) — not editable here.
- Administrators cannot be emptied, and its permission set is fixed by seed
  ("All permissions") — both prevent locking every admin out.
- admin_only slugs are grantable ONLY to Administrators (the wireframe's
  greyed-out checkbox, enforced server-side).
"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext
from ..group_guards import (
    EVERYONE_GROUP_NAME,
    is_everyone_group,
    reject_everyone_group,
    reject_system_group,
)
from ..admin_floor import admin_principals, guard_admin_floor
from ..rbac import invalidate_permissions, require

router = APIRouter(prefix="/api/groups", tags=["groups"])


class GroupBody(BaseModel):
    name: str = Field(min_length=2, max_length=128)
    description: str | None = Field(default=None, max_length=512)


class PatchGroupBody(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=128)
    description: str | None = Field(default=None, max_length=512)


class MembersBody(BaseModel):
    user_ids: list[str] = Field(max_length=1000)
    # WP-C4: agent principals hold group membership too (agent_group_members,
    # 0017) — that membership feeds COMPARTMENT resolution only, never
    # permissions or ceilings. None = agent memberships untouched, so callers
    # that only manage users (the existing UI) change nothing.
    agent_ids: list[str] | None = Field(default=None, max_length=1000)


class PermissionsBody(BaseModel):
    slugs: list[str] = Field(max_length=100)


class LevelsBody(BaseModel):
    # WP-AC3a (ε): the group's held SET of levels, as classification codes.
    # Empty = the group grants no level (its members keep the lowest level,
    # which everyone holds, plus whatever their other groups grant).
    codes: list[str] = Field(default_factory=list, max_length=64)


async def _get_group_or_404(group_id: str) -> dict:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(text("SELECT * FROM groups WHERE id = :id"), {"id": group_id})
        ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="group not found")
    return dict(row)


@router.get("")
async def list_groups(ctx: AuthContext = Depends(require("groups.manage"))):
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT g.id, g.name, g.description, g.is_system, "
                    "(SELECT count(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count, "
                    # WP-C5.1: agent members surfaced on the SAME
                    # groups.manage-gated read the editor already uses —
                    # closes the C4 API-only gap without a new endpoint.
                    # Writes stay on the C4 agent_ids PUT below.
                    "coalesce((SELECT jsonb_agg(jsonb_build_object("
                    "    'id', a.id, 'name', a.name) ORDER BY a.name) "
                    "  FROM agent_group_members agm JOIN agents a "
                    "    ON a.id = agm.agent_id "
                    "  WHERE agm.group_id = g.id), CAST('[]' AS jsonb)) AS agent_members, "
                    "coalesce((SELECT array_agg(gp.permission_slug ORDER BY gp.permission_slug) "
                    "  FROM group_permissions gp WHERE gp.group_id = g.id), '{}') AS permissions, "
                    # WP-AC3a: the group's held SET of levels, rank-ordered.
                    "coalesce((SELECT jsonb_agg(jsonb_build_object('code', c.code, "
                    "    'rank', c.rank, 'display_label', c.display_label) ORDER BY c.rank) "
                    "  FROM group_levels gl JOIN classifications c "
                    "    ON c.id = gl.classification_id "
                    "  WHERE gl.group_id = g.id), CAST('[]' AS jsonb)) AS levels, "
                    # WP-UX4 (UX4-ε): the group's compartment grants, READ-ONLY,
                    # on the same groups.manage-gated read — so "what can this
                    # group see?" is one screen instead of two. Same C5.1
                    # precedent as agent_members above: extend the consolidated
                    # endpoint, never mint a second one.
                    #
                    # It rides HERE rather than being read from
                    # /api/compartments/manage deliberately: that endpoint is
                    # gated on compartments.manage, a DIFFERENT delegable slug,
                    # so a groups.manage-only administrator would get a 403 and
                    # the panel would render a misleading empty state.
                    #
                    # NO WRITER IS ADDED. Granting and revoking stay on the C2
                    # editor's PUT/DELETE /compartments/{id}/groups/{gid}:
                    # one write path (UX4-ε, and acceptance line 7 asserts the
                    # absence of a second).
                    "coalesce((SELECT jsonb_agg(jsonb_build_object("
                    "    'id', cm.id, 'key', cm.key, 'label', cm.label) "
                    "  ORDER BY lower(cm.label)) "
                    "  FROM group_compartments gc2 JOIN compartments cm "
                    "    ON cm.id = gc2.compartment_id "
                    "  WHERE gc2.group_id = g.id), CAST('[]' AS jsonb)) AS compartments "
                    "FROM groups g ORDER BY g.is_system DESC, g.name"
                )
            )
        ).mappings().all()
        # WP-UX4 (UX4-α): the grantable permission catalog, from the TABLE.
        #
        # The screen used to render a hardcoded 22-slug map with descriptions
        # restated in the component, so the seven slugs seeded after it was
        # written — compartments.manage, documents.compartment, documents.govern,
        # documents.legalhold, documents.purge, models.manage, policies.manage —
        # could not be granted through the product at all, and "22 granted" was
        # a count of the map rather than of the appliance (hand-check F5).
        #
        # Serving it here means slug 30 appears the day it is seeded: the UI
        # groups what it recognises and renders the rest under "Other". No new
        # route, same groups.manage gate, one round trip.
        catalog = (
            await conn.execute(
                text(
                    "SELECT slug, description, admin_only FROM permissions "
                    "ORDER BY slug"
                )
            )
        ).mappings().all()
    return {
        "groups": [dict(r) for r in rows],
        "permission_catalog": [dict(c) for c in catalog],
    }


@router.post("", status_code=201)
async def create_group(body: GroupBody, ctx: AuthContext = Depends(require("groups.manage"))):
    async with get_engine().begin() as conn:
        exists = (
            await conn.execute(
                text("SELECT 1 FROM groups WHERE lower(name) = lower(:n)"), {"n": body.name}
            )
        ).first()
        if exists:
            raise HTTPException(status_code=409, detail="group name already exists")
        row = (
            await conn.execute(
                text(
                    "INSERT INTO groups (name, description) VALUES (:n, :d) RETURNING id"
                ),
                {"n": body.name, "d": body.description},
            )
        ).first()
    group_id = str(row[0])
    await audit(
        "group.created", actor_user_id=ctx.user["id"], target_type="group",
        target_id=group_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"name": body.name},
    )
    return {"id": group_id, "name": body.name}


@router.patch("/{group_id}")
async def patch_group(
    group_id: str, body: PatchGroupBody, ctx: AuthContext = Depends(require("groups.manage"))
):
    group = await _get_group_or_404(group_id)
    if body.name and group["is_system"]:
        raise HTTPException(status_code=409, detail="system groups cannot be renamed")
    changes: dict = {}
    if body.name is not None:
        changes["name"] = body.name.strip()
        if len(changes["name"]) < 2:
            raise HTTPException(status_code=422, detail="group name too short")
    if body.description is not None:
        # An empty (or blank) description clears it.
        changes["description"] = body.description.strip() or None
    if not changes:
        raise HTTPException(status_code=422, detail="nothing to change")
    sets = ", ".join(f"{k} = :{k}" for k in changes)
    async with get_engine().begin() as conn:
        if "name" in changes:
            # GRP-05: same case-insensitive uniqueness rule as create.
            clash = (
                await conn.execute(
                    text("SELECT 1 FROM groups WHERE lower(name) = lower(:n) AND id <> :id"),
                    {"n": changes["name"], "id": group_id},
                )
            ).first()
            if clash:
                raise HTTPException(status_code=409, detail="group name already exists")
        await conn.execute(
            text(f"UPDATE groups SET {sets} WHERE id = :id"), {**changes, "id": group_id}
        )
    await audit(
        "group.updated", actor_user_id=ctx.user["id"], target_type="group",
        target_id=group_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"name": group["name"], "fields": sorted(changes),
                **({"new_name": changes["name"]} if "name" in changes else {})},
    )
    return {"status": "ok"}


@router.delete("/{group_id}")
async def delete_group(group_id: str, ctx: AuthContext = Depends(require("groups.manage"))):
    group = await _get_group_or_404(group_id)
    if group["is_system"]:
        raise HTTPException(status_code=409, detail="system groups are undeletable")
    async with get_engine().begin() as conn:
        # UX5-α: group_members CASCADEs on this delete, so deleting a granting
        # group removes every administrator it conferred — silently, and with
        # no membership write to notice. Same blind spot as the permissions
        # writer above: is_system protects Administrators and nothing protects
        # a customer group holding the slug.
        floor_before = await admin_principals(conn)
        await conn.execute(text("DELETE FROM groups WHERE id = :id"), {"id": group_id})
        await guard_admin_floor(conn, floor_before)
    await invalidate_permissions()
    await audit(
        "group.deleted", actor_user_id=ctx.user["id"], target_type="group",
        target_id=group_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"name": group["name"]},
    )
    return {"status": "ok"}


@router.put("/{group_id}/members")
async def put_members(
    group_id: str, body: MembersBody, ctx: AuthContext = Depends(require("groups.manage"))
):
    group = await _get_group_or_404(group_id)
    # WP-UX2.1a-0: same two refusals as before, now via the shared predicates
    # instead of string literals. Behaviour is deliberately UNCHANGED here —
    # a populated PUT against Administrators is the intended admin-management
    # path (enumeration writer #4, "as designed").
    reject_everyone_group(
        group, detail="All Users membership is automatic and not editable"
    )
    # "A system group that is not the everyone group" == Administrators today.
    # Expressed structurally so a third system group would inherit the same
    # can't-be-emptied protection rather than silently missing it.
    if group["is_system"] and not is_everyone_group(group) and not body.user_ids:
        raise HTTPException(status_code=409, detail="Administrators cannot be emptied")
    # WP-A1 (A1-δ): the AGENT branch is refused on a system group. user_ids
    # semantics above are deliberately untouched — a populated user PUT against
    # Administrators is still the intended admin-management path.
    #
    # Why: an agent in Administrators inherits admin-level compartment coverage,
    # and Administrators accrues grants over time, so a non-human principal's
    # scope would widen silently as a side effect of unrelated admin work. A
    # dedicated group makes an agent's scope explicit and stable.
    #
    # This does NOT change the coverage model: group membership remains the ONLY
    # route to agent compartment coverage (agent_compartment_set resolves solely
    # via agent_group_members -> group_compartments, there is no agent-grant
    # table, and checkpoint_wp_c4.sh asserts that as correct). It narrows WHICH
    # groups qualify, not the mechanism. Refused before the id validation below
    # so a system group never reveals whether an agent id exists.
    if body.agent_ids is not None:
        reject_system_group(
            group,
            detail="system group agent membership is not editable",
        )
    unique_ids = sorted(set(body.user_ids))
    unique_agent_ids = (sorted(set(body.agent_ids))
                        if body.agent_ids is not None else None)
    async with get_engine().begin() as conn:
        if unique_ids:
            found = (
                await conn.execute(
                    text("SELECT count(*) FROM users WHERE id = ANY(CAST(:ids AS uuid[]))"),
                    {"ids": unique_ids},
                )
            ).scalar_one()
            if found != len(unique_ids):
                raise HTTPException(status_code=422, detail="unknown user id in list")
        if unique_agent_ids:
            found = (
                await conn.execute(
                    text("SELECT count(*) FROM agents WHERE id = ANY(CAST(:ids AS uuid[]))"),
                    {"ids": unique_agent_ids},
                )
            ).scalar_one()
            if found != len(unique_agent_ids):
                raise HTTPException(status_code=422, detail="unknown agent id in list")
        # UX5-α: snapshot the administrator set BEFORE the write, enforce
        # AFTER it, inside this one transaction. The 2026-08-22 lockout came
        # through this exact call.
        floor_before = await admin_principals(conn)
        await conn.execute(
            text("DELETE FROM group_members WHERE group_id = :gid"), {"gid": group_id}
        )
        for uid in unique_ids:
            await conn.execute(
                text("INSERT INTO group_members (group_id, user_id) VALUES (:gid, :uid)"),
                {"gid": group_id, "uid": uid},
            )
        await guard_admin_floor(conn, floor_before)
        if unique_agent_ids is not None:
            await conn.execute(
                text("DELETE FROM agent_group_members WHERE group_id = :gid"),
                {"gid": group_id},
            )
            for aid in unique_agent_ids:
                await conn.execute(
                    text(
                        "INSERT INTO agent_group_members "
                        "(group_id, agent_id, added_by) "
                        "VALUES (:gid, :aid, CAST(:actor AS uuid))"
                    ),
                    {"gid": group_id, "aid": aid, "actor": str(ctx.user["id"])},
                )
        # WP-A1 (A1-β): counts are READ BACK from resulting state, never
        # computed from the request body, so the response cannot diverge from
        # the database even if the write path changes later. (Note for the
        # record: the pre-A1 len()-based counts were not actually wrong — they
        # matched the rows written. What the response still does not do is name
        # the rows it REMOVED, which is the disclosure gap A1's findings log as
        # a follow-up.)
        written_members = (
            await conn.execute(
                text("SELECT count(*) FROM group_members WHERE group_id = :gid"),
                {"gid": group_id},
            )
        ).scalar_one()
        written_agents = (
            await conn.execute(
                text(
                    "SELECT count(*) FROM agent_group_members WHERE group_id = :gid"
                ),
                {"gid": group_id},
            )
        ).scalar_one()
    await invalidate_permissions()
    detail = {"name": group["name"], "member_count": written_members}
    if unique_agent_ids is not None:
        detail["agent_member_count"] = written_agents
    await audit(
        "group.members.updated", actor_user_id=ctx.user["id"], target_type="group",
        target_id=group_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail=detail,
    )
    return {"status": "ok", "member_count": written_members,
            **({"agent_member_count": written_agents}
               if unique_agent_ids is not None else {})}


@router.put("/{group_id}/permissions")
async def put_permissions(
    group_id: str, body: PermissionsBody, ctx: AuthContext = Depends(require("groups.manage"))
):
    group = await _get_group_or_404(group_id)
    # WP-UX2.1a-0 SECURITY FIX. This previously refused Administrators ONLY, by
    # name — so All Users fell through and WROTE (200, audited as a success),
    # letting an actor with groups.manage grant compartments.manage,
    # documents.compartment, classification.downgrade, documents.purge,
    # documents.govern and documents.legalhold to every account on the
    # appliance. Both system groups are refused now: Administrators holds every
    # slug by seed, All Users holds none by seed, and neither is editable.
    reject_system_group(
        group,
        detail=(
            "system group permission sets are fixed by seed and not editable "
            f"({EVERYONE_GROUP_NAME} holds none; Administrators hold every permission "
            "by definition)"
        ),
    )
    slugs = sorted(set(body.slugs))
    async with get_engine().begin() as conn:
        if slugs:
            rows = (
                await conn.execute(
                    text("SELECT slug, admin_only FROM permissions WHERE slug = ANY(:s)"),
                    {"s": slugs},
                )
            ).all()
            known = {r[0]: r[1] for r in rows}
            unknown = [s for s in slugs if s not in known]
            if unknown:
                raise HTTPException(status_code=422, detail=f"unknown slugs: {unknown}")
            # The wireframe's greyed-out checkbox, enforced server-side:
            # admin_only slugs can only ever be held by Administrators.
            admin_only = [s for s in slugs if known[s]]
            if admin_only:
                raise HTTPException(
                    status_code=409,
                    detail=f"admin-only slugs not grantable to this group: {admin_only}",
                )
        # UX5-α: stripping groups.manage from a granting group removes every
        # administrator it confers. reject_system_group above already protects
        # Administrators, so this covers the case that guard cannot see — a
        # CUSTOMER group holding the slug, which is exactly what UX5-δ proposes
        # to create.
        floor_before = await admin_principals(conn)
        await conn.execute(
            text("DELETE FROM group_permissions WHERE group_id = :gid"), {"gid": group_id}
        )
        for slug in slugs:
            await conn.execute(
                text(
                    "INSERT INTO group_permissions (group_id, permission_slug) "
                    "VALUES (:gid, :s)"
                ),
                {"gid": group_id, "s": slug},
            )
        await guard_admin_floor(conn, floor_before)
    await invalidate_permissions()
    await audit(
        "group.permissions.updated", actor_user_id=ctx.user["id"], target_type="group",
        target_id=group_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"name": group["name"], "slugs": slugs},
    )
    return {"status": "ok", "granted": slugs}


@router.put("/{group_id}/levels")
async def put_levels(
    group_id: str, body: LevelsBody, ctx: AuthContext = Depends(require("groups.manage"))
):
    """WP-AC3a (ε): set a group's held SET of levels (Q-3: tags, not a
    ladder). Replaces PUT /ceiling. Levels are cached under the permissions
    version key, so this MUST invalidate it. System groups are refused, as
    their ceilings were (WP-UX2.1a-0)."""
    group = await _get_group_or_404(group_id)
    reject_system_group(
        group, detail="system group clearance ceilings are fixed and not editable"
    )
    wanted = sorted(set(body.codes))
    async with get_engine().begin() as conn:
        rows = (
            await conn.execute(
                text("SELECT id, code FROM classifications WHERE code = ANY(:c) "
                     "AND NOT hidden"),
                {"c": wanted},
            )
        ).all()
        # WP-AC3b (Q-26): a hidden level cannot be granted (it is unhidden
        # first); unknown and hidden get the same refusal.
        if len(rows) != len(wanted):
            raise HTTPException(status_code=422, detail="unknown classification code")
        old = (
            await conn.execute(
                text("SELECT c.code FROM group_levels gl "
                     "JOIN classifications c ON c.id = gl.classification_id "
                     "WHERE gl.group_id = :gid ORDER BY c.rank"),
                {"gid": group_id},
            )
        ).scalars().all()
        await conn.execute(text("DELETE FROM group_levels WHERE group_id = :gid"),
                           {"gid": group_id})
        for cid, _code in rows:
            await conn.execute(
                text("INSERT INTO group_levels (group_id, classification_id, granted_by) "
                     "VALUES (:gid, :cid, :uid) ON CONFLICT DO NOTHING"),
                {"gid": group_id, "cid": str(cid), "uid": str(ctx.user["id"])},
            )
    await invalidate_permissions()
    added = sorted(set(wanted) - set(old))
    removed = sorted(set(old) - set(wanted))
    await audit(
        "group.levels.updated", actor_user_id=ctx.user["id"], target_type="group",
        target_id=group_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"name": group["name"], "old": list(old), "new": wanted,
                "added": added, "removed": removed},
    )
    return {"status": "ok", "levels": wanted}


# ── WP-AC4b: a role's default labels (role_upload_profiles) ──────────────────
# Decision 1: AC4 builds default labels only; document types and extra fields
# arrive with cases (AC5). Set by role managers; read by uploaders through
# GET /api/upload-profiles (routers/compartments.py), which names only labels
# the uploader may assign (D4: a need-to-know default is never named to a
# non-holder).


class UploadProfileBody(BaseModel):
    default_label_ids: list[str] = Field(default_factory=list, max_length=64)


@router.get("/{group_id}/upload-profile")
async def get_upload_profile(group_id: str,
                             ctx: AuthContext = Depends(require("groups.manage"))):
    await _get_group_or_404(group_id)
    async with get_engine().connect() as conn:
        ids = (await conn.execute(
            text("SELECT default_label_ids FROM role_upload_profiles WHERE group_id = :g"),
            {"g": group_id})).scalar() or []
        rows = (await conn.execute(
            text("SELECT id, key, label, visibility FROM compartments "
                 "WHERE id = ANY(:ids) ORDER BY lower(label), key"),
            {"ids": [str(i) for i in ids]})).mappings().all() if ids else []
    return {"group_id": group_id,
            "default_labels": [{**dict(r), "id": str(r["id"])} for r in rows]}


@router.put("/{group_id}/upload-profile")
async def put_upload_profile(group_id: str, body: UploadProfileBody,
                             ctx: AuthContext = Depends(require("groups.manage"))):
    group = await _get_group_or_404(group_id)
    wanted = sorted({i.strip() for i in body.default_label_ids if i.strip()})
    async with get_engine().begin() as conn:
        found = (await conn.execute(
            text("SELECT CAST(id AS text) FROM compartments "
                 "WHERE CAST(id AS text) = ANY(:ids) AND active"),
            {"ids": wanted})).scalars().all() if wanted else []
        if len(found) != len(wanted):
            raise HTTPException(status_code=404, detail="compartment not found")
        old = (await conn.execute(
            text("SELECT default_label_ids FROM role_upload_profiles WHERE group_id = :g"),
            {"g": group_id})).scalar() or []
        await conn.execute(
            text("INSERT INTO role_upload_profiles (group_id, default_label_ids, updated_by) "
                 "VALUES (:g, CAST(:ids AS uuid[]), :u) "
                 "ON CONFLICT (group_id) DO UPDATE SET "
                 "default_label_ids = EXCLUDED.default_label_ids, "
                 "updated_by = EXCLUDED.updated_by, updated_at = now()"),
            {"g": group_id, "ids": wanted, "u": str(ctx.user["id"])})
    await audit(
        "group.upload_profile.updated", actor_user_id=ctx.user["id"], target_type="group",
        target_id=group_id, ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"name": group["name"], "old": sorted(str(i) for i in old), "new": wanted},
    )
    return {"status": "ok", "default_label_ids": wanted}

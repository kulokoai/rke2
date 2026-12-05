"""WP-AC5a — restricted cases: case types, cases, membership, copy-in, the
label-gap warning, the custodian list and server notices.

docs/WP-AC5_RestrictedCases_Kickoff.md §3, §4 steps 3-7; AC0 design §3.1-§3.6,
§4 rows 10, 11, 17, 20, 31, §5 (b), (c), (d), (g), §7.

This router WRITES cases. It does not decide who may SEE a document: a
restricted case is enforced as one more need-to-know token in the single
coverage predicate (access.py / compartments.py), so every existing gate
already hides case documents from non-members. What lives here:

- Existence is a membership fact. Every /api/cases/{handle} route answers a
  non-member exactly as it answers a handle that does not exist: 404
  "case not found" (D4). Administrators get no exception (§3.2).
- Case NAMES go only to members. Custodians see handles, owners, members and
  state, never names or documents (Q-5). Audit rows carry the case id and
  handle, never the name (§3.3), and are case-scoped (Q-15).
- Membership is soft: removal sets removed_at/by; the rows are the history.
- A subject can never be a member (Q-18, write-time guard).
- No restricted case is created while no active user holds cases.custodian
  (Q-5 safeguard 3).
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from ..profile import CASES_OFF, cases_enabled
from ..access import (creatable_case_types, custodian_exists, labels_only,
                      member_case_by_handle)
from ..audit import audit
from ..case_rules import is_handle, label_gap, new_handle, subject_conflicts
from ..compartments import (assignable_compartments, user_compartment_set,
                            visible_names)
from ..db import get_engine
from ..deps import AuthContext, CurrentUser
from ..document_identity import display_names, mint_unused
from ..governance import parent_of
from ..rbac import effective_levels, effective_permissions, require
from .documents import _BASE, _SUBDIRS, _visible_gate
from .gateway import ingest_document

router = APIRouter(prefix="/api", tags=["cases"])

CASE_NOT_FOUND = "case not found"
NEED_CUSTODIAN = "Restricted cases need a custodian. Ask your administrator."
SUBJECT_REFUSAL = "A subject of a case cannot be one of its members."
MOVE_REFUSAL = "Its uploader is not on this case; copy it instead."


# ── helpers ──────────────────────────────────────────────────────────────


def _case_404() -> HTTPException:
    return HTTPException(status_code=404, detail=CASE_NOT_FOUND)


async def _member_case(conn, ctx: AuthContext, handle: str,
                       states=("open", "closed")) -> dict:
    """The case IF the caller is an active member and it is in `states`.
    Malformed, missing, not a member, wrong state: one 404."""
    if not is_handle(handle):
        raise _case_404()
    case = await member_case_by_handle(conn, ctx.user["id"], handle, states=states)
    if case is None:
        raise _case_404()
    return case


def _is_manager(case: dict, ctx: AuthContext) -> bool:
    return str(ctx.user["id"]) in _managers(case)


def _require_manager(case: dict, ctx: AuthContext) -> None:
    # The caller is a member (they know the case exists), so a plain 403.
    if not _is_manager(case, ctx):
        raise HTTPException(status_code=403,
                            detail="Only the case owner or deputy can do this.")


def _managers(case: dict) -> set[str]:
    """The owner and deputy ids (those set)."""
    return {str(i) for i in (case["owner_user_id"], case["deputy_user_id"]) if i}


def _person(row) -> str:
    return row["display_name"] or row["username"]


async def _users(conn, ids) -> dict[str, dict]:
    wanted = sorted({str(i) for i in ids if i})
    if not wanted:
        return {}
    rows = (
        await conn.execute(
            text("SELECT id, username, display_name, is_active FROM users "
                 "WHERE id = ANY(CAST(:ids AS uuid[]))"),
            {"ids": wanted},
        )
    ).mappings().all()
    return {str(r["id"]): {"id": str(r["id"]), "name": _person(r),
                           "username": r["username"], "is_active": r["is_active"]}
            for r in rows}


async def notify(conn, recipients, kind: str, case_id, body: dict) -> None:
    """Q-20: one server notice per distinct recipient, for the existing bell.
    The CALLER chooses the body: the case name only for members, the handle
    only for custodians (AC0 §4 row 11)."""
    for uid in sorted({str(r) for r in recipients if r}):
        await conn.execute(
            text("INSERT INTO notices (recipient_user_id, kind, case_id, body) "
                 "VALUES (:u, :k, :c, CAST(:b AS jsonb))"),
            {"u": uid, "k": kind, "c": str(case_id) if case_id else None,
             "b": json.dumps(body, default=str)},
        )


async def _active_member_ids(conn, case_id) -> list[str]:
    rows = (
        await conn.execute(
            text("SELECT user_id FROM case_members "
                 "WHERE case_id = :c AND removed_at IS NULL"),
            {"c": str(case_id)},
        )
    ).all()
    return [str(r[0]) for r in rows]


async def _active_subject_ids(conn, case_id) -> list[str]:
    rows = (
        await conn.execute(
            text("SELECT user_id FROM case_subjects "
                 "WHERE case_id = :c AND removed_at IS NULL"),
            {"c": str(case_id)},
        )
    ).all()
    return [str(r[0]) for r in rows]


# ── Case types (groups.manage; Q-23) ─────────────────────────────────────


class CaseTypeBody(BaseModel):
    name: str = Field(min_length=2, max_length=128)
    restricted: bool = True
    review_interval_days: int | None = Field(default=None, ge=1, le=3650)


class CaseTypeRolesBody(BaseModel):
    group_ids: list[UUID] = Field(default_factory=list, max_length=200)


@router.get("/case-types")
async def list_case_types(ctx: AuthContext = Depends(require("groups.manage"))):
    """Every case type with the roles that may create it. Case-type names
    are not secret (AC0 §3.3); no case is named or counted here."""
    async with get_engine().connect() as conn:
        types = (
            await conn.execute(
                text("SELECT id, name, restricted, review_interval_days, active, created_at "
                     "FROM case_types ORDER BY name")
            )
        ).mappings().all()
        roles = (
            await conn.execute(
                text("SELECT r.case_type_id, g.id, g.name FROM case_type_roles r "
                     "JOIN groups g ON g.id = r.group_id ORDER BY g.name")
            )
        ).all()
    by_type: dict[str, list[dict]] = {}
    for r in roles:
        by_type.setdefault(str(r[0]), []).append({"id": str(r[1]), "name": r[2]})
    return {"case_types": [
        {"id": str(t["id"]), "name": t["name"], "restricted": t["restricted"],
         "review_interval_days": t["review_interval_days"], "active": t["active"],
         "created_at": t["created_at"].isoformat(),
         "roles": by_type.get(str(t["id"]), [])}
        for t in types]}


@router.get("/case-types/creatable")
async def creatable_types(ctx: AuthContext = Depends(require("cases.create"))):
    """The types the caller's roles may create ("New restricted case…")."""
    async with get_engine().connect() as conn:
        return {"case_types": await creatable_case_types(conn, ctx.user["id"])}


@router.post("/case-types", status_code=201)
async def create_case_type(body: CaseTypeBody,
                           ctx: AuthContext = Depends(require("groups.manage"))):
    name = body.name.strip()
    try:
        async with get_engine().begin() as conn:
            row = (
                await conn.execute(
                    text("INSERT INTO case_types (name, restricted, review_interval_days, "
                         "created_by) VALUES (:n, :r, :d, :u) RETURNING id"),
                    {"n": name, "r": body.restricted, "d": body.review_interval_days,
                     "u": str(ctx.user["id"])},
                )
            ).first()
    except IntegrityError:
        raise HTTPException(status_code=409, detail="A case type with this name already exists.")
    await audit("case_type.created", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, target_type="case_type", target_id=str(row[0]),
                detail={"name": name, "restricted": body.restricted,
                        "review_interval_days": body.review_interval_days})
    return {"id": str(row[0]), "name": name, "restricted": body.restricted,
            "review_interval_days": body.review_interval_days, "active": True}


async def _case_type_or_404(conn, type_id: UUID) -> dict:
    row = (
        await conn.execute(text("SELECT * FROM case_types WHERE id = :id"),
                           {"id": str(type_id)})
    ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="case type not found")
    return dict(row)


@router.put("/case-types/{type_id}/roles")
async def put_case_type_roles(type_id: UUID, body: CaseTypeRolesBody,
                              ctx: AuthContext = Depends(require("groups.manage"))):
    """Replace the roles (groups) that may create cases of this type. They
    also need cases.create."""
    gids = sorted({str(g) for g in body.group_ids})
    async with get_engine().begin() as conn:
        ctype = await _case_type_or_404(conn, type_id)
        if gids:
            found = {str(r[0]) for r in (await conn.execute(
                text("SELECT id FROM groups WHERE id = ANY(CAST(:ids AS uuid[]))"),
                {"ids": gids})).all()}
            if found != set(gids):
                raise HTTPException(status_code=422, detail="unknown group")
        await conn.execute(text("DELETE FROM case_type_roles WHERE case_type_id = :t"),
                           {"t": str(type_id)})
        for g in gids:
            await conn.execute(
                text("INSERT INTO case_type_roles (case_type_id, group_id) VALUES (:t, :g)"),
                {"t": str(type_id), "g": g})
    await audit("case_type.roles.updated", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, target_type="case_type", target_id=str(type_id),
                detail={"name": ctype["name"], "group_ids": gids})
    return {"id": str(type_id), "group_ids": gids}


async def _set_type_active(type_id: UUID, active: bool, ctx: AuthContext) -> dict:
    async with get_engine().begin() as conn:
        ctype = await _case_type_or_404(conn, type_id)
        await conn.execute(text("UPDATE case_types SET active = :a WHERE id = :id"),
                           {"a": active, "id": str(type_id)})
    await audit("case_type.activated" if active else "case_type.deactivated",
                actor_user_id=ctx.user["id"], ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case_type", target_id=str(type_id),
                detail={"name": ctype["name"]})
    return {"id": str(type_id), "active": active}


@router.post("/case-types/{type_id}/deactivate")
async def deactivate_case_type(type_id: UUID,
                               ctx: AuthContext = Depends(require("groups.manage"))):
    """No delete (never hard-delete): a deactivated type creates no new
    cases; existing cases of it are unaffected."""
    return await _set_type_active(type_id, False, ctx)


@router.post("/case-types/{type_id}/activate")
async def activate_case_type(type_id: UUID,
                             ctx: AuthContext = Depends(require("groups.manage"))):
    return await _set_type_active(type_id, True, ctx)


# ── Cases ────────────────────────────────────────────────────────────────


class CreateCaseBody(BaseModel):
    case_type_id: UUID
    name: str = Field(min_length=1, max_length=200)
    deputy_user_id: UUID | None = None
    member_user_ids: list[UUID] = Field(default_factory=list, max_length=200)
    subject_user_ids: list[UUID] = Field(default_factory=list, max_length=200)


@router.post("/cases", status_code=201)
async def create_case(body: CreateCaseBody,
                      ctx: AuthContext = Depends(require("cases.create"))):
    """Create a restricted case. The creator becomes its owner and a member;
    the deputy (if any) becomes a member too. Refused while no custodian
    exists (Q-5 safeguard 3)."""
    uid = str(ctx.user["id"])
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="A case needs a name.")
    deputy = str(body.deputy_user_id) if body.deputy_user_id else None
    if deputy == uid:
        raise HTTPException(status_code=422,
                            detail="The deputy must be someone other than the owner.")
    members = {uid} | {str(m) for m in body.member_user_ids} | ({deputy} if deputy else set())
    subjects = {str(s) for s in body.subject_user_ids}

    async with get_engine().begin() as conn:
        ctype = (
            await conn.execute(
                text("SELECT id, name, restricted FROM case_types WHERE id = :id AND active"),
                {"id": str(body.case_type_id)},
            )
        ).mappings().first()
        if ctype is None:
            raise HTTPException(status_code=404, detail="case type not found")
        if not ctype["restricted"]:
            # Folders (unrestricted cases) are AC7.
            raise HTTPException(status_code=422,
                                detail="Only restricted case types can be used for now.")
        if str(ctype["id"]) not in {t["id"] for t in await creatable_case_types(conn, uid)}:
            raise HTTPException(status_code=403,
                                detail="Your role may not create cases of this type.")
        # WP-AC5F-1 (§3.3): the switch refuses creating a case; it never
        # changes who may see an existing document.
        if not await cases_enabled(conn):
            raise HTTPException(status_code=409, detail=CASES_OFF)
        if not await custodian_exists(conn):
            raise HTTPException(status_code=409, detail=NEED_CUSTODIAN)
        people = await _users(conn, members | subjects)
        if any(p not in people or not people[p]["is_active"] for p in members | subjects):
            raise HTTPException(status_code=422, detail="unknown user")
        if subject_conflicts(members, subjects):
            raise HTTPException(status_code=409, detail=SUBJECT_REFUSAL)

        case_id = handle = None
        for _ in range(8):
            handle = new_handle()
            row = (
                await conn.execute(
                    text("INSERT INTO cases (case_type_id, handle, name, restricted, state, "
                         "owner_user_id, deputy_user_id, created_by, review_due) "
                         "VALUES (:t, :h, :n, :r, 'open', :o, :d, :o, "
                         "now() + make_interval(days => :days)) "
                         "ON CONFLICT (handle) DO NOTHING RETURNING id"),
                    {"t": str(ctype["id"]), "h": handle, "n": name,
                     "r": ctype["restricted"], "o": uid, "d": deputy,
                     "days": await _review_days(conn, ctype["id"])},
                )
            ).first()
            if row is not None:
                case_id = str(row[0])
                break
        if case_id is None:
            raise HTTPException(status_code=503, detail="could not allocate a case handle")
        for m in sorted(members):
            await conn.execute(
                text("INSERT INTO case_members (case_id, user_id, added_by) "
                     "VALUES (:c, :u, :by)"),
                {"c": case_id, "u": m, "by": uid})
        for s in sorted(subjects):
            await conn.execute(
                text("INSERT INTO case_subjects (case_id, user_id, added_by) "
                     "VALUES (:c, :u, :by)"),
                {"c": case_id, "u": s, "by": uid})
        await notify(conn, members - {uid}, "case.added", case_id,
                     {"case": name, "handle": handle, "by": _person(ctx.user)})

    # AC0 §3.3: id and handle only — never the case name.
    await audit("case.created", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=case_id, scope_case_ids=[case_id],
                detail={"handle": handle, "case_type_id": str(ctype["id"]),
                        "owner_user_id": uid, "deputy_user_id": deputy,
                        "member_user_ids": sorted(members),
                        "subject_count": len(subjects)})
    return {"handle": handle, "name": name, "state": "open"}


@router.get("/cases/mine")
async def my_cases(ctx: CurrentUser):
    """Open and closed restricted cases the caller is an active member of."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT k.handle, k.name, k.state, t.name AS type_name, "
                    "k.owner_user_id, k.deputy_user_id, k.created_at, k.review_due, "
                    "(SELECT count(*) FROM case_members x "
                    "  WHERE x.case_id = k.id AND x.removed_at IS NULL) AS member_count "
                    "FROM case_members m JOIN cases k ON k.id = m.case_id "
                    "JOIN case_types t ON t.id = k.case_type_id "
                    "WHERE m.user_id = :u AND m.removed_at IS NULL AND k.restricted "
                    "AND k.state IN ('open', 'closed') "
                    "ORDER BY k.state, lower(k.name), k.handle"
                ),
                {"u": str(ctx.user["id"])},
            )
        ).mappings().all()
        people = await _users(conn, [r["owner_user_id"] for r in rows]
                              + [r["deputy_user_id"] for r in rows])
    return {"cases": [
        {"handle": r["handle"], "name": r["name"], "type": r["type_name"],
         "state": r["state"],
         "owner": people.get(str(r["owner_user_id"]), {}).get("name"),
         "deputy": people.get(str(r["deputy_user_id"]), {}).get("name"),
         "member_count": int(r["member_count"]),
         "created_at": r["created_at"].isoformat(),
         **_review_fields(r["review_due"], r["state"])}
        for r in rows]}


@router.get("/cases/people")
async def case_people(ctx: CurrentUser):
    """WP-AC5b: the people picker for "New restricted case…" and Add member —
    id and name of ACTIVE users only (the owner-candidates idiom, not
    /api/users). Answered to holders of cases.create or (WP-AC6, the
    emergency-access picker) cases.custodian, and to the owner or deputy of
    an open restricted case; everyone else a plain 403 (the caller already
    knows whether they manage a case, so this is no oracle)."""
    uid = str(ctx.user["id"])
    async with get_engine().connect() as conn:
        perms = await effective_permissions(uid)
        allowed = "cases.create" in perms or "cases.custodian" in perms
        if not allowed:
            allowed = (await conn.execute(
                text("SELECT 1 FROM cases WHERE restricted AND state = 'open' "
                     "AND (owner_user_id = :u OR deputy_user_id = :u) LIMIT 1"),
                {"u": uid})).first() is not None
        if not allowed:
            raise HTTPException(status_code=403, detail="Not permitted.")
        rows = (
            await conn.execute(
                text("SELECT id, username, display_name, is_active FROM users "
                     "WHERE is_active ORDER BY lower(coalesce(display_name, username))")
            )
        ).mappings().all()
    return {"people": [{"id": str(r["id"]), "name": _person(r), "username": r["username"]}
                       for r in rows]}


@router.get("/cases/{handle}")
async def get_case(handle: str, ctx: CurrentUser):
    """The case page (members only): details, members, subjects, and the
    case's documents the caller can see (a member who lacks a document's
    level or a label does not see it, variant g — nor its name here)."""
    uid = str(ctx.user["id"])
    async with get_engine().connect() as conn:
        case = await _member_case(conn, ctx, handle)
        cid = str(case["id"])
        type_name = (await conn.execute(
            text("SELECT name FROM case_types WHERE id = :t"),
            {"t": str(case["case_type_id"])})).scalar_one()
        mrows = (
            await conn.execute(
                text("SELECT user_id, added_by, added_at, added_reason, emergency "
                     "FROM case_members WHERE case_id = :c AND removed_at IS NULL "
                     "ORDER BY added_at"),
                {"c": cid},
            )
        ).mappings().all()
        srows = (
            await conn.execute(
                text("SELECT user_id, added_at FROM case_subjects "
                     "WHERE case_id = :c AND removed_at IS NULL ORDER BY added_at"),
                {"c": cid},
            )
        ).mappings().all()
        drows = (
            await conn.execute(
                text("SELECT document_name, mode, source_document_name, assigned_by, "
                     "assigned_at FROM case_documents "
                     "WHERE case_id = :c AND removed_at IS NULL ORDER BY assigned_at"),
                {"c": cid},
            )
        ).mappings().all()
        levels = await effective_levels(uid)
        allowed = await user_compartment_set(uid)
        names = [d["document_name"] for d in drows]
        sources = [d["source_document_name"] for d in drows if d["source_document_name"]]
        seen = set(await visible_names(conn, names + sources, levels, allowed))
        disp = await display_names(conn, sorted(seen))
        people = await _users(
            conn, [case["owner_user_id"], case["deputy_user_id"]]
            + [m["user_id"] for m in mrows] + [m["added_by"] for m in mrows]
            + [s["user_id"] for s in srows] + [d["assigned_by"] for d in drows])

    def who(i):
        p = people.get(str(i)) if i else None
        return {"id": p["id"], "name": p["name"], "active": p["is_active"]} if p else None

    role = ("owner" if uid == str(case["owner_user_id"])
            else "deputy" if uid == str(case["deputy_user_id"]) else "member")
    return {
        "handle": case["handle"], "name": case["name"], "type": type_name,
        "state": case["state"], "created_at": case["created_at"].isoformat(),
        "owner": who(case["owner_user_id"]), "deputy": who(case["deputy_user_id"]),
        "my_role": role,
        **_review_fields(case.get("review_due"), case["state"]),
        "members": [{**(who(m["user_id"]) or {}), "added_at": m["added_at"].isoformat(),
                     "added_by": (who(m["added_by"]) or {}).get("name"),
                     "added_reason": m["added_reason"], "emergency": m["emergency"]}
                    for m in mrows],
        "subjects": [{**(who(s["user_id"]) or {}), "added_at": s["added_at"].isoformat()}
                     for s in srows],
        "documents": [
            {"document": d["document_name"],
             "display_name": disp.get(d["document_name"], d["document_name"]),
             "mode": d["mode"],
             # A copy's source is named only if the caller can see it.
             "source_display_name": (disp.get(d["source_document_name"])
                                     if d["source_document_name"] in seen else None),
             "assigned_at": d["assigned_at"].isoformat(),
             "assigned_by": (who(d["assigned_by"]) or {}).get("name")}
            for d in drows if d["document_name"] in seen],
    }


@router.get("/cases/{handle}/history")
async def case_access_history(handle: str, ctx: CurrentUser):
    """WP-AC5b: who could see the case when — every membership row, current
    and removed, oldest first (the rows ARE the history, AC0 §3.3). Members
    only; anyone else the uniform case 404. Emergency additions carry their
    reason (AC0 §5 f)."""
    async with get_engine().connect() as conn:
        case = await _member_case(conn, ctx, handle)
        rows = (
            await conn.execute(
                text("SELECT user_id, added_by, added_at, added_reason, emergency, "
                     "removed_at, removed_by FROM case_members WHERE case_id = :c "
                     "ORDER BY added_at, removed_at NULLS LAST"),
                {"c": str(case["id"])},
            )
        ).mappings().all()
        people = await _users(conn, [r["user_id"] for r in rows]
                              + [r["added_by"] for r in rows]
                              + [r["removed_by"] for r in rows])

    def name(i):
        return people.get(str(i), {}).get("name") if i else None

    return {"handle": case["handle"], "history": [
        {"member": name(r["user_id"]), "added_at": r["added_at"].isoformat(),
         "added_by": name(r["added_by"]), "reason": r["added_reason"],
         "emergency": r["emergency"],
         "removed_at": r["removed_at"].isoformat() if r["removed_at"] else None,
         "removed_by": name(r["removed_by"])}
        for r in rows]}


# ── Membership (owner or deputy) ─────────────────────────────────────────


class MemberBody(BaseModel):
    user_id: UUID


@router.post("/cases/{handle}/members", status_code=201)
async def add_member(handle: str, body: MemberBody, ctx: CurrentUser):
    """Owner or deputy adds a member to an OPEN case (closed cases take no new
    members, AC0 §5 e). A subject can never be added (Q-18)."""
    uid = str(ctx.user["id"])
    target = str(body.user_id)
    async with get_engine().begin() as conn:
        case = await _member_case(conn, ctx, handle, states=("open",))
        _require_manager(case, ctx)
        cid = str(case["id"])
        people = await _users(conn, [target])
        if target not in people or not people[target]["is_active"]:
            raise HTTPException(status_code=422, detail="unknown user")
        if target in await _active_subject_ids(conn, cid):
            raise HTTPException(status_code=409, detail=SUBJECT_REFUSAL)
        if target in await _active_member_ids(conn, cid):
            raise HTTPException(status_code=409, detail="Already a member of this case.")
        await conn.execute(
            text("INSERT INTO case_members (case_id, user_id, added_by) VALUES (:c, :u, :by)"),
            {"c": cid, "u": target, "by": uid})
        await notify(conn, [target], "case.added", cid,
                     {"case": case["name"], "handle": case["handle"], "by": _person(ctx.user)})
        await notify(conn, _managers(case) - {uid, target}, "case.member_added", cid,
                     {"case": case["name"], "handle": case["handle"],
                      "member": people[target]["name"], "by": _person(ctx.user)})
    await audit("case.member.added", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "user_id": target})
    return {"handle": case["handle"], "user_id": target, "member": True}


@router.delete("/cases/{handle}/members/{user_id}")
async def remove_member(handle: str, user_id: UUID, ctx: CurrentUser):
    """Owner or deputy removes a member (soft: removed_at/by; the row stays
    as history). The owner cannot be removed (owner continuity is AC6).
    Removing the deputy also clears the deputy seat."""
    uid = str(ctx.user["id"])
    target = str(user_id)
    async with get_engine().begin() as conn:
        case = await _member_case(conn, ctx, handle)
        _require_manager(case, ctx)
        cid = str(case["id"])
        if target == str(case["owner_user_id"]):
            raise HTTPException(status_code=409, detail="The owner cannot be removed.")
        done = await conn.execute(
            text("UPDATE case_members SET removed_at = now(), removed_by = :by "
                 "WHERE case_id = :c AND user_id = :u AND removed_at IS NULL"),
            {"c": cid, "u": target, "by": uid})
        if done.rowcount != 1:
            raise HTTPException(status_code=404, detail="member not found")
        if target == str(case["deputy_user_id"]):
            await conn.execute(text("UPDATE cases SET deputy_user_id = NULL WHERE id = :c"),
                               {"c": cid})
        people = await _users(conn, [target])
        # AC0 §5 (c): the removed member is told (she already knows; not an oracle).
        await notify(conn, [target] if target != uid else [], "case.removed", cid,
                     {"case": case["name"], "handle": case["handle"]})
        await notify(conn, _managers(case) - {uid, target}, "case.member_removed", cid,
                     {"case": case["name"], "handle": case["handle"],
                      "member": people.get(target, {}).get("name"), "by": _person(ctx.user)})
    await audit("case.member.removed", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "user_id": target})
    return {"handle": case["handle"], "user_id": target, "member": False}


# ── Label-gap warning (Q-17, AC0 §5 g) ───────────────────────────────────


@router.get("/cases/{handle}/gap")
async def label_gap_warning(handle: str, ctx: CurrentUser,
                            classification: str | None = Query(default=None, min_length=1,
                                                               max_length=64),
                            rank: int | None = Query(default=None),
                            labels: list[str] = Query(default=[]),
                            label_keys: list[str] = Query(default=[])):
    """The members who would NOT see a document of this level and labels,
    named, with what each lacks — shown to the uploader before submitting.
    Labels must be ones the caller may assign or holds (else the uniform
    label 404: this must not become a way to read need-to-know names).

    WP-AC5b: the desktop's review dialog knows a level by `rank` and labels
    by `label_keys` (Prep contract); the web upload screen sends `classification`
    (code) and `labels` (ids). Either form; keys resolve to ids first."""
    uid = str(ctx.user["id"])
    wanted = sorted({str(x) for x in labels if str(x).strip()})
    keys = sorted({str(k) for k in label_keys if str(k).strip()})
    if classification is None and rank is None:
        raise HTTPException(status_code=422, detail="classification or rank is required")
    async with get_engine().connect() as conn:
        case = await _member_case(conn, ctx, handle)
        if classification is not None:
            level_q = ("SELECT code, display_label FROM classifications WHERE code = :c",
                       {"c": classification})
        else:
            level_q = ("SELECT code, display_label FROM classifications WHERE rank = :r",
                       {"r": rank})
        level = (await conn.execute(text(level_q[0]), level_q[1])).mappings().first()
        if level is None:
            raise HTTPException(status_code=422, detail="unknown classification")
        if keys:
            by_key = {r[0]: str(r[1]) for r in (await conn.execute(
                text("SELECT key, id FROM compartments WHERE key = ANY(:k)"),
                {"k": keys})).all()}
            if set(by_key) != set(keys):
                raise HTTPException(status_code=404, detail="compartment not found")
            wanted = sorted(set(wanted) | set(by_key.values()))
        lab_rows: list[dict] = []
        if wanted:
            perms = await effective_permissions(uid)
            mine = {r["id"]: r for r in await assignable_compartments(
                conn, uid, "compartments.manage" in perms)}
            held = set(labels_only(await user_compartment_set(uid)))
            if any(w not in mine and w not in held for w in wanted):
                raise HTTPException(status_code=404, detail="compartment not found")
            rows = (
                await conn.execute(
                    text("SELECT id, label FROM compartments "
                         "WHERE CAST(id AS text) = ANY(:ids) ORDER BY lower(label)"),
                    {"ids": wanted},
                )
            ).mappings().all()
            lab_rows = [{"id": str(r["id"]), "label": r["label"]} for r in rows]
        member_ids = await _active_member_ids(conn, str(case["id"]))
        people = await _users(conn, member_ids)
    members = []
    for m in member_ids:
        lv = await effective_levels(m)
        members.append({"name": people.get(m, {}).get("name") or m,
                        "levels": set(lv.codes),
                        "labels": set(labels_only(await user_compartment_set(m)))})
    members.sort(key=lambda x: x["name"].lower())
    gap = label_gap(members, {"code": level["code"],
                              "label": level["display_label"] or level["code"]}, lab_rows)
    return {"missing": gap, "member_count": len(members)}


# ── Copy-in / move (Q-7, AC0 §5 b) ───────────────────────────────────────


class CaseDocumentBody(BaseModel):
    document: str = Field(min_length=1, max_length=255)
    mode: Literal["copy", "moved"] = "copy"


def _stored_original(name: str) -> Path | None:
    """The stored original's bytes, where documents.reingest finds them."""
    for sub in _SUBDIRS:
        candidate = (_BASE / sub / name).resolve()
        if str(candidate).startswith(str(_BASE)) and candidate.is_file():
            return candidate
    return None


@router.post("/cases/{handle}/documents", status_code=201)
async def add_case_document(handle: str, body: CaseDocumentBody,
                            ctx: AuthContext = Depends(require("source.upload"))):
    """Put an existing document the caller can see into an OPEN case.

    copy (default; any member who may upload): a NEW document — fresh
    identity, the original's level and labels, restricted to the case,
    source identity and sha256 recorded. The original is untouched, so its
    uploader (perhaps the subject) sees nothing vanish and can still purge it.

    moved (owner or deputy only — it narrows who can see the ORIGINAL): the
    original identity itself joins the case, and only when its uploader is
    an active member of the case."""
    uid = str(ctx.user["id"])
    name = body.document.strip()
    if Path(name).name != name or name.startswith("."):
        raise HTTPException(status_code=404, detail="document not found")
    async with get_engine().connect() as conn:
        case = await _member_case(conn, ctx, handle, states=("open",))
    cid = str(case["id"])
    if body.mode == "moved":
        _require_manager(case, ctx)
    # The caller must be able to see the original (level, labels, cases,
    # existence) — the uniform document 404 otherwise.
    await _visible_gate(name, name, ctx, "case.document.add")

    if body.mode == "moved":
        async with get_engine().begin() as conn:
            uploader = (
                await conn.execute(
                    text("SELECT COALESCE(d.first_uploaded_by, dc.classified_by) "
                         "FROM document_classifications dc "
                         "LEFT JOIN documents d ON d.document_name = dc.document_name "
                         "WHERE dc.document_name = :n"),
                    {"n": name},
                )
            ).scalar()
            if uploader is None or str(uploader) not in await _active_member_ids(conn, cid):
                raise HTTPException(status_code=409, detail=MOVE_REFUSAL)
            wrote = await conn.execute(
                text("INSERT INTO case_documents (case_id, document_name, mode, assigned_by) "
                     "SELECT :c, :n, 'moved', :u WHERE NOT EXISTS ("
                     "  SELECT 1 FROM case_documents WHERE case_id = :c "
                     "  AND document_name = :n AND removed_at IS NULL)"),
                {"c": cid, "n": name, "u": uid})
            if wrote.rowcount != 1:
                raise HTTPException(status_code=409, detail="Already in this case.")
        await audit("case.document.moved", actor_user_id=uid, ip=ctx.ip,
                    user_agent=ctx.user_agent, target_type="case", target_id=cid,
                    scope_case_ids=[cid],
                    detail={"handle": case["handle"], "document": name})
        return {"handle": case["handle"], "document": name, "mode": "moved"}

    # mode == copy
    async with get_engine().connect() as conn:
        code = (
            await conn.execute(
                text("SELECT c.code FROM document_classifications dc "
                     "JOIN classifications c ON c.id = dc.classification_id "
                     "WHERE dc.document_name = :n"),
                {"n": name},
            )
        ).scalar()
        label_ids = [str(r[0]) for r in (await conn.execute(
            text("SELECT DISTINCT compartment_id FROM document_labels "
                 "WHERE document_name = ANY(:names)"),
            {"names": sorted({name, parent_of(name)})})).all()]
        display = (await display_names(conn, [name])).get(name, name)
    if code is None:
        raise HTTPException(status_code=409,
                            detail="This document has no recorded classification. "
                                   "Upload it again to choose one.")
    found = _stored_original(name)
    if found is None:
        raise HTTPException(status_code=409,
                            detail="The original file is not kept on the appliance. "
                                   "Upload it into the case instead.")
    hasher = hashlib.sha256()
    with found.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            hasher.update(chunk)
    source_sha = hasher.hexdigest()
    async with get_engine().connect() as conn:
        identity = await mint_unused(conn, display)
    with found.open("rb") as fh:
        upstream = await ingest_document(
            UploadFile(file=fh, filename=display), ctx=ctx, identity=identity,
            inherit={"classification_code": code, "label_ids": label_ids},
            case_handle=case["handle"], case_copy_of=(name, source_sha))
    ok = upstream.status_code < 400
    await audit("case.document.copied", actor_user_id=uid, ip=ctx.ip,
                user_agent=ctx.user_agent, success=ok, target_type="case", target_id=cid,
                scope_case_ids=[cid],
                detail={"handle": case["handle"], "document": identity,
                        "source_document_name": name, "source_sha256": source_sha,
                        "status": upstream.status_code})
    if not ok:
        raise HTTPException(status_code=503, detail="pipeline unavailable")
    return {"handle": case["handle"], "document": identity, "display_name": display,
            "mode": "copy"}


# ── Custodian (Q-5): handles, owners, members, state — never names ──────


@router.get("/custodian/cases")
async def custodian_cases(ctx: AuthContext = Depends(require("cases.custodian"))):
    """Every restricted case as a custodian sees it: handle, type, state,
    owner, deputy, members, created. No case name, no documents, no subjects
    (AC0 §3.1, §5 cast: "RC-7F3K · owner Hana · 4 members · open")."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT k.id, k.handle, k.state, k.owner_user_id, k.deputy_user_id, "
                     "k.created_at, k.review_due, t.name AS type_name FROM cases k "
                     "JOIN case_types t ON t.id = k.case_type_id "
                     "WHERE k.restricted ORDER BY k.created_at DESC")
            )
        ).mappings().all()
        mrows = (
            await conn.execute(
                text("SELECT m.case_id, m.user_id FROM case_members m "
                     "JOIN cases k ON k.id = m.case_id "
                     "WHERE k.restricted AND m.removed_at IS NULL")
            )
        ).all()
        people = await _users(conn, [r["owner_user_id"] for r in rows]
                              + [r["deputy_user_id"] for r in rows]
                              + [m[1] for m in mrows])
    by_case: dict[str, list[str]] = {}
    for m in mrows:
        by_case.setdefault(str(m[0]), []).append(people.get(str(m[1]), {}).get("name") or "")
    return {"cases": [
        {"handle": r["handle"], "type": r["type_name"], "state": r["state"],
         "owner": people.get(str(r["owner_user_id"]), {}).get("name"),
         "deputy": people.get(str(r["deputy_user_id"]), {}).get("name"),
         "members": sorted(by_case.get(str(r["id"]), []), key=str.lower),
         "member_count": len(by_case.get(str(r["id"]), [])),
         "created_at": r["created_at"].isoformat(),
         # WP-AC6: the custodian queue — overdue reviews and missing owners.
         "no_owner": (r["state"] in ("open", "closed", "archived")
                      and not people.get(str(r["owner_user_id"]), {}).get("is_active")),
         **_review_fields(r["review_due"], r["state"])}
        for r in rows]}


# ── Notices (Q-20) ───────────────────────────────────────────────────────


@router.get("/notices")
async def list_notices(ctx: CurrentUser, limit: int = Query(default=100, ge=1, le=500)):
    """The caller's own server notices, newest first."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT id, kind, body, created_at, read_at FROM notices "
                     "WHERE recipient_user_id = :u ORDER BY created_at DESC LIMIT :l"),
                {"u": str(ctx.user["id"]), "l": limit},
            )
        ).mappings().all()
    return {"notices": [
        {"id": str(r["id"]), "kind": r["kind"], "body": r["body"],
         "created_at": r["created_at"].isoformat(), "read": r["read_at"] is not None}
        for r in rows]}


@router.post("/notices/{notice_id}/read")
async def mark_notice_read(notice_id: UUID, ctx: CurrentUser):
    """Mark one of the caller's notices read. Someone else's notice is the
    same 404 as a missing one."""
    async with get_engine().begin() as conn:
        row = (
            await conn.execute(
                text("UPDATE notices SET read_at = COALESCE(read_at, now()) "
                     "WHERE id = :id AND recipient_user_id = :u RETURNING id"),
                {"id": str(notice_id), "u": str(ctx.user["id"])},
            )
        ).first()
    if row is None:
        raise HTTPException(status_code=404, detail="notice not found")
    return {"id": str(notice_id), "read": True}


# ══ WP-AC6 — lifecycle, review, owner continuity, emergency access ════════
#
# docs/WP-AC6_CaseLifecycle_Kickoff.md §2 (AC0 design §5 e/f, §6, §7.4).
# Owner/deputy routes answer a non-member with the uniform case 404 (they
# go through _member_case). Custodian routes are cases.custodian only and
# address every restricted case by handle; a custodian never receives a
# case name or a document from them. Notices: names to members, handles to
# custodians (AC0 §4 row 11).

DEFAULT_REVIEW_DAYS = 90
EMERGENCY_REASON_MIN = 10
RETIRE_REFUSAL = "Retire is possible only once the case holds no documents."


async def _review_days(conn, case_type_id) -> int:
    days = (await conn.execute(
        text("SELECT review_interval_days FROM case_types WHERE id = :t"),
        {"t": str(case_type_id)})).scalar()
    return int(days or DEFAULT_REVIEW_DAYS)


async def _custodian_ids(conn) -> list[str]:
    rows = (
        await conn.execute(
            text("SELECT DISTINCT u.id FROM group_permissions gp "
                 "JOIN group_members gm ON gm.group_id = gp.group_id "
                 "JOIN users u ON u.id = gm.user_id "
                 "WHERE gp.permission_slug = 'cases.custodian' AND u.is_active")
        )
    ).all()
    return [str(r[0]) for r in rows]


async def _set_state(conn, case_id: str, frm: tuple[str, ...], to: str) -> bool:
    done = await conn.execute(
        text("UPDATE cases SET state = :to WHERE id = :c AND state = ANY(:frm)"),
        {"to": to, "c": case_id, "frm": list(frm)})
    return done.rowcount == 1


def _review_fields(review_due, state: str) -> dict:
    from datetime import datetime, timezone
    overdue = bool(review_due and state in ("open", "closed")
                   and review_due < datetime.now(timezone.utc))
    return {"review_due": review_due.isoformat() if review_due else None, "overdue": overdue}


# ── Owner / deputy ───────────────────────────────────────────────────────


async def _manager_transition(handle: str, ctx: AuthContext, frm: tuple[str, ...],
                              to: str, action: str, kind: str) -> dict:
    uid = str(ctx.user["id"])
    async with get_engine().begin() as conn:
        case = await _member_case(conn, ctx, handle)
        _require_manager(case, ctx)
        cid = str(case["id"])
        if not await _set_state(conn, cid, frm, to):
            raise HTTPException(status_code=409,
                                detail=f"This case is {case['state']}; it cannot be {to} now.")
        members = await _active_member_ids(conn, cid)
        await notify(conn, set(members) - {uid}, kind, cid,
                     {"case": case["name"], "handle": case["handle"], "by": _person(ctx.user)})
    await audit(action, actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "from": case["state"], "to": to})
    return {"handle": case["handle"], "state": to}


@router.post("/cases/{handle}/close")
async def close_case(handle: str, ctx: CurrentUser):
    """Owner or deputy: open → closed. Members still read; the case takes no
    new documents and no new members (AC0 §5 e)."""
    return await _manager_transition(handle, ctx, ("open",), "closed",
                                     "case.closed", "case.closed")


@router.post("/cases/{handle}/reopen")
async def reopen_case(handle: str, ctx: CurrentUser):
    """Owner or deputy: closed → open."""
    return await _manager_transition(handle, ctx, ("closed",), "open",
                                     "case.reopened", "case.reopened")


class RecertifyBody(BaseModel):
    keep_user_ids: list[UUID] = Field(default_factory=list, max_length=500)


@router.post("/cases/{handle}/recertify")
async def recertify_case(handle: str, body: RecertifyBody, ctx: CurrentUser):
    """Owner or deputy confirms each member explicitly (NIST AC-2 review).
    Members not confirmed are removed (soft); the owner is always kept;
    confirmed emergency members lose the flag; the review date moves to
    today + the type's period. Nothing ever auto-revokes."""
    uid = str(ctx.user["id"])
    keep = {str(k) for k in body.keep_user_ids}
    async with get_engine().begin() as conn:
        case = await _member_case(conn, ctx, handle)
        _require_manager(case, ctx)
        cid = str(case["id"])
        keep.add(str(case["owner_user_id"]))
        members = await _active_member_ids(conn, cid)
        unknown = keep - set(members) - {str(case["owner_user_id"])}
        if unknown:
            raise HTTPException(status_code=422, detail="Confirm only current members.")
        removed = sorted(set(members) - keep)
        for m in removed:
            await conn.execute(
                text("UPDATE case_members SET removed_at = now(), removed_by = :by "
                     "WHERE case_id = :c AND user_id = :u AND removed_at IS NULL"),
                {"c": cid, "u": m, "by": uid})
        if str(case["deputy_user_id"]) in removed:
            await conn.execute(text("UPDATE cases SET deputy_user_id = NULL WHERE id = :c"),
                               {"c": cid})
        confirmed = sorted(set(members) & keep)
        await conn.execute(
            text("UPDATE case_members SET emergency = false WHERE case_id = :c "
                 "AND removed_at IS NULL AND emergency"), {"c": cid})
        days = await _review_days(conn, case["case_type_id"])
        due = (await conn.execute(
            text("UPDATE cases SET review_due = now() + make_interval(days => :d) "
                 "WHERE id = :c RETURNING review_due"), {"d": days, "c": cid})).scalar()
        await notify(conn, [m for m in removed if m != uid], "case.removed", cid,
                     {"case": case["name"], "handle": case["handle"]})
    await audit("case.recertified", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "confirmed": confirmed, "removed": removed,
                        "review_due": due.isoformat() if due else None})
    return {"confirmed": len(confirmed), "removed": len(removed),
            "review_due": due.isoformat() if due else None}


class PersonBody(BaseModel):
    user_id: UUID | None = None


@router.post("/cases/{handle}/deputy")
async def set_deputy(handle: str, body: PersonBody, ctx: CurrentUser):
    """The owner sets (or clears, with null) the deputy: an active member,
    never the owner."""
    uid = str(ctx.user["id"])
    target = str(body.user_id) if body.user_id else None
    async with get_engine().begin() as conn:
        case = await _member_case(conn, ctx, handle)
        if uid != str(case["owner_user_id"]):
            raise HTTPException(status_code=403, detail="Only the case owner can do this.")
        cid = str(case["id"])
        if target is not None:
            if target == uid:
                raise HTTPException(status_code=422,
                                    detail="The deputy must be someone other than the owner.")
            people = await _users(conn, [target])
            if (target not in await _active_member_ids(conn, cid)
                    or not people.get(target, {}).get("is_active")):
                raise HTTPException(status_code=422,
                                    detail="The deputy must be an active member of the case.")
        await conn.execute(text("UPDATE cases SET deputy_user_id = :d WHERE id = :c"),
                           {"d": target, "c": cid})
        if target:
            await notify(conn, [target], "case.deputy_set", cid,
                         {"case": case["name"], "handle": case["handle"], "by": _person(ctx.user)})
    await audit("case.deputy.set", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "deputy_user_id": target})
    return {"handle": case["handle"], "deputy_user_id": target}


@router.post("/cases/{handle}/members/{user_id}/confirm")
async def confirm_member(handle: str, user_id: UUID, ctx: CurrentUser):
    """Owner or deputy confirms an emergency member: the flag clears. (To
    refuse them instead, remove them.) No silent timeout (AC0 §5 f)."""
    uid = str(ctx.user["id"])
    target = str(user_id)
    async with get_engine().begin() as conn:
        case = await _member_case(conn, ctx, handle)
        _require_manager(case, ctx)
        cid = str(case["id"])
        done = await conn.execute(
            text("UPDATE case_members SET emergency = false WHERE case_id = :c "
                 "AND user_id = :u AND removed_at IS NULL AND emergency"),
            {"c": cid, "u": target})
        if done.rowcount != 1:
            raise HTTPException(status_code=404, detail="No emergency member to confirm.")
    await audit("case.member.confirmed", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "user_id": target})
    return {"handle": case["handle"], "user_id": target, "emergency": False}


# ── Custodian ────────────────────────────────────────────────────────────


async def _custodian_case(conn, handle: str) -> dict:
    """Any restricted case by handle, for a custodian (who may know that
    every restricted case exists). Unknown or malformed: case 404."""
    if not is_handle(handle):
        raise _case_404()
    row = (
        await conn.execute(
            text("SELECT id, handle, name, state, owner_user_id, deputy_user_id, case_type_id, "
                 "created_at, review_due FROM cases WHERE handle = :h AND restricted"),
            {"h": handle},
        )
    ).mappings().first()
    if row is None:
        raise _case_404()
    return dict(row)


@router.get("/custodian/cases/{handle}")
async def custodian_case(handle: str, ctx: AuthContext = Depends(require("cases.custodian"))):
    """One case as the custodian sees it, with member ids for the appoint-
    owner and emergency pickers. Never the case name; never documents."""
    async with get_engine().connect() as conn:
        case = await _custodian_case(conn, handle)
        cid = str(case["id"])
        mrows = (
            await conn.execute(
                text("SELECT user_id, emergency FROM case_members "
                     "WHERE case_id = :c AND removed_at IS NULL ORDER BY added_at"),
                {"c": cid},
            )
        ).mappings().all()
        type_name = (await conn.execute(
            text("SELECT name FROM case_types WHERE id = :t"),
            {"t": str(case["case_type_id"])})).scalar_one()
        people = await _users(conn, [case["owner_user_id"], case["deputy_user_id"]]
                              + [m["user_id"] for m in mrows])

    def nm(i):
        return people.get(str(i), {}).get("name") if i else None

    owner_active = bool(people.get(str(case["owner_user_id"]), {}).get("is_active"))
    detail = [{"id": str(m["user_id"]), "name": nm(m["user_id"]),
               "active": bool(people.get(str(m["user_id"]), {}).get("is_active")),
               "emergency": m["emergency"]} for m in mrows]
    return {"handle": case["handle"], "type": type_name, "state": case["state"],
            "owner": nm(case["owner_user_id"]), "deputy": nm(case["deputy_user_id"]),
            "members": sorted([d["name"] or "" for d in detail], key=str.lower),
            "member_count": len(detail), "members_detail": detail,
            "created_at": case["created_at"].isoformat(),
            "no_owner": not owner_active and case["state"] in ("open", "closed", "archived"),
            **_review_fields(case["review_due"], case["state"])}


async def _custodian_transition(handle: str, ctx: AuthContext, frm: tuple[str, ...], to: str,
                                action: str, kind: str, guard=None) -> dict:
    uid = str(ctx.user["id"])
    async with get_engine().begin() as conn:
        case = await _custodian_case(conn, handle)
        cid = str(case["id"])
        if guard is not None:
            await guard(conn, cid)
        if not await _set_state(conn, cid, frm, to):
            raise HTTPException(status_code=409,
                                detail=f"This case is {case['state']}; it cannot be {to} now.")
        # The owner and deputy are members: their notice may name the case.
        await notify(conn, _managers(case) - {uid}, kind, cid,
                     {"case": case["name"], "handle": case["handle"], "by": _person(ctx.user)})
    await audit(action, actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "from": case["state"], "to": to})
    return {"handle": case["handle"], "state": to}


@router.post("/custodian/cases/{handle}/archive")
async def archive_case(handle: str, ctx: AuthContext = Depends(require("cases.custodian"))):
    """Open or closed → archived: dark to everyone, members included."""
    return await _custodian_transition(handle, ctx, ("open", "closed"), "archived",
                                       "case.archived", "case.archived")


@router.get("/custodian/cases/{handle}/reactivate-preview")
async def reactivate_preview(handle: str,
                             ctx: AuthContext = Depends(require("cases.custodian"))):
    """Who regains access if this archived case is reactivated: its active
    members whose accounts are active (the C6-β idiom)."""
    async with get_engine().connect() as conn:
        case = await _custodian_case(conn, handle)
        if case["state"] != "archived":
            raise HTTPException(status_code=409, detail="Only an archived case can be reactivated.")
        ids = await _active_member_ids(conn, str(case["id"]))
        people = await _users(conn, ids)
    return {"handle": case["handle"],
            "regain": sorted([p["name"] for p in people.values() if p["is_active"]],
                             key=str.lower)}


@router.post("/custodian/cases/{handle}/reactivate")
async def reactivate_case(handle: str, ctx: AuthContext = Depends(require("cases.custodian"))):
    """Archived → closed (AC0 §6 diagram); the owner may then reopen."""
    return await _custodian_transition(handle, ctx, ("archived",), "closed",
                                       "case.reactivated", "case.reactivated")


async def _retire_guard(conn, case_id: str) -> None:
    # WP-AC6 A-11: a retired case no longer tags its documents, so retiring
    # a case that still holds one would expose it. Refuse while any exists.
    live = (await conn.execute(
        text("SELECT 1 FROM case_documents cd WHERE cd.case_id = :c AND cd.removed_at IS NULL "
             "AND (EXISTS (SELECT 1 FROM document_classifications dc "
             "             WHERE dc.document_name = cd.document_name) "
             "  OR EXISTS (SELECT 1 FROM documents d WHERE d.document_name = cd.document_name)) "
             "LIMIT 1"), {"c": case_id})).first()
    if live is not None:
        raise HTTPException(status_code=409, detail=RETIRE_REFUSAL)


@router.post("/custodian/cases/{handle}/retire")
async def retire_case(handle: str, ctx: AuthContext = Depends(require("cases.custodian"))):
    """Archived and holding no documents → retired (final)."""
    return await _custodian_transition(handle, ctx, ("archived",), "retired",
                                       "case.retired", "case.retired", guard=_retire_guard)


@router.post("/custodian/cases/{handle}/owner")
async def appoint_owner(handle: str, body: PersonBody,
                        ctx: AuthContext = Depends(require("cases.custodian"))):
    """Appoint the owner from the case's active members (AC0 §5 e: the owner
    left and there was no deputy, or the custodian is told to)."""
    uid = str(ctx.user["id"])
    if body.user_id is None:
        raise HTTPException(status_code=422, detail="Choose a member.")
    target = str(body.user_id)
    async with get_engine().begin() as conn:
        case = await _custodian_case(conn, handle)
        cid = str(case["id"])
        if case["state"] == "retired":
            raise HTTPException(status_code=409, detail="This case is retired.")
        people = await _users(conn, [target])
        if (target not in await _active_member_ids(conn, cid)
                or not people.get(target, {}).get("is_active")):
            raise HTTPException(status_code=422,
                                detail="The owner must be an active member of the case.")
        deputy = None if str(case["deputy_user_id"]) == target else case["deputy_user_id"]
        await conn.execute(
            text("UPDATE cases SET owner_user_id = :o, deputy_user_id = :d WHERE id = :c"),
            {"o": target, "d": str(deputy) if deputy else None, "c": cid})
        members = await _active_member_ids(conn, cid)
        await notify(conn, set(members) - {uid}, "case.owner_appointed", cid,
                     {"case": case["name"], "handle": case["handle"],
                      "owner": people[target]["name"], "by": _person(ctx.user)})
    await audit("case.owner.appointed", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "owner_user_id": target,
                        "previous_owner_user_id": str(case["owner_user_id"])})
    return {"handle": case["handle"], "owner_user_id": target}


class EmergencyBody(BaseModel):
    user_id: UUID
    reason: str = Field(min_length=1, max_length=500)


@router.post("/custodian/cases/{handle}/emergency-member", status_code=201)
async def emergency_add(handle: str, body: EmergencyBody,
                        ctx: AuthContext = Depends(require("cases.custodian"))):
    """Q-6 (as recommended; Mike's sign-off pending — brief §7): there is no
    bypass. A custodian adds a member, possibly themselves, through the
    ordinary path, with a MANDATORY reason; the membership is flagged
    `emergency` until the owner or deputy confirms or removes it. Loud: the
    owner, deputy and every member get a notice carrying the reason, and it
    is audited case-scoped. Open or closed cases only (archived is dark:
    reactivate first). A subject can never be added (Q-18)."""
    uid = str(ctx.user["id"])
    target = str(body.user_id)
    reason = body.reason.strip()
    if len(reason) < EMERGENCY_REASON_MIN:
        raise HTTPException(status_code=422,
                            detail="Give the reason for emergency access (at least "
                                   f"{EMERGENCY_REASON_MIN} characters). Every member will see it.")
    async with get_engine().begin() as conn:
        case = await _custodian_case(conn, handle)
        cid = str(case["id"])
        if case["state"] not in ("open", "closed"):
            raise HTTPException(status_code=409,
                                detail=f"This case is {case['state']}. Reactivate it first.")
        people = await _users(conn, [target])
        if target not in people or not people[target]["is_active"]:
            raise HTTPException(status_code=422, detail="unknown user")
        if target in await _active_subject_ids(conn, cid):
            raise HTTPException(status_code=409, detail=SUBJECT_REFUSAL)
        if target in await _active_member_ids(conn, cid):
            raise HTTPException(status_code=409, detail="Already a member of this case.")
        await conn.execute(
            text("INSERT INTO case_members (case_id, user_id, added_by, added_reason, emergency) "
                 "VALUES (:c, :u, :by, :r, true)"),
            {"c": cid, "u": target, "by": uid, "r": reason})
        members = await _active_member_ids(conn, cid)
        await notify(conn, (set(members) | _managers(case)) - {uid}, "case.emergency_added", cid,
                     {"case": case["name"], "handle": case["handle"],
                      "member": people[target]["name"], "by": _person(ctx.user),
                      "reason": reason})
    await audit("case.member.added", actor_user_id=uid, ip=ctx.ip, user_agent=ctx.user_agent,
                target_type="case", target_id=cid, scope_case_ids=[cid],
                detail={"handle": case["handle"], "user_id": target, "emergency": True,
                        "reason": reason})
    return {"handle": case["handle"], "user_id": target, "emergency": True}


# ── Hooks called by routers/users.py (the grep pin keeps case tables here) ──


async def on_user_deactivated(user_id: str) -> None:
    """Owner continuity (AC0 §5 e). For every live restricted case this user
    OWNS: an active deputy who is still a member becomes the owner (an
    audited system action; the members and custodians are told); with no
    such deputy, the custodians are told the case has no active owner. A
    deputy seat this user held is cleared. The deactivating administrator
    is told nothing: this returns nothing and never raises."""
    try:
        promoted: list[tuple[str, str, str]] = []
        orphaned: list[tuple[str, str]] = []
        async with get_engine().begin() as conn:
            owned = (
                await conn.execute(
                    text("SELECT id, handle, name, deputy_user_id FROM cases WHERE restricted "
                         "AND owner_user_id = :u AND state IN ('open', 'closed', 'archived')"),
                    {"u": str(user_id)},
                )
            ).mappings().all()
            custodians = await _custodian_ids(conn)
            for k in owned:
                cid, dep = str(k["id"]), (str(k["deputy_user_id"]) if k["deputy_user_id"] else None)
                people = await _users(conn, [dep] if dep else [])
                if (dep and people.get(dep, {}).get("is_active")
                        and dep in await _active_member_ids(conn, cid)):
                    await conn.execute(
                        text("UPDATE cases SET owner_user_id = :o, deputy_user_id = NULL "
                             "WHERE id = :c"), {"o": dep, "c": cid})
                    members = await _active_member_ids(conn, cid)
                    await notify(conn, set(members) - {str(user_id)}, "case.owner_promoted", cid,
                                 {"case": k["name"], "handle": k["handle"],
                                  "owner": people[dep]["name"]})
                    await notify(conn, set(custodians) - set(members), "case.owner_promoted", cid,
                                 {"handle": k["handle"], "owner": people[dep]["name"]})
                    promoted.append((cid, k["handle"], dep))
                else:
                    await notify(conn, custodians, "case.no_owner", cid, {"handle": k["handle"]})
                    orphaned.append((cid, k["handle"]))
            await conn.execute(
                text("UPDATE cases SET deputy_user_id = NULL WHERE restricted "
                     "AND deputy_user_id = :u"), {"u": str(user_id)})
        for cid, handle, dep in promoted:
            await audit("case.owner.promoted", actor_user_id=None, target_type="case",
                        target_id=cid, scope_case_ids=[cid],
                        detail={"handle": handle, "owner_user_id": dep,
                                "previous_owner_user_id": str(user_id),
                                "reason": "owner deactivated"})
        for cid, handle in orphaned:
            await audit("case.owner.missing", actor_user_id=None, target_type="case",
                        target_id=cid, scope_case_ids=[cid],
                        detail={"handle": handle, "previous_owner_user_id": str(user_id),
                                "reason": "owner deactivated, no active deputy"})
    except Exception:  # noqa: BLE001 — never break deactivation; the custodian list flags it
        pass


async def on_credentials_reset(user_id: str, what: str, actor_user_id) -> None:
    """AC0 §7.3: an administrator resetting a member's password or second
    factor is made LOUD. For every open or closed restricted case the user
    is an active member of, the owner and deputy are told (by name) and the
    custodians (by handle), and a case-scoped audit row records it, which a
    non-member never sees. Never raises."""
    try:
        rows_done: list[tuple[str, str]] = []
        async with get_engine().begin() as conn:
            cases = (
                await conn.execute(
                    text("SELECT k.id, k.handle, k.name, k.owner_user_id, k.deputy_user_id "
                         "FROM case_members m JOIN cases k ON k.id = m.case_id "
                         "WHERE m.user_id = :u AND m.removed_at IS NULL AND k.restricted "
                         "AND k.state IN ('open', 'closed')"),
                    {"u": str(user_id)},
                )
            ).mappings().all()
            if not cases:
                return
            custodians = await _custodian_ids(conn)
            person = (await _users(conn, [user_id])).get(str(user_id), {}).get("name")
            for k in cases:
                cid = str(k["id"])
                managers = _managers(k) - {str(user_id)}
                await notify(conn, managers, "case.credential_reset", cid,
                             {"case": k["name"], "handle": k["handle"], "member": person,
                              "what": what})
                await notify(conn, set(custodians) - managers - {str(user_id)},
                             "case.credential_reset", cid,
                             {"handle": k["handle"], "member": person, "what": what})
                rows_done.append((cid, k["handle"]))
        for cid, handle in rows_done:
            await audit("case.member.credential_reset", actor_user_id=actor_user_id,
                        target_type="case", target_id=cid, scope_case_ids=[cid],
                        detail={"handle": handle, "user_id": str(user_id), "what": what})
    except Exception:  # noqa: BLE001 — never break the reset itself
        pass

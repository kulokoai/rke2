"""GET /api/classifications — the sensitivity ladder for the ingestion UI.

Returns every rung (rank / code / display_label / description) plus the
caller's effective clearance ceiling and whether they hold
classification.downgrade. The UI uses this to build the mandatory
classification select (default = ceiling, above-ceiling disabled,
below-ceiling disabled without the downgrade slug). Server-side enforcement
lives in the upload gate — this endpoint is display data only, and it never
exposes collection names.

GRP-24: PATCH /{code} relabels a rung — display_label and description only.
The ladder comment in seeds.py has always called these "admin-editable
defaults" (private-sector installs relabel, they never re-rank), and 0004
already grants the app role UPDATE on exactly those two columns and nothing
else, so rank, code and the collection mapping stay immutable at the DB layer,
not by politeness here.
"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext, CurrentUser
from ..levels import default_level
from ..rbac import effective_levels, effective_permissions, invalidate_permissions, require

router = APIRouter(prefix="/api/classifications", tags=["classifications"])


class HiddenBody(BaseModel):
    hidden: bool


class RelabelRungBody(BaseModel):
    display_label: str | None = Field(default=None, min_length=1, max_length=64)
    # "" clears the description.
    description: str | None = Field(default=None, max_length=512)


@router.get("")
async def list_classifications(ctx: CurrentUser):
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT rank, code, display_label, description, hidden "
                    "FROM classifications ORDER BY rank"
                )
            )
        ).mappings().all()
    levels = await effective_levels(ctx.user["id"])
    perms = await effective_permissions(ctx.user["id"])
    # WP-AC3a (ε): the held SET replaces the single "ceiling". `levels` are
    # the held codes; `default_code` is the upload default (the most
    # sensitive held level, Q-25); every picker offers held levels only.
    return {
        "classifications": [dict(r) for r in rows],
        "levels": sorted(levels.codes, key=lambda c: next(
            (r["rank"] for r in rows if r["code"] == c), 0)),
        "default_code": default_level(levels),
        "can_downgrade": "classification.downgrade" in perms,
    }


@router.patch("/{code}")
async def relabel_classification(
    code: str, body: RelabelRungBody,
    ctx: AuthContext = Depends(require("groups.manage")),
):
    """GRP-24: relabel one rung. Gated on groups.manage because the editor
    lives beside the clearance grant on Groups & Permissions, which is the
    same gate (PUT /api/groups/{id}/ceiling). Audited with old and new values.

    Effective clearance is cached WITH its display_label (rbac.py), so this
    must bump the permissions version or every cached chip keeps the old name
    for up to the cache TTL."""
    changes: dict = {}
    if body.display_label is not None:
        label = body.display_label.strip()
        if not label:
            raise HTTPException(status_code=422, detail="label must not be blank")
        changes["display_label"] = label
    if body.description is not None:
        changes["description"] = body.description.strip() or None
    if not changes:
        raise HTTPException(status_code=422, detail="nothing to change")
    async with get_engine().begin() as conn:
        rung = (
            await conn.execute(
                text(
                    "SELECT code, rank, display_label, description "
                    "FROM classifications WHERE code = :c"
                ),
                {"c": code},
            )
        ).mappings().first()
        if rung is None:
            raise HTTPException(status_code=404, detail="classification not found")
        if "display_label" in changes:
            # Two rungs with one name would make every clearance chip and
            # upload select ambiguous on exactly the axis that decides access.
            clash = (
                await conn.execute(
                    text(
                        "SELECT 1 FROM classifications "
                        "WHERE lower(display_label) = lower(:l) AND code <> :c"
                    ),
                    {"l": changes["display_label"], "c": code},
                )
            ).first()
            if clash:
                raise HTTPException(
                    status_code=409, detail="another level already has that label"
                )
        changed = {k: v for k, v in changes.items() if v != rung[k]}
        if changed:
            sets = ", ".join(f"{k} = :{k}" for k in changed)
            await conn.execute(
                text(f"UPDATE classifications SET {sets} WHERE code = :c"),
                {**changed, "c": code},
            )
    if not changed:
        return {"status": "unchanged"}
    await invalidate_permissions()
    await audit(
        "classification.relabeled", actor_user_id=ctx.user["id"],
        target_type="classification", target_id=code,
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"code": code, "rank": rung["rank"],
                **{f"old_{k}": rung[k] for k in changed},
                **{f"new_{k}": v for k, v in changed.items()}},
    )
    return {"status": "ok", **changed}


# WP-AC3b (Q-26): a company can hide the levels it does not use. The rules
# (Tery, 2026-11-04, Q-26 + the two extra conditions): a level can be hidden
# only while nothing uses it — no document at it, no role or agent granting
# it, no prompt, workflow or workflow version at it — and never the lowest
# level, which everyone holds. Unhiding is always allowed. Rank, code and
# collection never change. A hidden level leaves every picker; GET returns
# its `hidden` flag so screens can filter it out.
_USES = (
    ("documents", "SELECT count(*) FROM document_classifications WHERE classification_id = :id"),
    ("roles", "SELECT count(*) FROM group_levels WHERE classification_id = :id"),
    ("agents", "SELECT count(*) FROM agent_levels WHERE classification_id = :id"),
    ("agents", "SELECT count(*) FROM agents WHERE clearance_id = :id"),
    ("prompts", "SELECT count(*) FROM prompts WHERE classification_id = :id"),
    ("workflows", "SELECT count(*) FROM workflows WHERE classification_id = :id"),
    ("workflows", "SELECT count(*) FROM workflow_versions WHERE classification_id = :id"),
)


@router.put("/{code}/hidden")
async def set_hidden(
    code: str, body: HiddenBody,
    ctx: AuthContext = Depends(require("groups.manage")),
):
    async with get_engine().begin() as conn:
        rung = (
            await conn.execute(
                text("SELECT id, code, rank, display_label, hidden FROM classifications "
                     "WHERE code = :c"),
                {"c": code},
            )
        ).mappings().first()
        if rung is None:
            raise HTTPException(status_code=404, detail="classification not found")
        if rung["hidden"] == body.hidden:
            return {"status": "unchanged", "hidden": body.hidden}
        if body.hidden:
            lowest = (await conn.execute(
                text("SELECT code FROM classifications ORDER BY rank LIMIT 1"))).scalar()
            if code == lowest:
                raise HTTPException(
                    status_code=409,
                    detail="The lowest level can't be hidden: everyone can see it.")
            used: dict[str, int] = {}
            for what, sql in _USES:
                n = int((await conn.execute(text(sql), {"id": str(rung["id"])})).scalar() or 0)
                if n:
                    used[what] = used.get(what, 0) + n
            if used:
                parts = ", ".join(f"{n} {what}" for what, n in used.items())
                raise HTTPException(
                    status_code=409,
                    detail=f"This level is in use ({parts}), so it can't be hidden.")
        await conn.execute(
            text("UPDATE classifications SET hidden = :h WHERE code = :c"),
            {"h": body.hidden, "c": code},
        )
    await invalidate_permissions()
    await audit(
        "classification.hidden" if body.hidden else "classification.unhidden",
        actor_user_id=ctx.user["id"], target_type="classification", target_id=code,
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"code": code, "rank": rung["rank"], "display_label": rung["display_label"]},
    )
    return {"status": "ok", "hidden": body.hidden}

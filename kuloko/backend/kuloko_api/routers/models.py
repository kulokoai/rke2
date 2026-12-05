"""WP1a-4 — model catalog: picker feed + admin curation (D4).

GET /api/models          — enabled models visible to the caller, for the
                           query-screen picker. Visibility is group-scoped:
                           a model with no model_catalog_groups rows is
                           visible to everyone with query.run; a model with
                           rows only to members of those groups.
GET/POST/PATCH/DELETE
    /api/admin/models    — full catalog CRUD, gated by models.manage,
                           every mutation audited. VRAM figures are
                           MEASURED values (docs/gpu-concurrency.md) —
                           the admin screen labels them as such.
                           DELETE retires (UI gap audit SYS-06): the row
                           leaves every picker but is never hard-deleted.
GET /api/admin/models/installed
                         — the tags Ollama has pulled (SYS-12), so the
                           admin can pick one instead of typing it.

allowed_model_tags() is the server-side enforcement helper the query
gateway calls before honouring a chat_model override — like every other
Phase 1a claim, the refusal happens here, not in the UI.
"""

from typing import Literal
from uuid import UUID as UUIDv

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..config import get_settings
from ..db import get_engine
from ..deps import AuthContext, CurrentUser
from ..rbac import require

router = APIRouter(prefix="/api", tags=["models"])

# THE visibility predicate — the picker, the query gateway and the agent
# runner all read it through visible_models(). SYS-06: retired rows are out
# here, in one place. SYS-08: only models that answer questions (chat, code)
# are offered; an embedding model or the reranker is never a generation
# model, whatever its enabled flag says. NULL purpose = a legacy chat row.
_VISIBLE_SQL = """
SELECT m.tag, m.name, m.purpose, m.is_default, m.num_ctx, m.ctx_char_budget
FROM model_catalog m
WHERE m.enabled
  AND m.retired_at IS NULL
  AND COALESCE(m.purpose, 'chat') IN ('chat', 'code')
  AND (NOT EXISTS (SELECT 1 FROM model_catalog_groups g
                   WHERE g.model_id = m.id)
       OR EXISTS (SELECT 1 FROM model_catalog_groups g
                  JOIN group_members gm ON gm.group_id = g.group_id
                  WHERE g.model_id = m.id AND gm.user_id = :uid))
ORDER BY m.is_default DESC, m.name
"""


async def visible_models(user_id) -> list[dict]:
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(text(_VISIBLE_SQL), {"uid": str(user_id)})
        ).mappings().all()
    return [dict(r) for r in rows]


async def allowed_model_tags(user_id) -> set[str]:
    return {m["tag"] for m in await visible_models(user_id)}


@router.get("/models")
async def list_models(ctx: CurrentUser):
    models = await visible_models(ctx.user["id"])
    # picker payload: capacity fields are server-side concerns
    return {"models": [
        {k: m[k] for k in ("tag", "name", "purpose", "is_default")}
        for m in models
    ]}


# ── Admin surface ─────────────────────────────────────────────────────────────

# SYS-08: a fixed choice, not free text — "Chat" with a capital C used to hide
# a model from Prompt Builder while it still showed in Chat. The reranker is
# seeded by migration and is not user-addable.
Purpose = Literal["chat", "code", "embedding"]


class ModelBody(BaseModel):
    tag: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=128)
    purpose: Purpose | None = None
    vram_mb: int | None = Field(default=None, ge=0, le=1_000_000)
    num_ctx: int = Field(default=4096, ge=512, le=131_072)
    ctx_char_budget: int | None = Field(default=None, ge=500, le=1_000_000)
    provenance: str | None = Field(default=None, max_length=128)
    license: str | None = Field(default=None, max_length=128)
    enabled: bool = False
    is_default: bool = False
    group_ids: list[UUIDv] | None = None


class ModelPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    purpose: Purpose | None = None
    vram_mb: int | None = Field(default=None, ge=0, le=1_000_000)
    num_ctx: int | None = Field(default=None, ge=512, le=131_072)
    ctx_char_budget: int | None = Field(default=None, ge=500, le=1_000_000)
    provenance: str | None = Field(default=None, max_length=128)
    license: str | None = Field(default=None, max_length=128)
    enabled: bool | None = None
    is_default: bool | None = None
    group_ids: list[UUIDv] | None = None
    # SYS-06: true retires (out of every picker, kept for audit continuity),
    # false restores (the row comes back disabled).
    retired: bool | None = None
    # SYS-03: the caller has shown the "N agents use this model" warning and
    # the admin went ahead. Without it, a change that takes the model away
    # from agents' invokers is refused with the count.
    confirm_agents: bool = False


async def _set_groups(conn, model_id: str, group_ids: list[UUIDv]) -> None:
    await conn.execute(
        text("DELETE FROM model_catalog_groups WHERE model_id = :m"),
        {"m": model_id},
    )
    for gid in group_ids:
        await conn.execute(
            text(
                "INSERT INTO model_catalog_groups (model_id, group_id) "
                "VALUES (:m, :g) ON CONFLICT DO NOTHING"
            ),
            {"m": model_id, "g": str(gid)},
        )


async def _clear_default(conn, keep_id: str | None) -> None:
    """One default at a time (partial unique index enforces it — clear the
    old holder first so setting a new one can't 500)."""
    await conn.execute(
        text(
            "UPDATE model_catalog SET is_default = false "
            "WHERE is_default AND (CAST(:keep AS uuid) IS NULL "
            "                      OR id != CAST(:keep AS uuid))"
        ),
        {"keep": keep_id},
    )


# SYS-03: how many agents name this tag. Admin-gated (models.manage) and a
# bare count of the agents table — no agent names, no run detail.
_AGENT_COUNT_SQL = "(SELECT count(*) FROM agents a WHERE a.model_tag = m.tag)"


def _agents_refusal(n: int) -> HTTPException:
    noun = "agent uses" if n == 1 else "agents use"
    return HTTPException(
        status_code=409,
        detail=f"{n} {noun} this model and will stop running for anyone who "
               "can't see it. Confirm to go ahead.",
    )


# SYS-07: the default must stay an enabled, unretired model — otherwise chat
# and agents silently fall back to whichever enabled model sorts first.
_DEFAULT_DISABLE = "This is the default model. Choose another default first."
_DEFAULT_NEEDS_ENABLED = "Only enabled models can be the default. Enable it first."


async def _current(conn, model_id: str):
    return (
        await conn.execute(
            text(
                "SELECT m.tag, m.purpose, m.enabled, m.is_default, m.retired_at, "
                f"{_AGENT_COUNT_SQL} AS agent_count, "
                "COALESCE(array_agg(g.group_id) "
                "         FILTER (WHERE g.group_id IS NOT NULL), '{}') AS group_ids "
                "FROM model_catalog m "
                "LEFT JOIN model_catalog_groups g ON g.model_id = m.id "
                "WHERE m.id = :id GROUP BY m.id"
            ),
            {"id": model_id},
        )
    ).mappings().first()


def _narrows(old: list, new: list) -> bool:
    """A visibility change that can take the model away from someone:
    all -> some groups, or dropping a group from a restricted set."""
    old_s = {str(g) for g in old}
    new_s = {str(g) for g in new}
    if not new_s:
        return False  # back to everyone
    if not old_s:
        return True
    return bool(old_s - new_s)


@router.get("/admin/models")
async def admin_list(ctx: AuthContext = Depends(require("models.manage"))):
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT m.id, m.tag, m.name, m.purpose, m.vram_mb, "
                    "m.num_ctx, m.ctx_char_budget, m.provenance, m.license, m.enabled, "
                    "m.is_default, m.updated_at, m.retired_at, "
                    "COALESCE(u.display_name, u.username) AS updated_by_name, "
                    f"{_AGENT_COUNT_SQL} AS agent_count, "
                    "COALESCE(array_agg(g.group_id) "
                    "         FILTER (WHERE g.group_id IS NOT NULL), '{}') "
                    "  AS group_ids "
                    "FROM model_catalog m "
                    "LEFT JOIN model_catalog_groups g ON g.model_id = m.id "
                    "LEFT JOIN users u ON u.id = m.updated_by "
                    "GROUP BY m.id, u.display_name, u.username ORDER BY m.name"
                )
            )
        ).mappings().all()
    return {"models": [dict(r) for r in rows]}


@router.get("/admin/models/installed")
async def admin_installed(ctx: AuthContext = Depends(require("models.manage"))):
    """SYS-12: the tags Ollama has pulled, from its local /api/tags on the
    internal network. Short timeout; on any failure the screen falls back to
    free text and says it couldn't check — never a guess."""
    s = get_settings()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(3.0)) as client:
            resp = await client.get(f"{s.ollama_url}/api/tags")
            resp.raise_for_status()
            tags = sorted(
                {m.get("name") or m.get("model") for m in resp.json().get("models", [])}
                - {None}
            )
    except Exception:
        return {"available": False, "tags": []}
    return {"available": True, "tags": tags}


@router.post("/admin/models", status_code=201)
async def admin_create(body: ModelBody,
                       ctx: AuthContext = Depends(require("models.manage"))):
    async with get_engine().begin() as conn:
        dup = (
            await conn.execute(
                text("SELECT retired_at FROM model_catalog WHERE tag = :t OR name = :n"),
                {"t": body.tag, "n": body.name},
            )
        ).first()
        if dup:
            # SYS-09: say what clashed in words; a retired row is restored,
            # not re-added (re-adding would break its audit trail).
            raise HTTPException(
                status_code=409,
                detail=(
                    "A retired model already has this tag or display name. "
                    "Restore it from Retired models instead."
                    if dup[0] is not None else
                    "A model with this tag or display name already exists."
                ),
            )
        if body.is_default and not body.enabled:
            raise HTTPException(status_code=409, detail=_DEFAULT_NEEDS_ENABLED)
        if body.is_default:
            await _clear_default(conn, None)
        row = (
            await conn.execute(
                text(
                    "INSERT INTO model_catalog "
                    "(tag, name, purpose, vram_mb, num_ctx, ctx_char_budget, "
                    " provenance, license, enabled, is_default, updated_by) "
                    "VALUES (:tag, :name, :purpose, :vram_mb, :num_ctx, "
                    "        :ctx_char_budget, :provenance, :license, "
                    "        :enabled, :is_default, CAST(:uid AS uuid)) "
                    "RETURNING id"
                ),
                {**body.model_dump(exclude={"group_ids"}), "uid": str(ctx.user["id"])},
            )
        ).first()
        model_id = str(row[0])
        if body.group_ids:
            await _set_groups(conn, model_id, body.group_ids)
    await audit(
        "model.catalog.created", actor_user_id=ctx.user["id"],
        target_type="model", target_id=model_id, ip=ctx.ip,
        user_agent=ctx.user_agent,
        detail={"tag": body.tag, "enabled": body.enabled},
    )
    return {"id": model_id}


@router.patch("/admin/models/{model_id}")
async def admin_update(model_id: UUIDv, body: ModelPatch,
                       ctx: AuthContext = Depends(require("models.manage"))):
    fields = body.model_dump(
        exclude_unset=True, exclude={"group_ids", "retired", "confirm_agents"})
    async with get_engine().begin() as conn:
        cur = await _current(conn, str(model_id))
        if not cur:
            raise HTTPException(status_code=404, detail="model not found")
        is_reranker = fields.get("purpose", cur["purpose"]) == "reranker"
        retiring = body.retired is True and cur["retired_at"] is None
        restoring = body.retired is False and cur["retired_at"] is not None
        if retiring and is_reranker:
            raise HTTPException(
                status_code=409,
                detail="the reranker cannot be removed; turn answer re-ranking off instead",
            )
        if retiring:
            fields["enabled"] = False
        still_retired = cur["retired_at"] is not None and not restoring
        new_enabled = fields.get("enabled", cur["enabled"])
        new_default = fields.get("is_default", cur["is_default"])
        if new_enabled and (still_retired or retiring):
            raise HTTPException(
                status_code=409, detail="Restore the model before enabling it.")
        if fields.get("is_default") and is_reranker:
            raise HTTPException(status_code=409, detail="a reranker cannot be the default model")
        if new_default and not new_enabled:
            raise HTTPException(
                status_code=409,
                detail=_DEFAULT_DISABLE if cur["is_default"] else _DEFAULT_NEEDS_ENABLED,
            )
        # SYS-03: disabling, retiring or narrowing visibility takes the model
        # away from people who may be running agents pinned to it.
        takes_away = (
            (cur["enabled"] and not new_enabled)
            or (body.group_ids is not None
                and _narrows(cur["group_ids"], body.group_ids))
        )
        if takes_away and cur["agent_count"] and not body.confirm_agents:
            raise _agents_refusal(int(cur["agent_count"]))
        if fields.get("is_default"):
            await _clear_default(conn, str(model_id))
        sets = [f"{k} = :{k}" for k in fields]
        if retiring:
            sets.append("retired_at = now()")
        elif restoring:
            sets.append("retired_at = NULL")
        if sets or body.group_ids is not None:
            sets.append("updated_by = CAST(:uid AS uuid)")
            await conn.execute(
                text(
                    f"UPDATE model_catalog SET {', '.join(sets)}, updated_at = now() "
                    "WHERE id = :id"
                ),
                {**fields, "id": str(model_id), "uid": str(ctx.user["id"])},
            )
        if body.group_ids is not None:
            await _set_groups(conn, str(model_id), body.group_ids)
    action = ("model.catalog.retired" if retiring
              else "model.catalog.restored" if restoring
              else "model.catalog.updated")
    await audit(
        action, actor_user_id=ctx.user["id"],
        target_type="model", target_id=str(model_id), ip=ctx.ip,
        user_agent=ctx.user_agent,
        detail={"tag": cur["tag"], "fields": sorted(fields),
                "groups_set": body.group_ids is not None},
    )
    return {"ok": True}


@router.delete("/admin/models/{model_id}")
async def admin_delete(model_id: UUIDv, confirm_agents: bool = False,
                       ctx: AuthContext = Depends(require("models.manage"))):
    """SYS-06: retire, never hard-delete. Kept as DELETE so existing callers
    keep working; the row leaves every picker and the gates (_VISIBLE_SQL)
    but keeps its id, measured figures and visibility for a restore."""
    async with get_engine().begin() as conn:
        cur = await _current(conn, str(model_id))
        if not cur:
            raise HTTPException(status_code=404, detail="model not found")
        # SYS-02: the reranker row IS the appliance-wide re-ranking switch
        # (retrieval.py: no row = off). Disable it instead.
        if cur["purpose"] == "reranker":
            raise HTTPException(
                status_code=409,
                detail="the reranker cannot be removed; turn answer re-ranking off instead",
            )
        if cur["is_default"]:
            raise HTTPException(status_code=409, detail=_DEFAULT_DISABLE)
        if cur["enabled"] and cur["agent_count"] and not confirm_agents:
            raise _agents_refusal(int(cur["agent_count"]))
        if cur["retired_at"] is not None:
            return {"ok": True, "retired": True}  # already retired: no-op
        await conn.execute(
            text(
                "UPDATE model_catalog SET enabled = false, retired_at = now(), "
                "updated_by = CAST(:uid AS uuid), updated_at = now() WHERE id = :id"
            ),
            {"id": str(model_id), "uid": str(ctx.user["id"])},
        )
    await audit(
        "model.catalog.retired", actor_user_id=ctx.user["id"],
        target_type="model", target_id=str(model_id), ip=ctx.ip,
        user_agent=ctx.user_agent, detail={"tag": cur["tag"]},
    )
    return {"ok": True, "retired": True}

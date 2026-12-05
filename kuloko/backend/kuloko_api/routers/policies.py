"""Phase A / WPA-3 — appliance policies: the visible, audited toggle surface.

Locked D3 (docs/phaseA-freshness-plan.md): a retrieval-affecting policy is
a choice a customer makes VISIBLY — a runtime admin flip behind
policies.manage, audited old->new, OFF by default, never env config.
Policy KEYS are migration-defined (the app role cannot INSERT); this
surface only reads and flips values within each key's declared shape.

One policy today:
  retrieval.exclude_expired (bool) — when true, chunks of documents whose
  governance expiry_date has passed are dropped INSIDE classified_retrieve
  (the single gated path; narrowing only). Exclusion is not deletion: the
  documents stay ingested, downloadable, purgeable (D5 retention boundary).
"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text

from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext
from ..rbac import require

router = APIRouter(prefix="/api/admin/policies", tags=["policies"])

# key -> expected python type of the JSONB value (the whole shape contract).
# The read helper enforcement points use is governance.policy_bool (core
# module — retrieval must not import router code).
KNOWN_POLICIES: dict[str, type] = {
    "retrieval.exclude_expired": bool,
    # WP-OR1 (Q-3): "Keep original files". Default false: an upload's original
    # is removed from the appliance once it is indexed (originals.py).
    "documents.keep_originals": bool,
}


class PolicyBody(BaseModel):
    value: bool


@router.get("")
async def list_policies(ctx: AuthContext = Depends(require("policies.manage"))):
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT key, value, updated_at, u.username AS updated_by "
                     "FROM appliance_policies p "
                     "LEFT JOIN users u ON u.id = p.updated_by "
                     "ORDER BY key")
            )
        ).mappings().all()
    return {"policies": [
        {"key": r["key"], "value": r["value"],
         "updated_at": r["updated_at"].isoformat() if r["updated_at"] else None,
         "updated_by": r["updated_by"]}
        for r in rows
    ]}


@router.put("/{key}")
async def set_policy(key: str, body: PolicyBody,
                     ctx: AuthContext = Depends(require("policies.manage"))):
    if key not in KNOWN_POLICIES:
        raise HTTPException(status_code=404, detail="unknown policy")
    async with get_engine().begin() as conn:
        old = (
            await conn.execute(
                text("SELECT value FROM appliance_policies WHERE key = :k"),
                {"k": key},
            )
        ).first()
        await conn.execute(
            text("UPDATE appliance_policies SET value = CAST(:v AS jsonb), "
                 "updated_at = now(), updated_by = :u WHERE key = :k"),
            {"k": key, "v": "true" if body.value else "false",
             "u": str(ctx.user["id"])},
        )
    await audit(
        "policy.updated", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="policy", target_id=key,
        detail={"old": old[0] if old else None, "new": body.value},
    )
    return {"key": key, "value": body.value}

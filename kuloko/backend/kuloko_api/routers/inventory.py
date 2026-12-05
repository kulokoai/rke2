"""Filesystem inventory — browser folder pick → metadata catalog on kuloko-db."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .. import inventory_fs
from ..audit import audit
from ..config import get_settings
from ..deps import AuthContext
from ..rbac import require

router = APIRouter(prefix="/api/inventory", tags=["inventory"])


class InventoryRow(BaseModel):
    share_root: str = Field(min_length=1, max_length=2048)
    relative_path: str = Field(min_length=1, max_length=4096)
    file_name: str = Field(min_length=1, max_length=1024)
    full_path: str | None = Field(default=None, max_length=8192)
    extension: str = ""
    file_type: str = ""
    size_bytes: int = 0
    modified_at: str | None = None
    created_at: str | None = None
    folder: str = ""
    depth: int | None = None
    scanned_at: str | None = None
    tags: str = Field(default="", max_length=512)


class LoadBody(BaseModel):
    rows: list[InventoryRow] = Field(min_length=1)
    # When true: delete existing rows for share_root (body field) before upsert.
    # If share_root is empty/None, TRUNCATE the whole table.
    replace: bool = False
    share_root: str | None = Field(default=None, max_length=2048)
    # Applied to every row that does not already carry tags (whole-scan label).
    tags: str = Field(default="", max_length=512)


@router.get("/status")
async def status(ctx: AuthContext = Depends(require("source.upload"))):
    _ = ctx
    probe = inventory_fs.probe()
    return {
        "enabled": bool(probe.get("configured") and probe.get("reachable")),
        "max_rows_per_request": get_settings().inventory_max_rows_per_request,
        **probe,
    }


@router.post("/load")
async def load(
    body: LoadBody,
    ctx: AuthContext = Depends(require("source.upload")),
):
    if not inventory_fs.inventory_configured():
        raise HTTPException(
            status_code=503,
            detail="Filesystem inventory is not configured on this appliance "
            "(missing inventory loader secret — redeploy).",
        )
    try:
        result = inventory_fs.load_rows(
            [r.model_dump() for r in body.rows],
            replace=body.replace,
            share_root=body.share_root,
            default_tags=body.tags,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        await audit(
            "inventory.load",
            actor_user_id=ctx.user["id"],
            ip=ctx.ip,
            user_agent=ctx.user_agent,
            detail={"error": str(e), "row_count": len(body.rows)},
            success=False,
        )
        raise HTTPException(
            status_code=503, detail=f"Inventory database unreachable: {e}"
        ) from e

    await audit(
        "inventory.load",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        detail={
            "loaded": result["loaded"],
            "replaced": result["replaced"],
            "share_root": result["share_root"],
            "tags": result.get("tags"),
        },
        success=True,
    )
    return result

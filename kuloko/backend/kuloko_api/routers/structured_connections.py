"""WP-S0 — admin CRUD for external Postgres connections."""

from __future__ import annotations

from uuid import UUID as UUIDv

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext
from ..rbac import require
from ..security import encrypt_secret
from ..structured_db import (
    ConnectionTarget,
    StructuredDbError,
    load_connection,
    public_connection_row,
    test_connection,
)

router = APIRouter(prefix="/api/admin/structured/connections", tags=["structured"])

_SSL = ("disable", "allow", "prefer", "require", "verify-ca", "verify-full")


class ConnectionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    host: str = Field(min_length=1, max_length=255)
    port: int = Field(default=5432, ge=1, le=65535)
    dbname: str = Field(min_length=1, max_length=128)
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=512)
    sslmode: str = Field(default="prefer")
    allowed_tables: str = Field(default="", max_length=4000)
    ask_notes: str = Field(default="", max_length=8000)
    enabled: bool = True


class ConnectionPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    host: str | None = Field(default=None, min_length=1, max_length=255)
    port: int | None = Field(default=None, ge=1, le=65535)
    dbname: str | None = Field(default=None, min_length=1, max_length=128)
    username: str | None = Field(default=None, min_length=1, max_length=128)
    password: str | None = Field(default=None, min_length=1, max_length=512)
    sslmode: str | None = None
    allowed_tables: str | None = Field(default=None, max_length=4000)
    ask_notes: str | None = Field(default=None, max_length=8000)
    enabled: bool | None = None


def _check_ssl(mode: str) -> str:
    if mode not in _SSL:
        raise HTTPException(status_code=400, detail=f"sslmode must be one of {_SSL}")
    return mode


async def _fetch(conn_id: str, *, include_deactivated: bool = True) -> dict | None:
    clause = "" if include_deactivated else " AND deactivated_at IS NULL"
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    f"SELECT * FROM structured_connections WHERE id = :id{clause}"
                ),
                {"id": conn_id},
            )
        ).mappings().first()
    return dict(row) if row else None


# Static paths (/test-draft) must be declared before /{connection_id} routes.


@router.get("")
async def list_connections(ctx: AuthContext = Depends(require("structured.manage"))):
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT * FROM structured_connections "
                    "ORDER BY deactivated_at NULLS FIRST, name"
                )
            )
        ).mappings().all()
    return {"connections": [public_connection_row(dict(r)) for r in rows]}


@router.post("", status_code=201)
async def create_connection(
    body: ConnectionCreate,
    ctx: AuthContext = Depends(require("structured.manage")),
):
    _check_ssl(body.sslmode)
    enc = encrypt_secret(body.password)
    async with get_engine().begin() as conn:
        try:
            row = (
                await conn.execute(
                    text(
                        """
                        INSERT INTO structured_connections
                          (name, host, port, dbname, username, password_enc,
                           sslmode, allowed_tables, ask_notes, enabled, created_by)
                        VALUES
                          (:name, :host, :port, :dbname, :username, :password_enc,
                           :sslmode, :allowed_tables, :ask_notes, :enabled,
                           :created_by)
                        RETURNING *
                        """
                    ),
                    {
                        "name": body.name.strip(),
                        "host": body.host.strip(),
                        "port": body.port,
                        "dbname": body.dbname.strip(),
                        "username": body.username.strip(),
                        "password_enc": enc,
                        "sslmode": body.sslmode,
                        "allowed_tables": body.allowed_tables.strip(),
                        "ask_notes": body.ask_notes.strip(),
                        "enabled": body.enabled,
                        "created_by": str(ctx.user["id"]),
                    },
                )
            ).mappings().one()
        except Exception as e:  # noqa: BLE001
            msg = str(e)
            if "uq_structured_connections_name" in msg:
                raise HTTPException(
                    status_code=409, detail="A connection with that name already exists."
                ) from e
            if "ask_notes" in msg and "does not exist" in msg:
                raise HTTPException(
                    status_code=503,
                    detail=(
                        "Database is missing column ask_notes — redeploy so "
                        "migration 0031 runs, then try again."
                    ),
                ) from e
            if "structured_connections" in msg and "does not exist" in msg:
                raise HTTPException(
                    status_code=503,
                    detail=(
                        "structured_connections table missing — redeploy so "
                        "migration 0030 runs, then try again."
                    ),
                ) from e
            raise HTTPException(
                status_code=400,
                detail=f"Could not save connection: {msg}",
            ) from e
    await audit(
        "structured.connection.create",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        target_type="structured_connection",
        target_id=str(row["id"]),
        detail={"name": row["name"], "host": row["host"], "dbname": row["dbname"]},
    )
    return public_connection_row(dict(row))


@router.patch("/{connection_id}")
async def patch_connection(
    connection_id: UUIDv,
    body: ConnectionPatch,
    ctx: AuthContext = Depends(require("structured.manage")),
):
    existing = await _fetch(str(connection_id))
    if existing is None or existing.get("deactivated_at") is not None:
        raise HTTPException(status_code=404, detail="Connection not found.")
    fields = body.model_dump(exclude_unset=True)
    if "sslmode" in fields:
        _check_ssl(fields["sslmode"])
    if "password" in fields:
        fields["password_enc"] = encrypt_secret(fields.pop("password"))
    if not fields:
        return public_connection_row(existing)

    sets = []
    params: dict = {"id": str(connection_id)}
    for key, val in fields.items():
        if key in (
            "name", "host", "dbname", "username", "allowed_tables", "ask_notes",
        ) and isinstance(val, str):
            val = val.strip()
        sets.append(f"{key} = :{key}")
        params[key] = val
    sets.append("updated_at = now()")
    sql = (
        f"UPDATE structured_connections SET {', '.join(sets)} "
        "WHERE id = :id AND deactivated_at IS NULL RETURNING *"
    )
    async with get_engine().begin() as conn:
        try:
            row = (await conn.execute(text(sql), params)).mappings().first()
        except Exception as e:  # noqa: BLE001
            if "uq_structured_connections_name" in str(e):
                raise HTTPException(
                    status_code=409, detail="A connection with that name already exists."
                ) from e
            raise
    if row is None:
        raise HTTPException(status_code=404, detail="Connection not found.")
    await audit(
        "structured.connection.update",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        target_type="structured_connection",
        target_id=str(connection_id),
        detail={"fields": sorted(k for k in fields if k != "password_enc")},
    )
    return public_connection_row(dict(row))


@router.post("/{connection_id}/deactivate")
async def deactivate_connection(
    connection_id: UUIDv,
    ctx: AuthContext = Depends(require("structured.manage")),
):
    async with get_engine().begin() as conn:
        row = (
            await conn.execute(
                text(
                    """
                    UPDATE structured_connections
                    SET deactivated_at = now(), enabled = false, updated_at = now()
                    WHERE id = :id AND deactivated_at IS NULL
                    RETURNING *
                    """
                ),
                {"id": str(connection_id)},
            )
        ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="Connection not found.")
    await audit(
        "structured.connection.deactivate",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        target_type="structured_connection",
        target_id=str(connection_id),
        detail={"name": row["name"]},
    )
    return public_connection_row(dict(row))


@router.post("/{connection_id}/test")
async def test_one(
    connection_id: UUIDv,
    ctx: AuthContext = Depends(require("structured.manage")),
):
    try:
        # Allow testing a disabled-but-active row (admin may re-enable after).
        target = await load_connection(str(connection_id), for_query=False)
        result = test_connection(target)
        ok, detail = True, (
            f"ok as {result.get('db_user')}@{result.get('db_name')}; "
            f"{len(result.get('allowed_visible') or [])} allowed tables visible"
        )
    except StructuredDbError as e:
        ok, detail, result = False, str(e), None
    except Exception as e:  # noqa: BLE001
        ok, detail, result = False, f"Connection failed: {e}", None

    async with get_engine().begin() as conn:
        await conn.execute(
            text(
                """
                UPDATE structured_connections
                SET last_tested_at = now(), last_test_ok = :ok,
                    last_test_detail = :detail, updated_at = now()
                WHERE id = :id
                """
            ),
            {"id": str(connection_id), "ok": ok, "detail": detail[:2000]},
        )
    await audit(
        "structured.connection.test",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        target_type="structured_connection",
        target_id=str(connection_id),
        success=ok,
        detail={"detail": detail},
    )
    if not ok:
        raise HTTPException(status_code=400, detail=detail)
    return {"ok": True, "detail": detail, "result": result}


@router.post("/test-draft")
async def test_draft(
    body: ConnectionCreate,
    ctx: AuthContext = Depends(require("structured.manage")),
):
    """Test credentials before save — password never persisted."""
    from ..structured_db import parse_allowed_tables

    _check_ssl(body.sslmode)
    target = ConnectionTarget(
        id=None,
        name=body.name.strip() or "draft",
        host=body.host.strip(),
        port=body.port,
        dbname=body.dbname.strip(),
        username=body.username.strip(),
        password=body.password,
        sslmode=body.sslmode,
        allowed_tables=parse_allowed_tables(body.allowed_tables),
        ask_notes=body.ask_notes.strip(),
    )
    try:
        result = test_connection(target)
    except Exception as e:  # noqa: BLE001
        await audit(
            "structured.connection.test_draft",
            actor_user_id=ctx.user["id"],
            ip=ctx.ip,
            user_agent=ctx.user_agent,
            success=False,
            detail={"host": body.host, "dbname": body.dbname, "reason": str(e)},
        )
        raise HTTPException(status_code=400, detail=f"Connection failed: {e}") from e
    await audit(
        "structured.connection.test_draft",
        actor_user_id=ctx.user["id"],
        ip=ctx.ip,
        user_agent=ctx.user_agent,
        success=True,
        detail={"host": body.host, "dbname": body.dbname},
    )
    return {"ok": True, "result": result}

"""External structured DB — NL→SQL beta with D-δ rails (show SQL, SELECT-only)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..db import get_engine
from ..deps import AuthContext
from ..rbac import require
from ..structured_db import (
    StructuredDbError,
    ask_select,
    resolve_target,
    rows_to_xlsx,
    run_select,
    schema_profile,
    structured_enabled,
    suggest_questions,
)

router = APIRouter(prefix="/api/structured", tags=["structured"])


class AskBody(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    connection_id: str | None = None


class SqlBody(BaseModel):
    sql: str = Field(min_length=1, max_length=8000)
    connection_id: str | None = None


async def _require_enabled() -> None:
    if not await structured_enabled():
        raise HTTPException(
            status_code=503,
            detail="Structured database query is not enabled on this appliance.",
        )


@router.get("/status")
async def status(ctx: AuthContext = Depends(require("query.run"))):
    return {"enabled": await structured_enabled()}


@router.get("/connections")
async def list_for_query(ctx: AuthContext = Depends(require("query.run"))):
    """Enabled, non-deactivated connections — id + name only for the picker."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    """
                    SELECT id, name FROM structured_connections
                    WHERE deactivated_at IS NULL AND enabled
                    ORDER BY name
                    """
                )
            )
        ).mappings().all()
    return {"connections": [{"id": str(r["id"]), "name": r["name"]} for r in rows]}


@router.get("/schema")
async def schema(
    connection_id: str | None = None,
    ctx: AuthContext = Depends(require("query.run")),
):
    _ = ctx
    await _require_enabled()
    try:
        target = await resolve_target(connection_id)
        return schema_profile(target)
    except StructuredDbError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"Database unreachable: {e}") from e


@router.get("/suggestions")
async def suggestions(
    connection_id: str | None = None,
    ctx: AuthContext = Depends(require("query.run")),
):
    """Schema-derived example questions for the chosen connection (no LLM)."""
    _ = ctx
    await _require_enabled()
    try:
        target = await resolve_target(connection_id)
        profile = schema_profile(target)
        return {
            "connection_id": target.id,
            "connection_name": target.name,
            "suggestions": suggest_questions(profile),
        }
    except StructuredDbError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"Database unreachable: {e}") from e


@router.post("/ask")
async def ask(body: AskBody, ctx: AuthContext = Depends(require("query.run"))):
    """NL → SQL (local model) → validate → execute (one repair if Postgres refuses)."""
    await _require_enabled()
    try:
        target = await resolve_target(body.connection_id)
        result = await ask_select(body.question, target)
    except StructuredDbError as e:
        await audit(
            "structured.ask", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"question": body.question[:500],
                    "connection_id": body.connection_id, "reason": str(e)},
        )
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        await audit(
            "structured.ask", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"question": body.question[:500],
                    "connection_id": body.connection_id, "reason": str(e)},
        )
        raise HTTPException(status_code=503, detail=f"Query failed: {e}") from e

    await audit(
        "structured.ask", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=True,
        detail={"question": body.question[:500], "sql": result.sql,
                "connection_id": body.connection_id,
                "row_count": result.row_count, "truncated": result.truncated},
    )
    return {
        "question": body.question,
        "connection_id": body.connection_id,
        "sql": result.sql,
        "columns": result.columns,
        "rows": result.rows,
        "row_count": result.row_count,
        "truncated": result.truncated,
    }


@router.post("/sql")
async def run_sql(body: SqlBody, ctx: AuthContext = Depends(require("query.run"))):
    """Run caller-supplied SQL through the same rails (for shown-SQL edit/retry)."""
    await _require_enabled()
    try:
        target = await resolve_target(body.connection_id)
        result = run_select(body.sql, target)
    except StructuredDbError as e:
        await audit(
            "structured.sql", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"sql": body.sql[:2000], "connection_id": body.connection_id,
                    "reason": str(e)},
        )
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        await audit(
            "structured.sql", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"sql": body.sql[:2000], "connection_id": body.connection_id,
                    "reason": str(e)},
        )
        raise HTTPException(status_code=503, detail=f"Query failed: {e}") from e

    await audit(
        "structured.sql", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=True,
        detail={"sql": result.sql, "connection_id": body.connection_id,
                "row_count": result.row_count, "truncated": result.truncated},
    )
    return {
        "connection_id": body.connection_id,
        "sql": result.sql,
        "columns": result.columns,
        "rows": result.rows,
        "row_count": result.row_count,
        "truncated": result.truncated,
    }


@router.post("/export")
async def export_xlsx(body: SqlBody, ctx: AuthContext = Depends(require("query.run"))):
    """Re-run the shown SQL under D-δ rails and return an .xlsx download."""
    await _require_enabled()
    try:
        target = await resolve_target(body.connection_id)
        result = run_select(body.sql, target)
        payload = rows_to_xlsx(result, sheet_title=target.name or "results")
    except StructuredDbError as e:
        await audit(
            "structured.export", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"sql": body.sql[:2000], "connection_id": body.connection_id,
                    "reason": str(e)},
        )
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        await audit(
            "structured.export", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            detail={"sql": body.sql[:2000], "connection_id": body.connection_id,
                    "reason": str(e)},
        )
        raise HTTPException(status_code=503, detail=f"Export failed: {e}") from e

    await audit(
        "structured.export", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=True,
        detail={"sql": result.sql, "connection_id": body.connection_id,
                "row_count": result.row_count, "bytes": len(payload)},
    )
    filename = "kuloko-query.xlsx"
    return Response(
        content=payload,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )

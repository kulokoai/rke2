"""GET /api/audit — read-only, filterable, paginated view of the append-only
audit trail. Behind audit.view.

AUD-03 adds GET /api/audit/export: the same filters, as a CSV attachment,
capped at EXPORT_CAP rows. The export is itself audited (audit.exported,
with the filters and row count) so a disclosure can be traced to who
pulled it and what they asked for.

WP-AC5a (Q-15, AC0 §4 row 10): rows carrying `scope_case_ids` are ABSENT for
a reader who is neither a member of one of those cases nor a custodian — in
the list, its total and the export alike (one predicate, _where). A
custodian who is not a member sees them with document names replaced by the
case handle (case_rules.mask_scoped_row); members see them as written."""

import csv
import io
import json
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlalchemy import text

from ..access import case_handles, member_case_ids
from ..audit import audit
from ..case_rules import mask_scoped_row
from ..db import get_engine
from ..document_identity import display_names
from ..deps import AuthContext
from ..rbac import require

router = APIRouter(prefix="/api/audit", tags=["audit"])

# AUD-03: a 5-user appliance writes on the order of thousands of events a
# month; 50k rows is a few MB of CSV, built in memory. Anything larger is a
# narrower filter, not a bigger buffer — the response says it was truncated.
EXPORT_CAP = 50_000

_SELECT = (
    "SELECT a.id, a.ts, a.actor_user_id, u.username AS actor_username, "
    "u.display_name AS actor_display_name, "
    "a.action, a.target_type, a.target_id, a.ip, a.user_agent, "
    "a.detail, a.success, a.scope_case_ids "
    "FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id "
)


class _Reader:
    """Who is reading: their member cases and whether they are a custodian."""

    def __init__(self, member_cases: set[str], custodian: bool):
        self.member_cases = member_cases
        self.custodian = custodian


async def _reader(conn, ctx: AuthContext) -> _Reader:
    return _Reader(await member_case_ids(conn, ctx.user["id"]),
                   "cases.custodian" in (ctx.permissions or set()))


def _where(reader: _Reader, actor, action, success, since, until) -> tuple[str, dict]:
    """The one filter predicate the list and the export share — so an
    export always holds exactly the rows the screen said matched.
    WP-AC5a: and the one case-scope filter, so a hidden row leaves no
    count residue in `total` either."""
    where, params = ["true"], {}
    if not reader.custodian:
        where.append("(a.scope_case_ids IS NULL OR cardinality(a.scope_case_ids) = 0 "
                     "OR a.scope_case_ids && CAST(:member_cases AS uuid[]))")
        params["member_cases"] = sorted(reader.member_cases)
    if actor:
        where.append("a.actor_user_id = :actor")
        params["actor"] = str(actor)
    if action:
        where.append("a.action LIKE :action || '%'")
        params["action"] = action
    if success is not None:
        where.append("a.success = :success")
        params["success"] = success
    if since:
        where.append("a.ts >= :since")
        params["since"] = since
    if until:
        where.append("a.ts <= :until")
        params["until"] = until
    return " AND ".join(where), params


async def _present(conn, reader: _Reader, rows) -> list[dict]:
    """Rows as this reader may see them: a scoped row not shared with one of
    the reader's cases (so the reader is a custodian) is masked to the
    handle. `scope_case_ids` itself never leaves the server."""
    masked_ids = {str(c) for r in rows for c in (r["scope_case_ids"] or [])
                  if not ({str(x) for x in r["scope_case_ids"]} & reader.member_cases)}
    handles = await case_handles(conn, masked_ids)
    out = []
    for r in rows:
        item = dict(r)
        scope = {str(c) for c in (item.pop("scope_case_ids", None) or [])}
        if scope and not (scope & reader.member_cases):
            item = mask_scoped_row(
                item, ", ".join(sorted(handles.get(c, "case") for c in scope)))
        out.append(item)
    return out


@router.get("")
async def list_audit(
    ctx: AuthContext = Depends(require("audit.view")),
    # A UUID, so a malformed id is a 422, not a database error.
    actor: UUID | None = Query(default=None, description="actor user id"),
    action: str | None = Query(default=None, description="action prefix, e.g. auth."),
    success: bool | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    async with get_engine().connect() as conn:
        reader = await _reader(conn, ctx)
        cond, params = _where(reader, actor, action, success, since, until)
        total = (
            await conn.execute(
                text(f"SELECT count(*) FROM audit_log a WHERE {cond}"), params
            )
        ).scalar_one()
        rows = (
            await conn.execute(
                text(
                    _SELECT
                    + f"WHERE {cond} ORDER BY a.id DESC LIMIT :limit OFFSET :offset"
                ),
                {**params, "limit": limit, "offset": offset},
            )
        ).mappings().all()
        # WP-AC2: a document row also names the document as people know it.
        # The reader already shows target_id (the identity) to audit.view
        # holders, so this adds a label, not access.
        disp = await display_names(
            conn, [r["target_id"] for r in rows if r["target_type"] == "document"])
        items = []
        for r in rows:
            item = dict(r)
            if r["target_type"] == "document" and r["target_id"]:
                item["target_display_name"] = disp.get(r["target_id"], r["target_id"])
            items.append(item)
        # WP-AC5a: after the display name is attached, so the mask covers it.
        items = await _present(conn, reader, items)
    return {"total": total, "limit": limit, "offset": offset, "items": items}


_CSV_COLUMNS = [
    "id", "ts_utc", "actor_user_id", "actor_username", "actor_display_name",
    "action", "target_type", "target_id", "success", "ip", "user_agent", "detail",
]


def _cell(value) -> str:
    """A CSV-safe cell. Values are user-influenced (usernames typed at the
    login form, filenames), so a leading = + - @ or tab/CR is prefixed with
    an apostrophe: a spreadsheet must never evaluate an audit record."""
    if value is None:
        return ""
    s = value if isinstance(value, str) else str(value)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def _detail_json(detail) -> str | None:
    # The driver normally hands jsonb back decoded; tolerate a raw string.
    if detail is None:
        return None
    if isinstance(detail, str):
        return detail
    return json.dumps(detail, default=str, sort_keys=True)


@router.get("/export")
async def export_audit(
    ctx: AuthContext = Depends(require("audit.view")),
    actor: UUID | None = Query(default=None, description="actor user id"),
    action: str | None = Query(default=None, description="action prefix, e.g. auth."),
    success: bool | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
):
    """AUD-03: the filtered trail as CSV, newest first (the screen's order).
    Same audit.view gate and the same _where predicate as the list."""
    async with get_engine().connect() as conn:
        reader = await _reader(conn, ctx)
        cond, params = _where(reader, actor, action, success, since, until)
        total = (
            await conn.execute(
                text(f"SELECT count(*) FROM audit_log a WHERE {cond}"), params
            )
        ).scalar_one()
        rows = (
            await conn.execute(
                text(_SELECT + f"WHERE {cond} ORDER BY a.id DESC LIMIT :cap"),
                {**params, "cap": EXPORT_CAP},
            )
        ).mappings().all()
        rows = await _present(conn, reader, rows)

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(_CSV_COLUMNS)
    for r in rows:
        ts = r["ts"]
        writer.writerow([_cell(v) for v in (
            r["id"],
            ts.astimezone(timezone.utc).isoformat() if ts else None,
            r["actor_user_id"], r["actor_username"], r["actor_display_name"],
            r["action"], r["target_type"], r["target_id"],
            "true" if r["success"] else "false",
            r["ip"], r["user_agent"],
            _detail_json(r["detail"]),
        )])

    truncated = total > len(rows)
    filters = {
        "actor": str(actor) if actor else None, "action": action,
        "success": success,
        "since": since.isoformat() if since else None,
        "until": until.isoformat() if until else None,
    }
    await audit(
        "audit.exported", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent,
        detail={"filters": filters, "row_count": len(rows),
                "matched": total, "truncated": truncated,
                "format": "csv"},
    )
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
    return Response(
        # BOM so a spreadsheet opens accented names as UTF-8.
        content="﻿" + buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="kuloko-audit-{stamp}.csv"',
            "X-Kuloko-Export-Rows": str(len(rows)),
            "X-Kuloko-Export-Matched": str(total),
            "X-Kuloko-Export-Truncated": "true" if truncated else "false",
            "Cache-Control": "no-store",
        },
    )

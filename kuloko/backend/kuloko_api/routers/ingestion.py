"""Ingestion status: the Node-RED callback relay target + the events feed
for the documents screen.

POST /internal/ingestion/callback — called by rag-ui's thin relay (the flow
still POSTs to rag-ui, per the untouchable BFF_CALLBACK_URL env on Mike's
node-red service; rag-ui forwards here instead of writing SQLite).
Authenticated by the shared INGESTION_CALLBACK_SECRET header, not a session —
it is machine-to-machine and never exposed through Caddy (internal network
only; Caddy routes /api/*, not /internal/*).

GET /api/ingestion/events — recent pipeline events, behind source.view.
"""

import hmac
import logging

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from sqlalchemy import text

from ..compartments import hidden_document_names, user_compartment_set
from ..config import get_settings
from ..db import get_engine
from ..document_identity import display_names
from ..deps import AuthContext
from ..rbac import effective_levels, require

log = logging.getLogger("kuloko.ingestion")
router = APIRouter(tags=["ingestion"])


class CallbackBody(BaseModel):
    documentId: str | None = None
    displayName: str | None = None
    stage: str
    attemptNumber: int | None = None
    chunkCount: int | None = None
    occurredAt: str | None = None
    detail: dict | None = None


@router.post("/internal/ingestion/callback")
async def ingestion_callback(
    body: CallbackBody,
    x_ingestion_secret: str = Header(default=""),
):
    secret = get_settings().ingestion_callback_secret or ""
    if not secret or not hmac.compare_digest(x_ingestion_secret, secret):
        raise HTTPException(status_code=401, detail="bad callback secret")
    async with get_engine().begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO ingestion_events "
                "(document_id, display_name, stage, attempt_number, chunk_count, detail) "
                "VALUES (:d, :n, :s, :a, :c, CAST(:x AS jsonb))"
            ),
            {
                "d": body.documentId, "n": body.displayName, "s": body.stage,
                "a": body.attemptNumber, "c": body.chunkCount,
                "x": __import__("json").dumps(body.detail or {}),
            },
        )
    return {"ok": True}


# governance.PAGE_RE in Postgres form: a split page's parent document.
PAGE_PARENT_RE = r"^(.+)-page-[0-9]+(\.pdf)$"
PAGE_PARENT_REPLACEMENT = r"\1\2"

# Per-document event number: how many events this document has had up to
# and including this one. It replaces the global id in replies (AC1-η).
EVENT_SEQ_SQL = (
    "(SELECT count(*) FROM ingestion_events e2 "
    "WHERE e2.display_name = e.display_name AND e2.id <= e.id)"
)


def visible_events_where(*, by_name: bool) -> str:
    """WP-AC1 (AC1-η): the events feed's visibility, in SQL, applied BEFORE
    the LIMIT — the clearance of the document (own mapping or its parent's;
    unmapped = the ladder floor, as document_rank has it) and the compartment
    guard (own name or parent in the hidden set). Rows without a document
    name are not shown: nothing ties them to a document the caller may see."""
    parent = ("regexp_replace(e.display_name, CAST(:page_re AS text), "
              "CAST(:page_rep AS text), 'i')")
    clauses = [
        "e.display_name IS NOT NULL",
        "NOT (e.display_name = ANY(:hidden))",
        f"NOT ({parent} = ANY(:hidden))",
        "COALESCE((SELECT max(c.rank) FROM document_classifications dc "  # level-order: a document's/object's own level, not access
        "JOIN classifications c ON c.id = dc.classification_id "
        f"WHERE dc.document_name IN (e.display_name, {parent})), "
        "(SELECT min(rank) FROM classifications)) = ANY(:ranks)",
    ]
    if by_name:
        clauses.insert(0, "e.display_name = :n")
    return " AND ".join(clauses)


@router.get("/api/ingestion/events")
async def ingestion_events(
    ctx: AuthContext = Depends(require("source.view")),
    display_name: str | None = None,
    limit: int = 100,
):
    """Recent pipeline events the caller may see, newest first.

    WP-AC1 (AC1-η): visibility is part of the query, so a page of `limit`
    is that many VISIBLE events, and an event above the caller's clearance
    is never returned (it used to be: the feed checked compartments only,
    after the LIMIT). Each event carries `seq`, its number among its own
    document's events, instead of the table's global id: the global id
    counted every document's events, so the gaps between visible ids showed
    how much was happening out of sight. `seq` counts only events of a
    document the caller can see, and orders them the same way."""
    limit = max(1, min(limit, 500))
    comp_set = await user_compartment_set(ctx.user["id"])
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    async with get_engine().connect() as conn:
        hidden = await hidden_document_names(conn, comp_set)
        params: dict = {"limit": limit, "hidden": sorted(hidden),
                        "ranks": levels.ranks,
                        "page_re": PAGE_PARENT_RE, "page_rep": PAGE_PARENT_REPLACEMENT}
        if display_name:
            params["n"] = display_name
        rows = (
            await conn.execute(
                text(
                    "SELECT e.ts, e.document_id, e.display_name, e.stage, "
                    "e.attempt_number, e.chunk_count, e.detail, "
                    f"{EVENT_SEQ_SQL} AS seq "
                    "FROM ingestion_events e "
                    f"WHERE {visible_events_where(by_name=bool(display_name))} "
                    "ORDER BY e.id DESC LIMIT :limit"
                ),
                params,
            )
        ).mappings().all()
        # WP-AC2: `display_name` here is the flow's name for the file, i.e.
        # the document IDENTITY (it is also the filter parameter above). The
        # name people know rides beside it as `document_display_name`, for
        # exactly the events already filtered to visible documents.
        disp = await display_names(conn, [r["display_name"] for r in rows])
    return {"events": [{**dict(r),
                        "document_display_name": disp.get(r["display_name"], r["display_name"])}
                       for r in rows]}

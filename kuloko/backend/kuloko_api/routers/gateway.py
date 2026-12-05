"""WP5a — the gateway: the pipeline behind auth.

POST /api/query          requires query.run      → Node-RED POST /query
POST /api/ingest/upload  requires source.upload  → Node-RED POST /upload

Node-RED flows are NOT modified; these forward to the same internal endpoints
the UI called directly before the gate, and stream the response back
unaltered. Node-RED down → clean audited 503.

Audit: query.run rows carry a sha256 question-hash (never the question text —
queries may contain case-sensitive material) + latency; ingest.upload rows
carry filename/size/sha256.
"""

import hashlib
import json
import logging
import re
import time
import uuid
from datetime import date
from pathlib import Path

import httpx
from fastapi import APIRouter, Depends, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..access import labels_only, member_case_by_handle
from ..case_rules import is_handle
from ..audit import audit
from ..compartments import (assignable_compartments,
                            covered_compartment_labels, user_compartment_set)
from ..config import get_settings
from ..db import get_engine
from ..deps import AuthContext
from ..document_identity import (display_basename, display_names, mint_unused,
                                 record_new, resolve_replace_target,
                                 rewrite_answer_text, target_classification_code)
from ..faces import face_records_for_answer
from ..governance import (freshness, governance_changes, governance_row,
                          governance_rows, governance_upsert, parent_of,
                          parse_upload_governance, resolve_owner)
from ..media import (MEDIA_HEAD_BYTES, MEDIA_IMAGE_EXTENSIONS, media_upsert,
                     parse_upload_media)
from ..levels import default_level, refusal_for
from ..originals import (clean_location, drop_previews, keep_originals,
                         latest_origin, make_preview, record_origin,
                         write_preview)
from ..rbac import effective_levels, require
from ..video_types import (VIDEO_EXTENSIONS, VIDEO_LABEL, sniff_video,
                           video_signature_matches)
from ..query_filters import (
    apply_filters_to_points,
    has_any_filter_input,
    normalize_term_filters,
    recap_points,
    resolve_allowed_sources,
)
from ..retrieval import classified_retrieve, trim_points_to_budget
from .models import visible_models
from .purge import remove_vectors, resolve_purge_names

log = logging.getLogger("kuloko.gateway")
router = APIRouter(prefix="/api", tags=["gateway"])

_client: httpx.AsyncClient | None = None


def get_client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        s = get_settings()
        _client = httpx.AsyncClient(
            base_url=s.node_red_url,
            timeout=httpx.Timeout(
                connect=s.gateway_connect_timeout_seconds,
                read=s.gateway_read_timeout_seconds,
                write=s.gateway_read_timeout_seconds,
                pool=s.gateway_connect_timeout_seconds,
            ),
        )
    return _client


async def close_client() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
    _client = None


class HistoryTurn(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(max_length=8000)


class QueryFiltersBody(BaseModel):
    """Raw composer Advanced filters. All keys optional; omitted when unused."""

    filenames: str | None = Field(default=None, max_length=2000)
    contents: str | None = Field(default=None, max_length=2000)
    created_from: str | None = Field(default=None, max_length=10)
    created_to: str | None = Field(default=None, max_length=10)
    modified_from: str | None = Field(default=None, max_length=10)
    modified_to: str | None = Field(default=None, max_length=10)
    ingested_from: str | None = Field(default=None, max_length=10)
    ingested_to: str | None = Field(default=None, max_length=10)
    # WP-V3a: photo capture time, on the camera's local clock. A day
    # (YYYY-MM-DD) or a minute (YYYY-MM-DDTHH:MM).
    captured_from: str | None = Field(default=None, max_length=16)
    captured_to: str | None = Field(default=None, max_length=16)


class QueryBody(BaseModel):
    query: str = Field(min_length=1)
    top_k: int | None = Field(default=None, ge=1, le=200)
    # Forwarded verbatim; the flow re-sanitizes and caps its own budgets.
    output_format: str | None = Field(default=None, max_length=32)
    chat_model: str | None = Field(default=None, max_length=64)
    history: list[HistoryTurn] | None = Field(default=None, max_length=20)
    # WP2b (P4): the Builder's Test Prompt tags its query with the prompt id.
    # Same gated path as every query — this only ADDS a prompt.test slug
    # check, a visibility check on the prompt, and a prompt.test audit row.
    prompt_test_id: str | None = Field(default=None, max_length=64)
    filters: QueryFiltersBody | None = None


_INVOICE_LIKE = re.compile(r"(invoice|inv|remittance|statement)", re.IGNORECASE)


def _source_classifications(points: list[dict]) -> dict[str, dict]:
    """source filename -> its classification (from the highest-ranked point;
    a document lives in exactly one collection)."""
    out: dict[str, dict] = {}
    for p in points:
        src = (p.get("payload") or {}).get("source") or "unknown"
        if src not in out and p.get("_classification"):
            out[src] = p["_classification"]
    return out


_EXCERPT_CHARS = 300
_PAGE_FILE_RE = re.compile(r"-page-(\d+)\.pdf$", re.IGNORECASE)


_VIDEO_SOURCE_RE = re.compile(r"\.(mp4|mov|avi|mkv|webm|m4v)$", re.IGNORECASE)
_MOMENT_RE = re.compile(r"\[(\d{2}):(\d{2}):(\d{2})(?:-\d{2}:\d{2}:\d{2})?\]")
_QUERY_WORD_RE = re.compile(r"[a-z0-9]{3,}")


def _video_moment(texts: list[str], query: str) -> dict | None:
    """The timed line of a video that best matches the question.

    A video's chunks are timed lines ("[00:00:39] Text on screen: VAN
    4471"). The result card shows the moment that matched and the viewer
    opens there, instead of the chunk's first line. Matched on the
    question's words; with none in common, the first moment.
    """
    words = set(_QUERY_WORD_RE.findall(query.lower()))
    best: tuple[int, int, str] | None = None  # (-overlap, seconds, line)
    for raw in texts:
        flat = " ".join(str(raw or "").split())
        marks = list(_MOMENT_RE.finditer(flat))
        for i, mark in enumerate(marks):
            end = marks[i + 1].start() if i + 1 < len(marks) else len(flat)
            line = flat[mark.start():end].strip()
            seconds = int(mark.group(1)) * 3600 + int(mark.group(2)) * 60 + int(mark.group(3))
            overlap = len(words & set(_QUERY_WORD_RE.findall(line.lower())))
            key = (-overlap, seconds, line)
            if best is None or key[:2] < best[:2]:
                best = key
    if best is None:
        return None
    line = best[2]
    excerpt = line if len(line) <= _EXCERPT_CHARS else line[:_EXCERPT_CHARS].rstrip() + "…"
    return {"excerpt": excerpt, "moment": best[1]}


def _source_excerpts(points: list[dict], query: str = "") -> dict[str, dict]:
    """CHT-09: source filename -> {excerpt, page} from its highest-ranked
    point, so a reader can check the answer against the passage that was
    actually used. Built ONLY from the points this caller already retrieved
    (clearance- and compartment-gated above) — no new lookup, no new
    exposure. Page comes from the point payload when ingestion recorded it,
    else from a split-PDF page file's name (<stem>-page-N.pdf); else None."""
    out: dict[str, dict] = {}
    for p in points:
        payload = p.get("payload") or {}
        src = payload.get("source") or "unknown"
        if src in out:
            continue
        raw = " ".join(str(payload.get("text") or "").split())
        if not raw:
            continue
        excerpt = raw if len(raw) <= _EXCERPT_CHARS else raw[:_EXCERPT_CHARS].rstrip() + "…"
        page = payload.get("page_number")
        if not isinstance(page, int):
            m = _PAGE_FILE_RE.search(src)
            page = int(m.group(1)) if m else None
        out[src] = {"excerpt": excerpt, "page": page}
    # A video's excerpt is the moment that matched, with its time.
    for src in list(out):
        if not _VIDEO_SOURCE_RE.search(src):
            continue
        moment = _video_moment(
            [(p.get("payload") or {}).get("text") or "" for p in points
             if ((p.get("payload") or {}).get("source") or "") == src],
            query,
        )
        if moment:
            out[src] = {"excerpt": moment["excerpt"], "page": None, "moment": moment["moment"]}
    return out


async def _source_freshness(sources: list[str]) -> dict[str, dict]:
    """WPA-3: source filename -> freshness {colour, reason}, from the parent
    document's governance row (page files inherit, same as classification).
    The same pure scoring the register shows — one implementation."""
    parents = {s: parent_of(s) for s in sources}
    async with get_engine().connect() as conn:
        gov = await governance_rows(conn, list(set(parents.values())))
    today = date.today()
    return {s: freshness(gov.get(p), today) for s, p in parents.items()}


async def _source_compartments(sources: list[str],
                               allowed: frozenset[str]) -> dict[str, dict]:
    """WP-C5: source filename -> {key, label} of its compartment, ONLY where
    the caller's covered set includes it — one call into THE chip gate
    (compartments.covered_compartment_labels; page files inherit the
    parent's tag, same as classification and freshness above). Uncovered
    and untagged sources are absent, never null (D4)."""
    if not sources:
        return {}
    async with get_engine().connect() as conn:
        return await covered_compartment_labels(conn, sources, allowed)


async def _source_captures(sources: list[str]) -> dict[str, dict]:
    """WP-V3a: source filename -> when the photo was taken, for sources that
    are photos with a known capture time. Decorates only the already-gated
    retrieved set (like freshness); never GPS, never camera make/model.
    `local` is the camera's wall clock; `source` says who supplied it."""
    if not sources:
        return {}
    try:
        async with get_engine().connect() as conn:
            rows = await _capture_rows(conn, sources)
    except Exception:
        # A decoration, never a reason to fail an answer.
        log.exception("capture-time enrichment failed; answering without it")
        return {}
    out: dict[str, dict] = {}
    for r in rows:
        entry = {"local": r["capture_local"].strftime("%Y-%m-%dT%H:%M:%S"),
                 "source": r["capture_time_source"]}
        if r["camera_label"]:
            entry["camera"] = r["camera_label"]
        out[r["document_name"]] = entry
    return out


async def _capture_rows(conn, sources: list[str]):
    return (
        await conn.execute(
            text("SELECT document_name, capture_local, capture_time_source, "
                 "camera_label FROM media_assets "
                 "WHERE document_name = ANY(:names) AND capture_local IS NOT NULL"),
            {"names": sources},
        )
    ).mappings().all()


def _enrich_sources(body: bytes, cls_by_source: dict[str, dict],
                    fresh_by_source: dict[str, dict],
                    comp_by_source: dict[str, list],
                    excerpt_by_source: dict[str, dict] | None = None,
                    capture_by_source: dict[str, dict] | None = None,
                    display_by_source: dict[str, str] | None = None) -> bytes:
    """WP1a-2 + WPA-3 + WP-C5: every result carries its source collection's
    classification, its governance freshness, and (for covered viewers) its
    compartment label. CHT-09 adds the excerpt/page of the passage used.
    Additive enrichment of the flow's response shape; unparseable bodies
    pass through untouched."""
    excerpt_by_source = excerpt_by_source or {}
    capture_by_source = capture_by_source or {}
    try:
        data = json.loads(body)
        if isinstance(data.get("sources"), list):
            for s in data["sources"]:
                if isinstance(s, dict) and s.get("source") in cls_by_source:
                    s["classification"] = cls_by_source[s["source"]]
                if isinstance(s, dict) and s.get("source") in fresh_by_source:
                    s["freshness"] = fresh_by_source[s["source"]]
                if isinstance(s, dict) and s.get("source") in comp_by_source:
                    s["labels"] = comp_by_source[s["source"]]  # WP-AC4a: a list
                if isinstance(s, dict) and s.get("source") in excerpt_by_source:
                    s["excerpt"] = excerpt_by_source[s["source"]]["excerpt"]
                    s["page"] = excerpt_by_source[s["source"]]["page"]
                    if "moment" in excerpt_by_source[s["source"]]:
                        s["moment"] = excerpt_by_source[s["source"]]["moment"]
                if isinstance(s, dict) and s.get("source") in capture_by_source:
                    s["capture"] = capture_by_source[s["source"]]
        if display_by_source:
            _apply_display_names(data, display_by_source)
        return json.dumps(data).encode()
    except Exception:
        return body


def _apply_display_names(data: dict, display_by_source: dict[str, str]) -> None:
    """WP-AC2 (γ, Tery 2026-11-04): each source gains `display_name` beside
    the identity it already carries, and the answer text names documents by
    their display names. `display_by_source` is built ONLY from this
    response's own visible (already gated) source set, so the rewrite can
    never name anything retrieval filtered out."""
    if isinstance(data.get("sources"), list):
        for s in data["sources"]:
            if isinstance(s, dict) and s.get("source") in display_by_source:
                s["display_name"] = display_by_source[s["source"]]
    if isinstance(data.get("answer"), str):
        data["answer"] = rewrite_answer_text(data["answer"], display_by_source)


def _rewrite_sse_frame(frame: bytes, display_by_source: dict[str, str]) -> bytes:
    """One flow SSE frame (without its trailing blank line). Only an
    `answer` frame is changed (γ); every other frame passes byte-for-byte."""
    try:
        text_ = frame.decode("utf-8")
    except UnicodeDecodeError:
        return frame
    lines = text_.split("\n")
    data_idx = [i for i, l in enumerate(lines) if l.startswith("data:")]
    if len(data_idx) != 1:
        return frame
    i = data_idx[0]
    try:
        payload = json.loads(lines[i][5:].strip())
    except ValueError:
        return frame
    if not isinstance(payload, dict) or payload.get("type") != "answer":
        return frame
    _apply_display_names(payload, display_by_source)
    lines[i] = "data: " + json.dumps(payload, separators=(",", ":"))
    return "\n".join(lines).encode("utf-8")


@router.post("/query")
async def query(body: QueryBody, request: Request,
                ctx: AuthContext = Depends(require("query.run"))):
    """WP1a-2 — clearance-gated retrieval runs NATIVELY here (never touching
    a collection above the caller's clearance), then the ranked, classified
    results are handed to the flow's additive /query-classified entry for
    generation. Mike's original /query flow path is no longer called."""
    s = get_settings()
    if len(body.query) > s.query_max_chars:
        raise HTTPException(status_code=422, detail="query too long")
    qhash = hashlib.sha256(body.query.encode()).hexdigest()

    levels = await effective_levels(ctx.user["id"])

    clearance = levels.top
    # WP-C1: resolve the caller's compartment membership HERE (the caller's
    # side of the predicate contract) and pass it in — classified_retrieve
    # never looks it up itself, so the WP-C4 agent caller can pass an
    # intersected set through the same argument.
    compartment_set = await user_compartment_set(ctx.user["id"])

    # WP1a-4: a chat_model override must name a catalog model the caller is
    # allowed to see (enabled + group-visible). Server-side claim, like every
    # other Phase 1a gate — the picker merely mirrors this list.
    # The matched catalog row also supplies the model's capacity figures
    # (num_ctx + measured ctx_char_budget) so the generation prompt is sized
    # for the model that will actually run — the one-size handoff parked the
    # 7B against its context window (Nightjar bug, 2026-07-08).
    caller_models = await visible_models(ctx.user["id"])
    selected_model: dict | None = None
    if body.chat_model:
        selected_model = next(
            (m for m in caller_models if m["tag"] == body.chat_model), None)
        if selected_model is None:
            await audit(
                "query.model_refused", actor_user_id=ctx.user["id"],
                ip=ctx.ip, user_agent=ctx.user_agent, success=False,
                detail={"question_hash": qhash, "chat_model": body.chat_model,
                        "clearance": clearance["code"]},
            )
            raise HTTPException(status_code=403, detail="model not permitted")
    else:
        # flow default (env) is the catalog default; size for it
        selected_model = next(
            (m for m in caller_models if m["is_default"]),
            caller_models[0] if caller_models else None)

    # WP2b (P4): Test Prompt = a normal query with bookkeeping. Uniform
    # enforcement: retrieval below is the same clearance-gated path; testing
    # adds no data access a plain query would not have.
    if body.prompt_test_id:
        try:
            uuid.UUID(body.prompt_test_id)
        except ValueError:
            raise HTTPException(status_code=404, detail="prompt not found")
        perms = ctx.permissions or set()
        if "prompt.test" not in perms:
            await audit(
                "authz.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=False,
                detail={"required": "prompt.test", "path": request.url.path},
            )
            raise HTTPException(status_code=403, detail="forbidden")
        from .prompts import _SELECT as _PROMPT_SELECT, prompt_visible
        async with get_engine().connect() as conn:
            prow = (
                await conn.execute(
                    text(_PROMPT_SELECT + " WHERE p.id = CAST(:id AS uuid)"),
                    {"id": body.prompt_test_id},
                )
            ).mappings().first()
        if prow is None or not prompt_visible(
            prow, user_id=ctx.user["id"],
            levels=levels, perms=perms,
        ):
            raise HTTPException(status_code=404, detail="prompt not found")
        await audit(
            "prompt.test", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, target_type="prompt",
            target_id=body.prompt_test_id,
            detail={"name": prow["name"], "question_hash": qhash,
                    "model": (selected_model or {}).get("tag")},
        )

    async def audit_query(status: int | str, latency_ms: int, ok: bool, **extra):
        await audit(
            "query.run", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=ok,
            detail={"question_hash": qhash, "latency_ms": latency_ms,
                    "status": status, "clearance": clearance["code"],
                    "clearance_rank": clearance["rank"],
                    # WP-AC3a: the held set the query ran with.
                    "levels": sorted(levels.codes), **extra},
        )

    start = time.monotonic()
    raw_filters = body.filters.model_dump(exclude_none=True) if body.filters else None
    upstream_filters: dict | None = None
    retrieve_k = body.top_k
    if has_any_filter_input(raw_filters):
        upstream_filters = normalize_term_filters(raw_filters)
        try:
            async with get_engine().connect() as conn:
                allowed = await resolve_allowed_sources(
                    conn, raw_filters,
                    levels=levels,
                    compartments=compartment_set,
                )
            if allowed is not None:
                # Empty list is meaningful: date range matched no visible docs.
                upstream_filters["allowed_sources"] = allowed
        except Exception:
            log.exception("advanced-filters date resolve failed; applying term filters only")
        if upstream_filters:
            asked = body.top_k if body.top_k and body.top_k > 0 else s.retrieval_top_k
            retrieve_k = min(asked * 4, 200)

    try:
        retrieval = await classified_retrieve(
            body.query, levels, top_k=retrieve_k,
            compartments=compartment_set,
        )
    except Exception:
        latency = int((time.monotonic() - start) * 1000)
        log.exception("retrieval failed")
        await audit_query("retrieval_error", latency, False)
        raise HTTPException(status_code=503, detail="retrieval unavailable")

    points = retrieval["points"]
    if upstream_filters:
        points = apply_filters_to_points(points, upstream_filters)
        points = recap_points(points, body.top_k or s.retrieval_top_k)
    if retrieval["mode"] == "scroll":
        # Billing-total parity: the flow's deterministic extraction only ever
        # reads invoice-like, non-empty chunks — pre-filter with its exact
        # predicate so the handoff body stays small.
        points = [
            p for p in points
            if _INVOICE_LIKE.search((p.get("payload") or {}).get("source") or "")
            and ((p.get("payload") or {}).get("text") or "").strip()
        ]
    else:
        # Budget trim shared with the agent's gather step (WP-B1 factoring;
        # semantics unchanged — see retrieval.trim_points_to_budget).
        points = trim_points_to_budget(points, s.handoff_ctx_char_cap)
    cls_by_source = _source_classifications(points)
    fresh_by_source = await _source_freshness(list(cls_by_source))
    # WP-C5: chip labels for the sources this viewer covers — the retrieval
    # above already dropped non-covered docs, so this decorates only what
    # the caller may see; empty for a non-coverer by construction.
    comp_by_source = await _source_compartments(list(cls_by_source),
                                                compartment_set)
    # CHT-09: from the same (already gated, already trimmed) points.
    excerpt_by_source = _source_excerpts(points, body.query)
    # WP-V3a: capture time for photo sources, same already-gated set.
    capture_by_source = await _source_captures(list(cls_by_source))
    # WP-AC2 (γ): display names for exactly this visible source set.
    async with get_engine().connect() as conn:
        display_by_source = await display_names(conn, list(cls_by_source))
    audit_extra = {
        "collections": retrieval["collections"],
        "retrieval_mode": retrieval["mode"],
        "reranked": retrieval.get("reranked", False),
        # WPA-3: the policy state rides every query audit row, so an
        # excluded-expired outcome is always explainable after the fact.
        "exclude_expired": retrieval.get("exclude_expired", False),
        "expired_dropped": retrieval.get("expired_dropped", 0),
        # WP-C1: compartment scoping on every retrieval row, the way the
        # clearance cap is recorded above — the log PROVES a non-member's
        # query ran with a set that cannot cover the tag, and how many
        # candidates the filter dropped. Ids only (the log must not become
        # a labels oracle for shoulder-surfed screens; admins can join).
        "compartments": labels_only(compartment_set),
        "compartment_dropped": retrieval.get("compartment_dropped", 0),
        "results": len(points),
        "filters_active": bool(upstream_filters),
    }

    # The printed records of people the question names, for a caller who
    # may search faces: the answer can then say who Catherine Orozco is.
    # Read under the caller's own face access filter; they ride ahead of
    # the documents and are not documents (no classification frame entry -
    # the Faces section shows them). A failure only leaves them out.
    face_records: list[dict] = []
    if retrieval["mode"] != "scroll" and "face.search" in (ctx.permissions or set()):
        try:
            face_records = await face_records_for_answer(
                body.query, levels=levels,
                compartment_ids=compartment_set,
            )
        except Exception:
            log.exception("face records for the answer failed; answering without them")
    if face_records:
        audit_extra["face_records"] = len(face_records)

    handoff: dict = {
        "query": body.query,
        "points": face_records + points,
        "embed_tokens": retrieval["embed_tokens"],
    }
    if body.top_k:
        handoff["top_k"] = body.top_k
    if body.output_format:
        handoff["output_format"] = body.output_format
    if body.chat_model:
        handoff["chat_model"] = body.chat_model
    if selected_model:
        handoff["chat_model_num_ctx"] = selected_model.get("num_ctx") or 4096
        if selected_model.get("ctx_char_budget"):
            handoff["chat_model_ctx_chars"] = selected_model["ctx_char_budget"]
    if body.history:
        # Conversation history finally reaches generation (it was collected
        # by the UI and dropped server-side). Re-cap defensively; the flow
        # charges it against the model's context budget.
        handoff["history"] = [
            {"role": t.role, "content": t.content[:800]}
            for t in body.history[-10:]
        ]
    if upstream_filters:
        handoff["filters"] = upstream_filters

    sse = "text/event-stream" in request.headers.get("accept", "")
    try:
        if not sse:
            upstream = await get_client().post("/query-classified", json=handoff)
            latency = int((time.monotonic() - start) * 1000)
            await audit_query(upstream.status_code, latency,
                              upstream.status_code < 500, **audit_extra)
            return Response(
                content=_enrich_sources(upstream.content, cls_by_source,
                                        fresh_by_source, comp_by_source,
                                        excerpt_by_source, capture_by_source,
                                        display_by_source),
                status_code=upstream.status_code,
                media_type=upstream.headers.get("content-type", "application/json"),
            )

        # SSE: one injected classification frame, then the flow's frames
        # unaltered; audit once the stream ends.
        req = get_client().build_request(
            "POST", "/query-classified", json=handoff,
            headers={"accept": "text/event-stream"},
        )
        upstream = await get_client().send(req, stream=True)

        async def relay():
            frame = {"type": "classification", "clearance": clearance,
                     "sources": cls_by_source, "freshness": fresh_by_source,
                     # WP-C5: covered-only chip labels (empty map for a
                     # non-coverer — absence-shaped, like the JSON path).
                     # WP-AC4a: source -> the LIST of held labels.
                     "labels": comp_by_source,
                     # CHT-09: passage + page per retrieved source.
                     "excerpts": excerpt_by_source,
                     # WP-V3a: photo capture time per retrieved source.
                     "captures": capture_by_source,
                     # WP-AC2: identity -> display name, same gated set.
                     "display_names": display_by_source}
            # Compact separators — same wire style as the flow's frames.
            yield f"data: {json.dumps(frame, separators=(',', ':'))}\n\n".encode()
            try:
                # WP-AC2 (γ): frames are re-cut on their blank-line boundary
                # so the one `answer` frame can name documents by display
                # name; every other frame passes through byte-for-byte.
                pending = b""
                async for chunk in upstream.aiter_bytes():
                    pending += chunk.replace(b"\r\n", b"\n")
                    while b"\n\n" in pending:
                        frame_b, pending = pending.split(b"\n\n", 1)
                        yield _rewrite_sse_frame(frame_b, display_by_source) + b"\n\n"
                if pending:
                    yield _rewrite_sse_frame(pending, display_by_source)
            finally:
                await upstream.aclose()
                latency = int((time.monotonic() - start) * 1000)
                await audit_query(upstream.status_code, latency,
                                  upstream.status_code < 500, sse=True,
                                  **audit_extra)

        return StreamingResponse(
            relay(), status_code=upstream.status_code,
            media_type=upstream.headers.get("content-type", "text/event-stream"),
        )
    except httpx.ConnectError:
        latency = int((time.monotonic() - start) * 1000)
        await audit_query("unreachable", latency, False, **audit_extra)
        raise HTTPException(status_code=503, detail="pipeline unavailable")
    except httpx.TimeoutException:
        latency = int((time.monotonic() - start) * 1000)
        await audit_query("timeout", latency, False, **audit_extra)
        raise HTTPException(status_code=503, detail="pipeline timeout")


async def _resolve_upload_classification(
    ctx: AuthContext, requested_code: str | None, filename: str,
) -> dict:
    """WP1a-1 (phase1-decisions.md D3): resolve and enforce the upload's
    classification, server-side.

    - default (no code sent) = the uploader's own clearance ceiling — the
      fail-safe default; a forgotten selection over-protects, never leaks
    - above own ceiling: always refused
    - below own ceiling: refused without classification.downgrade
    Every refusal is audited as ingest.denied with the requested/ceiling
    codes. Returns the chosen classification row.
    """
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT id, code, rank, display_label, collection_name "
                    "FROM classifications ORDER BY rank"
                )
            )
        ).mappings().all()
    by_code = {r["code"]: dict(r) for r in rows}
    by_rank = {r["rank"]: dict(r) for r in rows}

    async def deny(reason: str, status: int, requested: str | None):
        await audit(
            "ingest.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=filename,
            detail={"filename": filename, "reason": reason,
                    "requested_classification": requested,
                    "clearance": clearance["code"]},
        )
        raise HTTPException(status_code=status, detail=reason)

    if requested_code is None or requested_code == "":
        # WP-AC3a (Q-25): the default is the most sensitive held level.
        chosen = by_code.get(default_level(levels))
        if chosen is None:  # ladder misconfiguration — refuse, never guess
            await deny("classification unresolved", 500, None)
        return chosen

    chosen = by_code.get(requested_code)
    if chosen is None:
        await deny("unknown classification", 422, requested_code)
    # WP-AC3a (Q-25): any held level; one that is not the most sensitive
    # held level needs classification.downgrade. A level not held is
    # refused with today's wording.
    reason = refusal_for(levels, chosen, ctx.permissions)
    if reason is not None:
        await deny(reason, 403, requested_code)
    return chosen


# ── Pre-ingestion file-type validation (feature request 2026-07-11) ─────────
# A .jwpub uploaded as if it were a PDF ran the whole pipeline to a
# zero-content document. Unsupported types are now rejected AT THE GATE,
# before any mapping/pipeline work, with an audited decision. The allowlist
# is MEASURED — every entry was proven to extract real text on this
# pipeline (PDF/TXT: production corpus; DOCX/MD/HTML: marker probes
# 2026-07-11; PPTX/XLSX/PNG/JPEG: marker probes + end-to-end 2026-07-12).
# Probed and REJECTED for the list — Docling documents them but THIS build
# extracts zero content (the jwpub/rtf class): ODT, ODS, ODP, EPUB
# (odfpy absent from the image). RTF is deliberately absent: two live
# RTFs skipped empty. Content is checked where practical, not extension
# alone — a renamed archive must not slip through.
def _video_ingest_enabled() -> bool:
    # Read at import, so it must never fail the import: tooling and tests that
    # load this module without the stack's environment (no DB/Redis secrets)
    # get video OFF — fail closed — rather than an ImportError.
    try:
        return bool(get_settings().video_ingest_enabled)
    except Exception:  # noqa: BLE001
        return False


_VIDEO_INGEST = _video_ingest_enabled()
SUPPORTED_UPLOAD_EXTENSIONS = (
    ".pdf", ".docx", ".pptx", ".xlsx", ".txt", ".md", ".html", ".htm", ".py",
    ".png", ".jpg", ".jpeg",
    # WP-PV1: only while KULOKO_VIDEO_INGEST_ENABLED is on (config.py).
) + (VIDEO_EXTENSIONS if _VIDEO_INGEST else ())
_SUPPORTED_LABEL = "PDF, DOCX, PPTX, XLSX, TXT, MD, HTML, PY, PNG, JPEG" + (
    f", {VIDEO_LABEL}" if _VIDEO_INGEST else "")
# OOXML container -> the member that proves it is what its extension says
_OOXML_REQUIRED_MEMBER = {
    ".docx": "word/document.xml",
    ".pptx": "ppt/presentation.xml",
    ".xlsx": "xl/workbook.xml",
}


def _sniff_container(head: bytes) -> str | None:
    """Best-effort content identification for clearer rejection messages."""
    if head.startswith(b"%PDF-"):
        return "pdf"
    if head.startswith(b"PK\x03\x04"):
        return "zip archive"
    if head.startswith(b"{\\rtf"):
        return "rtf"
    if head.startswith(b"\x89PNG"):
        return "png image"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpeg image"
    return sniff_video(head)


def _decodes_as_text(head: bytes) -> bool:
    if b"\x00" in head:
        return False
    try:
        head.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


async def _validate_upload_type(file: UploadFile, name: str) -> str | None:
    """Returns a rejection reason, or None when the upload is acceptable.
    The caller has already seek(0)'d; this leaves the stream at 0 again."""
    ext = Path(name).suffix.lower()
    if ext == ".rtf":
        # Common enough to deserve the explicit remedy (Docling does not
        # extract RTF on this build — verified with live documents).
        return ("RTF files aren't supported — please convert to PDF or "
                "DOCX and re-upload")
    if ext not in SUPPORTED_UPLOAD_EXTENSIONS:
        return f"unsupported file type '{ext or '(none)'}'"
    head = await file.read(4096)
    await file.seek(0)
    detected = _sniff_container(head)
    if ext == ".pdf":
        if not head.startswith(b"%PDF-"):
            return f"content does not match .pdf (detected: {detected or 'unknown'})"
    elif ext in _OOXML_REQUIRED_MEMBER:
        if not head.startswith(b"PK\x03\x04"):
            return f"content does not match {ext} (detected: {detected or 'unknown'})"
        import io as _io
        import zipfile as _zipfile
        data = await file.read()
        await file.seek(0)
        member = _OOXML_REQUIRED_MEMBER[ext]
        try:
            with _zipfile.ZipFile(_io.BytesIO(data)) as z:
                if member not in z.namelist():
                    return (f"content does not match {ext} "
                            f"(archive has no {member})")
        except _zipfile.BadZipFile:
            return f"content does not match {ext} (corrupt archive)"
    elif ext == ".png":
        if not head.startswith(b"\x89PNG"):
            return f"content does not match .png (detected: {detected or 'unknown'})"
    elif ext in (".jpg", ".jpeg"):
        if not head.startswith(b"\xff\xd8\xff"):
            return f"content does not match {ext} (detected: {detected or 'unknown'})"
    elif ext in VIDEO_EXTENSIONS:
        # Reached only while video ingest is on (SUPPORTED_UPLOAD_EXTENSIONS).
        if not video_signature_matches(ext, head):
            return f"content does not match {ext} (detected: {detected or 'unknown'})"
    else:  # .txt / .md / .html / .htm / .py — must at least be decodable text
        if head and not _decodes_as_text(head):
            return (f"content does not look like text for {ext} "
                    f"(detected: {detected or 'binary data'})")
    return None


async def _resolve_upload_labels(
    ctx: AuthContext, requested: list[str] | None, filename: str,
) -> tuple[list[dict], set[str]]:
    """WP-AC4a (was WP-C2's single compartment): resolve the OPTIONAL upload
    labels (a list of label ids).

    - empty (the default, "No compartment change") -> []: a new document gets
      no label; a replace keeps the labels it has (D8's absent-field idiom)
    - any selected without documents.compartment -> audited 403
    - any unknown / not assignable / inactive -> audited 404, one
      indistinguishable refusal (no existence oracle on label ids)
    Returns (chosen [{id,key,label,visibility}], the actor's assignable
    id-set — the caller re-checks a replaced document's existing labels
    against it, C6-theta over the set)."""
    wanted = sorted({str(r) for r in (requested or []) if str(r).strip()})
    perms = ctx.permissions or set()
    if not wanted:
        if "documents.compartment" not in perms:
            return [], set()
        async with get_engine().connect() as conn:
            rows = await assignable_compartments(
                conn, ctx.user["id"], "compartments.manage" in perms)
        return [], {r["id"] for r in rows}

    async def deny(reason: str, status: int):
        await audit(
            "ingest.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=filename,
            detail={"filename": filename, "reason": reason,
                    "requested_labels": wanted},
        )
        raise HTTPException(status_code=status, detail=reason)

    if "documents.compartment" not in perms:
        await deny("compartment assignment not permitted", 403)
    async with get_engine().connect() as conn:
        rows = await assignable_compartments(
            conn, ctx.user["id"], "compartments.manage" in perms)
    by_id = {r["id"]: r for r in rows}
    if any(w not in by_id for w in wanted):
        await deny("compartment not found", 404)
    return [by_id[w] for w in wanted], set(by_id)


async def _resolve_upload_case(ctx: AuthContext, handle: str | None,
                               filename: str, is_replace: bool) -> dict | None:
    """WP-AC5a "Restrict to…": None when no case was chosen ("Not
    restricted", Q-10). Otherwise the OPEN restricted case `handle` where
    the caller is an active member — anything else (missing, malformed,
    closed, archived, not a member) is ONE refusal, 404 "case not found",
    audited WITHOUT the handle (an audit reader must not learn which typed
    handles exist). A replace keeps its document's cases: restricting an
    existing document is copy-in or move (Q-7), never a re-upload."""
    if not handle or not handle.strip():
        return None

    async def deny(reason: str, status: int, detail: str):
        await audit(
            "ingest.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=filename,
            detail={"filename": filename, "reason": reason},
        )
        raise HTTPException(status_code=status, detail=detail)

    if is_replace:
        await deny("case on a replace", 422,
                   "A replacement keeps its document's cases. Copy a document into a case instead.")
    handle = handle.strip()
    row = None
    if is_handle(handle):
        async with get_engine().connect() as conn:
            row = await member_case_by_handle(conn, ctx.user["id"], handle, states=("open",))
    if row is None:
        await deny("case not found", 404, "case not found")
    return row


async def _inherited_access(ctx: AuthContext, inherit: dict) -> tuple[dict, list[dict]]:
    """WP-AC5a copy-in (Q-7): the original's level and labels, each of which
    the caller must HOLD (they passed the visibility gate on the original,
    so they do; a change in between refuses with the document 404)."""
    levels = await effective_levels(ctx.user["id"])
    code = inherit.get("classification_code")
    ids = sorted({str(i) for i in inherit.get("label_ids") or []})
    async with get_engine().connect() as conn:
        chosen = (
            await conn.execute(
                text("SELECT id, code, rank, display_label, collection_name "
                     "FROM classifications WHERE code = :c"),
                {"c": code},
            )
        ).mappings().first()
        rows = []
        if ids:
            rows = (
                await conn.execute(
                    text("SELECT id, key, label, visibility FROM compartments "
                         "WHERE active AND CAST(id AS text) = ANY(:ids)"),
                    {"ids": ids},
                )
            ).mappings().all()
    held = set(labels_only(await user_compartment_set(ctx.user["id"])))
    labs = [{"id": str(r["id"]), "key": r["key"], "label": r["label"],
             "visibility": r["visibility"]} for r in rows]
    if (chosen is None or not levels.holds_code(code) or len(labs) != len(ids)
            or any(lab["id"] not in held for lab in labs)):
        raise HTTPException(status_code=404, detail="document not found")
    return dict(chosen), labs


_FACE_IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}


async def _write_photo_preview(file: UploadFile, doc_name: str) -> None:
    """WP-OR1: a PNG/JPEG upload's 640 px preview, under rag-files/previews/."""
    if Path(doc_name).suffix.lower() not in MEDIA_IMAGE_EXTENSIONS:
        return
    try:
        await file.seek(0)
        data = await file.read()
        made = await make_preview(data) if data else None
        if made is not None:
            write_preview(doc_name, *made)
    except Exception:  # noqa: BLE001
        log.exception("preview not written for %s", doc_name)


async def _queue_document_image_faces(file: UploadFile, *, doc_name: str,
                                      classification: dict, ctx: AuthContext,
                                      keep_original: bool = True) -> None:
    """Queue an uploaded image for face indexing (face_queue, media_kind
    "image"). Off unless KULOKO_VIDEO_FACE_INDEX is on. Never fails the
    upload: the document is already in the pipeline."""
    content_type = _FACE_IMAGE_TYPES.get(Path(doc_name).suffix.lower())
    if content_type is None or not get_settings().video_face_index:
        return
    try:
        from ..face_queue import enqueue as enqueue_face
        await file.seek(0)
        data = await file.read()
        if not data:
            return
        enqueue_face(data, filename=doc_name, content_type=content_type,
                     classification=classification, compartment_id=None,
                     actor_user_id=str(ctx.user["id"]), ip=ctx.ip,
                     user_agent=ctx.user_agent, media_kind="image",
                     keep_original=keep_original)
    except Exception:  # noqa: BLE001
        log.exception("face indexing not queued for %s", doc_name)


@router.post("/ingest/upload")
async def ingest_upload(file: UploadFile,
                        classification: str | None = Form(default=None),
                        # WP-AC4a: OPTIONAL label ids (repeat the field for
                        # several); none = "No compartment change".
                        labels: list[str] = Form(default=[]),
                        # WP-AC2: OPTIONAL identity of a document this upload
                        # REPLACES. Absent = a new document with its own
                        # identity, whatever its file name.
                        replace: str | None = Form(default=None),
                        # Phase A / WPA-1 — OPTIONAL governance capture
                        # (docs/phaseA-freshness-plan.md D1). All fail-open:
                        # ingestion never blocks on metadata, invalid values
                        # are ignored + surfaced in the audit row, and no
                        # field is ever defaulted (owner in particular).
                        gov_owner: str | None = Form(default=None),
                        gov_department: str | None = Form(default=None),
                        gov_source_system: str | None = Form(default=None),
                        gov_tags: str | None = Form(default=None),
                        gov_expiry_date: str | None = Form(default=None),
                        gov_review_interval_days: str | None = Form(default=None),
                        gov_reviewed: str | None = Form(default=None),
                        # WP-V4a — OPTIONAL photo capture context. Fail-open
                        # (the governance idiom); ignored for non-photos.
                        media_case_number: str | None = Form(default=None),
                        media_camera_label: str | None = Form(default=None),
                        media_timezone: str | None = Form(default=None),
                        media_clock_offset_s: str | None = Form(default=None),
                        media_captured_at: str | None = Form(default=None),
                        # WP-AC5a: OPTIONAL "Restrict to…" — the handle of an
                        # OPEN restricted case the uploader is a member of.
                        case_handle: str | None = Form(default=None),
                        # WP-OR1: OPTIONAL where the original lives. The
                        # desktop app sends the picked file's path (kind
                        # local/network); a browser may send a typed one.
                        # Fail-open: a bad value is recorded as none.
                        location: str | None = Form(default=None),
                        location_kind: str | None = Form(default=None),
                        ctx: AuthContext = Depends(require("source.upload"))):
    return await ingest_document(
        file, classification=classification, labels=labels,
        replace=replace, case_handle=case_handle,
        location=location, location_kind=location_kind,
        gov_owner=gov_owner, gov_department=gov_department,
        gov_source_system=gov_source_system, gov_tags=gov_tags,
        gov_expiry_date=gov_expiry_date,
        gov_review_interval_days=gov_review_interval_days,
        gov_reviewed=gov_reviewed,
        media_case_number=media_case_number,
        media_camera_label=media_camera_label, media_timezone=media_timezone,
        media_clock_offset_s=media_clock_offset_s,
        media_captured_at=media_captured_at, ctx=ctx)


async def ingest_document(file: UploadFile, *, ctx: AuthContext,
                          classification: str | None = None,
                          labels: list[str] | None = None,
                          replace: str | None = None,
                          identity: str | None = None,
                          gov_owner: str | None = None,
                          gov_department: str | None = None,
                          gov_source_system: str | None = None,
                          gov_tags: str | None = None,
                          gov_expiry_date: str | None = None,
                          gov_review_interval_days: str | None = None,
                          gov_reviewed: str | None = None,
                          media_case_number: str | None = None,
                          media_camera_label: str | None = None,
                          media_timezone: str | None = None,
                          media_clock_offset_s: str | None = None,
                          media_captured_at: str | None = None,
                          case_handle: str | None = None,
                          case_copy_of: tuple[str, str] | None = None,
                          inherit: dict | None = None,
                          location: str | None = None,
                          location_kind: str | None = None,
                          carry_origin: bool = False):
    """THE upload handler (web upload, Prep submit, Retry all come here).

    WP-AC5a: `case_handle` restricts the new document to an OPEN restricted
    case the caller is an active member of (else the uniform 404 "case not
    found"); its case_documents row rides the SAME transaction as the level
    and labels, before the pipeline sees the file (default deny, A-2).
    In-process only (never form fields): `case_copy_of` = (source identity,
    source sha256) records the row as a copy-in (Q-7); `inherit` =
    {"classification_code", "label_ids"} gives a copy its original's level
    and labels — each must be HELD by the caller (who can see the original,
    so holds them all); the upload resolvers' downgrade/assign rules are
    not applied, because a copy lowers nothing and widens nothing.

    WP-AC2: a new upload (`replace` absent) is stored under a freshly minted
    identity and never touches an existing document, whatever its name. A
    replace names a target identity, which must pass
    document_identity.resolve_replace_target (visible, then not held) before
    anything is written; it then keeps that identity. `identity` is for
    in-process callers only (Prep mints before it writes a sidecar, G-8) and
    is never a form field.

    WP-OR1: every upload records its origin (location, SHA-256, size, and
    whether the appliance keeps the original under the setting at this
    moment) in the same transaction as its level. `carry_origin` (in-process,
    Retry only: the same bytes again) keeps the latest recorded location."""
    # Hash + size while the file sits in FastAPI's spool (disk-backed for
    # large uploads), then forward as the same multipart shape the flow's
    # extract-file node expects (field name "file").
    hasher = hashlib.sha256()
    size = 0
    while chunk := await file.read(1024 * 1024):
        hasher.update(chunk)
        size += len(chunk)
    await file.seek(0)
    checksum = hasher.hexdigest()
    origin_location, origin_kind, location_ignored = clean_location(location, location_kind)
    keep_original = await keep_originals()
    # WP-AC2: the uploaded file name is the DISPLAY name only (basename,
    # Q-24). The identity is minted or resolved below and is the only name
    # forwarded to the flow (this also closes O-1: a multipart name with
    # `../` never reaches the flow's landing path).
    display_name = display_basename(file.filename)
    is_replace = bool(replace)
    if is_replace:
        doc_name = await resolve_replace_target(ctx, replace)
        # A replacement is stored under the target's name, and the flow parses
        # by extension: the bytes must be the same type as the target.
        if Path(display_name).suffix.lower() != Path(doc_name).suffix.lower():
            raise HTTPException(
                status_code=422,
                detail="A replacement must be the same file type as the document it replaces.")
    elif identity:
        doc_name = identity  # minted by an in-process caller (Prep)
    else:
        async with get_engine().connect() as conn:
            doc_name = await mint_unused(conn, display_name)

    # Type gate first — an unsupported or mislabelled file must never
    # create a mapping, a document id, or a pipeline run. The UI pre-checks
    # extensions for friendliness; THIS is the enforcement point.
    rejection = await _validate_upload_type(file, display_name)
    if rejection is not None:
        await audit(
            "ingest.rejected", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            # A refused new upload never had an identity anyone will see.
            target_type="document",
            target_id=doc_name if is_replace else display_name,
            detail={"filename": doc_name if is_replace else display_name,
                    "display_name": display_name,
                    "size": size, "sha256": checksum,
                    "reason": rejection,
                    "supported": list(SUPPORTED_UPLOAD_EXTENSIONS)},
        )
        raise HTTPException(
            status_code=415,
            detail=f"Upload rejected: {rejection}. "
                   f"Supported formats: {_SUPPORTED_LABEL}.",
        )

    # ε (Tery, 2026-11-04): a replace with no level chosen keeps the target's
    # current level. The resolver still applies every rule (above clearance
    # refused; below the caller's ceiling needs classification.downgrade).
    if is_replace and not classification:
        classification = await target_classification_code(doc_name)
    # A refused NEW upload is audited under the file name the uploader sent:
    # its minted identity is never created, so nobody could look it up.
    audit_name = doc_name if is_replace else display_name
    if inherit is not None:
        chosen, label_choice = await _inherited_access(ctx, inherit)
        comp_assignable = {lab["id"] for lab in label_choice}
    else:
        chosen = await _resolve_upload_classification(ctx, classification, audit_name)
        label_choice, comp_assignable = await _resolve_upload_labels(
            ctx, labels, audit_name)
    upload_case = await _resolve_upload_case(ctx, case_handle, audit_name, is_replace)
    case_scope = [str(upload_case["id"])] if upload_case else None
    document_id = str(uuid.uuid4())

    gov_fields, gov_ignored = parse_upload_governance(
        owner=gov_owner, department=gov_department,
        source_system=gov_source_system, tags=gov_tags,
        expiry_date=gov_expiry_date,
        review_interval_days=gov_review_interval_days,
        reviewed=gov_reviewed,
    )

    # WP-V4a: a photo's capture context. The appliance reads EXIF from the
    # bytes it received — never a client's claim about them. The head is
    # read once here (the stream is rewound for the forward below).
    media_fields, media_ignored = parse_upload_media(
        case_number=media_case_number, camera_label=media_camera_label,
        timezone_name=media_timezone, clock_offset_s=media_clock_offset_s,
        captured_at=media_captured_at,
    )
    media_head: bytes | None = None
    if Path(doc_name).suffix.lower() in MEDIA_IMAGE_EXTENSIONS:
        media_head = await file.read(MEDIA_HEAD_BYTES)
        await file.seek(0)
    elif media_fields:
        media_ignored.update({k: "not a photo" for k in media_fields})
        media_fields = {}
    media_summary: dict | None = None

    # Record the mapping BEFORE the pipeline sees the file: if anything
    # downstream hiccups, the document is already (over-)classified, never
    # unmapped. Re-upload under a different level is recorded as a
    # reclassification — the audit row carries the previous code (stale
    # vectors in the previous collection are WP1a-5 purge territory).
    previous_code: str | None = None
    async with get_engine().begin() as conn:
        prev = (
            await conn.execute(
                text(
                    "SELECT c.code FROM document_classifications dc "
                    "JOIN classifications c ON c.id = dc.classification_id "
                    "WHERE dc.document_name = :n"
                ),
                {"n": doc_name},
            )
        ).first()
        if prev is not None and prev[0] != chosen["code"]:
            previous_code = prev[0]
        await conn.execute(
            text(
                "INSERT INTO document_classifications "
                "(document_name, classification_id, classified_by) "
                "VALUES (:n, :cid, :uid) "
                "ON CONFLICT (document_name) DO UPDATE SET "
                "classification_id = EXCLUDED.classification_id, "
                "classified_by = EXCLUDED.classified_by, updated_at = now()"
            ),
            {"n": doc_name, "cid": str(chosen["id"]), "uid": str(ctx.user["id"])},
        )
        # WP-AC2 (β): a new document's identity row rides the SAME
        # transaction as its classification mapping. A replace keeps the
        # target's row (or, for a legacy target, its absence) as it is.
        if not is_replace:
            await record_new(conn, doc_name, display_name, ctx.user["id"])

        # WP-OR1: the origin rides the SAME transaction. A Retry (the same
        # bytes again) keeps where the original was recorded to live.
        if carry_origin and origin_kind == "none":
            prior = await latest_origin(conn, doc_name)
            if prior is not None and prior["sha256"] == checksum:
                origin_location, origin_kind = prior["location"], prior["location_kind"]
        await record_origin(
            conn, document_name=doc_name, document_id=document_id,
            location=origin_location, location_kind=origin_kind, sha256=checksum,
            size_bytes=size, original_kept=keep_original, recorded_by=ctx.user["id"])

        # WP-C2: the compartment tag rides the SAME transaction as the
        # classification mapping — a compartmented upload is tagged before
        # the pipeline ever sees the file (over-protects on any downstream
        # hiccup, same fail-safe direction as classification above). No
        # compartment selected -> nothing WRITTEN, nothing cleared (D8).
        #
        # WP-C6 (C6-theta): the no-oracle re-check below now runs on EVERY
        # upload, not only when comp_choice is set — hoisted out of that
        # guard. Before this fix, a re-upload with NO compartment selected
        # (the default "No compartment change" path) skipped the check
        # entirely: a same-clearance non-member who guessed a tagged
        # document's exact filename could silently overwrite its content
        # (the tag and its visibility were untouched — confidentiality
        # held — but the content did not, which is the WP-UX1-surfaced
        # integrity gap this WP exists to close). comp_assignable is now
        # the actor's REAL assignable set on every path (the
        # _resolve_upload_compartment fix above), so this guard is no
        # longer vacuous on the no-choice path.
        prev_labels = (
            await conn.execute(
                text(
                    "SELECT c.id, c.key FROM document_labels dl "
                    "JOIN compartments c ON c.id = dl.compartment_id "
                    "WHERE dl.document_name = :n ORDER BY c.key"
                ),
                {"n": doc_name},
            )
        ).all()
        # WP-AC2: a fresh identity has no tag row, so after AC2 this guard
        # can only fire on a REPLACE (whose hidden target already got the
        # uniform 404 from resolve_replace_target). It stays for the
        # dormant/retired-compartment case (assignable by no one).
        # WP-AC4a: over the SET — every existing label must be assignable.
        if any(str(pl[0]) not in comp_assignable for pl in prev_labels):
            # Re-upload into a name whose current tag the uploader cannot
            # see (or — C6-alpha — whose compartment is dormant/retired,
            # hence assignable by NO ONE): no-oracle (D4) — refuse exactly
            # like a nonexistent document, editor semantics. A document in
            # a dormant compartment is therefore un-re-uploadable by
            # anyone, admins included, until it is reactivated (C6-beta) —
            # an ordinary, audited, reversible sequence, not a trapdoor.
            raise HTTPException(status_code=404, detail="document not found")
        prev_label_keys = [pl[1] for pl in prev_labels]
        if label_choice:
            # The chosen labels become the document's set (a replace that
            # chooses labels re-labels it; choosing none keeps them).
            await conn.execute(
                text("DELETE FROM document_labels WHERE document_name = :n"),
                {"n": doc_name},
            )
            for lab in label_choice:
                await conn.execute(
                    text("INSERT INTO document_labels "
                         "(document_name, compartment_id, tagged_by) "
                         "VALUES (:n, :cid, :uid) ON CONFLICT DO NOTHING"),
                    {"n": doc_name, "cid": lab["id"], "uid": str(ctx.user["id"])},
                )

        # WP-AC5a (A-2): "Restrict to…" rides the SAME transaction, so the
        # document is a case document before the pipeline ever sees it. The
        # membership and open state are re-checked in the INSERT itself (a
        # removal between resolve and write refuses, nothing is kept).
        if upload_case is not None:
            wrote = await conn.execute(
                text(
                    "INSERT INTO case_documents (case_id, document_name, mode, "
                    "source_document_name, source_sha256, assigned_by) "
                    "SELECT k.id, :n, :mode, :src, :srcsha, :uid FROM cases k "
                    "JOIN case_members m ON m.case_id = k.id "
                    "WHERE k.id = :cid AND k.restricted AND k.state = 'open' "
                    "AND m.user_id = :uid AND m.removed_at IS NULL"
                ),
                {"n": doc_name, "cid": str(upload_case["id"]),
                 "uid": str(ctx.user["id"]),
                 "mode": "copy" if case_copy_of else "native",
                 "src": case_copy_of[0] if case_copy_of else None,
                 "srcsha": case_copy_of[1] if case_copy_of else None},
            )
            if wrote.rowcount != 1:
                raise HTTPException(status_code=404, detail="case not found")

        # Phase A / WPA-1 — governance capture rides the same transaction.
        # Only PROVIDED fields are written: a re-upload with no governance
        # fields leaves an existing governance row untouched (never cleared,
        # never defaulted). An unresolvable owner is ignored + audited —
        # never guessed, never defaulted to the uploader.
        gov_changes: dict = {}
        if "owner_user_id" in gov_fields:
            resolved = await resolve_owner(conn, gov_fields["owner_user_id"])
            if resolved is None:
                gov_ignored["owner"] = "no such user"
                gov_fields.pop("owner_user_id")
            else:
                gov_fields["owner_user_id"] = resolved
        if gov_fields:
            prev_gov = await governance_row(conn, doc_name)
            gov_changes = governance_changes(prev_gov, gov_fields)
            await governance_upsert(conn, doc_name, gov_fields, ctx.user["id"])

        # WP-V4a — the photo's media row rides the same transaction, so a
        # photo is never in the pipeline without its capture context.
        if media_head is not None:
            media_summary = await media_upsert(
                conn, document_name=doc_name, sha256=checksum,
                data=media_head, fields=media_fields, actor_id=ctx.user["id"])

    # [OAQ-2 resolved, WP1a-5] reclassification leaves readable vectors at
    # the OLD level unless they are removed — do it NOW, before the fresh
    # ingest, using the purge machinery (exact resolved names, every
    # collection except the new target, per-collection counts audited).
    stale_removed: dict[str, int] = {}
    if previous_code:
        stale_names = await resolve_purge_names(doc_name)
        stale_removed = await remove_vectors(
            stale_names, exclude_collection=chosen["collection_name"])
        log.info("reclassify %s (%s -> %s): removed stale vectors %s",
                 doc_name, previous_code, chosen["code"], stale_removed)

    async def audit_upload(status: int | str, ok: bool):
        detail = {"filename": doc_name, "size": size, "sha256": checksum,
                  "status": status, "classification": chosen["code"],
                  "classification_rank": chosen["rank"],
                  "collection": chosen["collection_name"],
                  "document_id": document_id,
                  "display_name": display_name}
        if is_replace:
            detail["replace"] = True
        if previous_code:
            detail["reclassified_from"] = previous_code
            detail["stale_vectors_removed"] = stale_removed
        if label_choice:
            # WP-AC4a: the label write is part of this upload's story.
            detail["labels"] = [lab["key"] for lab in label_choice]
            if prev_label_keys and prev_label_keys != detail["labels"]:
                detail["labels_from"] = prev_label_keys
        if gov_changes:
            detail["governance_changes"] = gov_changes
        if gov_ignored:
            detail["governance_ignored"] = gov_ignored
        if media_summary:
            detail["media"] = media_summary
        if media_ignored:
            detail["media_ignored"] = media_ignored
        # WP-OR1: whether this upload's original stays, and what kind of
        # location came with it (never the location itself: it can name a
        # case or a person, and the audit log has its own readers).
        detail["original_kept"] = keep_original
        detail["location_kind"] = origin_kind
        if location_ignored:
            detail["location_ignored"] = location_ignored
        if upload_case is not None:
            # WP-AC5a: the handle, never the case name (AC0 §3.3).
            detail["case_handle"] = upload_case["handle"]
            if case_copy_of:
                detail["copy_of"] = case_copy_of[0]
        await audit(
            "ingest.upload", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=ok,
            target_type="document", target_id=doc_name, detail=detail,
            scope_case_ids=case_scope,
        )

    # WP-OR1: an earlier upload's preview and stills never stand for this one.
    drop_previews(doc_name)

    # WP-V5: the flow holds a video until its prep sidecar (or a failure
    # marker) appears, so nothing an earlier upload of this name left behind
    # may apply to this one.
    is_video = _VIDEO_INGEST and Path(doc_name).suffix.lower() in VIDEO_EXTENSIONS
    if is_video:
        from ..video_queue import clear_markers
        clear_markers(doc_name)

    try:
        upstream = await get_client().post(
            "/upload",
            # The flow's extract-file node stashes these on the msg; the
            # sidecar meta they end up in routes the embedding to the right
            # collection (scripts/patch-flows-classified-ingest.cjs).
            params={"classification_collection": chosen["collection_name"],
                    "document_id": document_id},
            # WP-AC2: only the identity is ever forwarded (closes O-1).
            files={"file": (doc_name, file.file,
                            file.content_type or "application/octet-stream")},
        )
    except httpx.ConnectError:
        await audit_upload("unreachable", False)
        raise HTTPException(status_code=503, detail="pipeline unavailable")
    except httpx.TimeoutException:
        await audit_upload("timeout", False)
        raise HTTPException(status_code=503, detail="pipeline timeout")

    await audit_upload(upstream.status_code, upstream.status_code < 400)

    # WP-V5: the video worker turns the video into timed text for the flow.
    # The response below is unchanged - the pipeline's own, as for any file.
    if is_video and upstream.status_code < 400:
        from ..video_queue import enqueue as enqueue_video
        enqueue_video(doc_name=doc_name, source_sha256=checksum, classification=chosen,
                      # WP-AC4a (decision 4): video faces carry no label;
                      # the live hidden-set re-check decides.
                      compartment_id=None,
                      document_id=document_id, actor_user_id=str(ctx.user["id"]),
                      ip=ctx.ip, user_agent=ctx.user_agent)

    # An image uploaded as a document is searched for faces too, under the
    # same per-agency switch as video faces. These are UNKNOWN faces, kept
    # apart from official mugshots (faces.py). They follow the document (no copied
    # label: the live hidden-set re-check decides, as for a video), a
    # re-upload replaces them, and an image with no face is simply done.
    if upstream.status_code < 400:
        await _queue_document_image_faces(file, doc_name=doc_name, classification=chosen,
                                          ctx=ctx, keep_original=keep_original)
        # WP-OR1: the photo's preview, the picture results show. Made whether
        # or not the original is kept; never fails the upload.
        await _write_photo_preview(file, doc_name)

    # WP-C5.1 (C5.1-α): post-upload cue — echo-only, self-scoped. Decorates
    # ONLY a successful compartmented upload; the uncompartmented path below
    # stays the raw pipeline passthrough, byte-identical to pre-compartments
    # (D8). comp_choice came from assignable_compartments, so the cue can
    # only ever name a compartment this actor was entitled to assign (the
    # §6.4 no-oracle holds by construction). `member` drives the UI's
    # "won't appear in your own register" sentence for a compartments.manage
    # assigner who is not a covering member — computed from the SAME C1
    # resolver retrieval uses, never a bespoke check.
    if label_choice and upstream.status_code < 400:
        try:
            body = json.loads(upstream.content)
        except ValueError:
            body = None
        if isinstance(body, dict):
            # WP-AC4a: the cue names the LIST; `member` = the uploader holds
            # every label, i.e. will see the document in their register.
            held = await user_compartment_set(ctx.user["id"])
            body["compartment_cue"] = {
                "labels": [{"key": lab["key"], "label": lab["label"]} for lab in label_choice],
                "member": all(lab["id"] in held for lab in label_choice)}
            return JSONResponse(body, status_code=upstream.status_code)

    # WP-UX1 (UX1-γ): the cue fires on the RESULTING tag, not just an
    # assigned one. An uncompartmented upload landing on a name that already
    # carries a tag keeps that tag (D8's absent-field idiom), which C5.1's
    # cue never surfaced — the doc could stay invisible to its own uploader
    # with no signal.
    #
    # WP-C6 (C6-theta) simplification: an earlier draft re-checked
    # entitlement here a SECOND time (a fresh assignable_compartments call)
    # because a non-entitled actor could otherwise reach this code at all —
    # that was the overwrite gap. Now that the hoisted no-oracle guard above
    # already 404s a non-entitled re-upload before the pipeline is ever
    # called, an actor can only ever reach this line with `inherited` set
    # to a compartment ALREADY confirmed to be in comp_assignable (the same
    # set that guard used, computed once). Re-querying it here would be
    # dead code checking a condition that can no longer be false — removed.
    # A fresh untagged name has no tag row -> no decoration -> the raw
    # passthrough below, byte-identical (the pinned c5_1 §3 contract).
    # Display only: nothing is written here, no enforcement is touched.
    if not label_choice and upstream.status_code < 400:
        async with get_engine().connect() as conn:
            inherited = (
                await conn.execute(
                    text(
                        "SELECT c.id, c.key, c.label FROM document_labels dl "
                        "JOIN compartments c ON c.id = dl.compartment_id "
                        "WHERE dl.document_name = :n ORDER BY lower(c.label), c.key"
                    ),
                    {"n": doc_name},
                )
            ).all()
        if inherited:
            try:
                body = json.loads(upstream.content)
            except ValueError:
                body = None
            if isinstance(body, dict):
                held = await user_compartment_set(ctx.user["id"])
                body["compartment_cue"] = {
                    "labels": [{"key": r[1], "label": r[2]} for r in inherited],
                    "member": all(str(r[0]) in held for r in inherited),
                    "inherited": True}
                return JSONResponse(body, status_code=upstream.status_code)

    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type", "application/json"),
    )

"""WP-P1 — Kuloko Prep: verify-then-bypass ingestion
(docs/WP-P1_PrepBypass_Kickoff.md, docs/WP-P1_Assumptions_Confirmed.md).

The Windows client runs the Docling parse on the user's workstation and hands
the result here. THE APPLIANCE REMAINS THE ONLY PLACE ANY SECURITY DECISION IS
MADE: this router verifies what arrives and either lets the flow skip its own
Docling call (accepted-bypass) or lets it parse the original exactly as today
(accepted-fallback). A client-side problem is never a rejection (P1-δ).

What this router deliberately does NOT do:
  * decide a classification or compartment. Every choice goes through the
    SAME resolvers as POST /api/ingest/upload — submit calls that handler
    (P1-β, A1). There is one enforcement path, not two.
  * change the pinned /api/ingest/upload response (C5.1 §3).
  * hold document content anywhere but the one-shot sidecar the flow
    consumes. No content in audit rows, Redis, or logs.

Hand-off (P1-γ): a verified extraction is written to
    /mnt/data/shared/rag-files/meta/<name>.prep.json
BEFORE the source is forwarded, carrying the source's SHA-256. The patched
flow (scripts/patch-flows-prep-bypass.cjs) uses it only when the hash of the
file it actually picked up matches, then deletes it — so a stale sidecar can
never be applied to a later upload of the same name, by any path.
"""

import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import text

from .. import __version__
from ..audit import audit
from ..build_info import API_LEVEL
from ..compartments import assignable_compartments
from ..config import get_settings
from ..db import get_engine
from ..deps import AuthContext
from ..governance import parent_of
from ..rbac import effective_levels, require
from ..redis_client import get_redis
from ..document_identity import (mint_unused, resolve_replace_target,
                                 visible_matches)
from .finalize import _STALL_MAX_ATTEMPTS, _STALL_MINUTES
from ..access import creatable_case_types, member_open_cases
from ..profile import cases_enabled
from .gateway import (_VIDEO_INGEST, SUPPORTED_UPLOAD_EXTENSIONS,
                      _resolve_upload_case, _resolve_upload_classification,
                      _resolve_upload_labels, ingest_document)
from ..video_profile import VIDEO_PROFILE, VideoDocumentError, parse_video_document
from ..video_types import VIDEO_EXTENSIONS

log = logging.getLogger("kuloko.prep")
router = APIRouter(prefix="/api/prep", tags=["prep"])

# ── P1-ε: the extraction profile — what the appliance ACTUALLY runs ────────
#
# NOT the options the flow appears to send. `build Docling multipart` posts
# its settings as ONE multipart field named `options`, but docling-serve's
# /v1/convert/file[/async] reads each option as its OWN form field
# (FormDepends(ConvertDocumentsRequestOptions)), so that blob is ignored and
# every document is converted with the service's DEFAULTS. Measured
# 2026-10-02 against the running image: do_ocr=false in the blob still OCRs;
# the same flag as a field is honoured (WP-P1_Assumptions_Confirmed.md A13).
#
# So the profile is the resolved default request of docling-serve — v1.33.0
# (Docling 2.127.0) since WP-D127 / WP-V5. Regenerate with, inside the image:
#   from docling.datamodel.service.options import ConvertDocumentsOptions
#   ConvertDocumentsOptions().model_dump(mode="json")
# (dumped from ghcr.io/docling-project/docling-serve:v1.33.0, 2026-10-29;
# docs/WP-D127_Docling2127_Assumptions_Confirmed.md). Note image_export_mode
# is "placeholder" from v1.33.0 on, where v1.22.0 had "embedded".
# The client passes `request` verbatim to the same docling-jobkit, so parity
# comes from shared code, not imitation. Bump with the image tag; the hash
# then changes and older clients fall back instead of silently diverging.
_SERVE_DEFAULT_REQUEST: dict = {
    "abort_on_error": False,
    "chunking_options": None,
    "chunking_preset": None,
    "code_formula_custom_config": None,
    "code_formula_preset": None,
    "do_chart_extraction": False,
    "do_code_enrichment": False,
    "do_formula_enrichment": False,
    "do_ocr": True,
    "do_pdf_heading_hierarchy": False,
    "do_picture_classification": False,
    "do_picture_description": False,
    "do_table_structure": True,
    "document_timeout": None,
    "force_ocr": False,
    "from_formats": ["docx", "doc", "rtf", "pptx", "ppt", "html", "mhtml", "image", "pdf", "asciidoc", "md", "csv", "xlsx", "xls", "odt", "ods", "odp", "xml_uspto", "xml_jats", "xml_xbrl", "xml_doclang", "dclx", "mets_gbs", "json_docling", "audio", "video", "vtt", "latex", "email", "epub", "boxnote", "iwork_pages", "ebcdic"],
    "image_export_mode": "placeholder",
    "images_scale": 2.0,
    "include_images": True,
    "include_page_images": False,
    "layout_custom_config": None,
    "layout_preset": None,
    "md_compact_tables": False,
    "md_page_break_placeholder": "",
    "ocr_custom_config": None,
    "ocr_engine": "auto",
    "ocr_lang": None,
    "ocr_preset": "auto",
    "page_range": [1, 9223372036854775807],
    "pdf_backend": "threaded_docling_parse",
    "pdf_heading_hierarchy_options": {"bookmark_match_threshold": 0.8, "enabled": False, "max_level": 6, "numbering_schemes": None, "style_size_tolerance": 0.05, "use_bookmarks": True, "use_font_style": True, "use_numbering": True, "use_style": True},
    "picture_classification_custom_config": None,
    "picture_classification_preset": None,
    "picture_description_api": None,
    "picture_description_area_threshold": 0.05,
    "picture_description_custom_config": None,
    "picture_description_local": None,
    "picture_description_preset": None,
    "pipeline": "standard",
    "table_cell_matching": True,
    "table_mode": "accurate",
    "table_structure_custom_config": None,
    "table_structure_preset": None,
    "to_formats": ["md"],
    "vlm_pipeline_custom_config": None,
    "vlm_pipeline_model": None,
    "vlm_pipeline_model_api": None,
    "vlm_pipeline_model_local": None,
    "vlm_pipeline_preset": None,
}
PROFILE_OPTIONS: dict = {
    "engine": "docling-serve",
    "engine_version": "1.33.0",
    "request": _SERVE_DEFAULT_REQUEST,
    # Markdown exactly as docling-jobkit's _export_document_as_content builds
    # md_content: _make_copy_with_refmode(Path(), image_export_mode) then
    # export_to_markdown(image_mode=..., page_break_placeholder=... or None).
    "export": "jobkit-md",
    # The chunker's thin-text rule (`extract + chunk`, DOCLING_OCR_RETRY_MIN_CHARS,
    # compose default 80). Because the default request already OCRs, every
    # client result is an OCR-enabled pass (manifest `ocr_pass: true`), which
    # the chunker treats as final — the same end state its own retry reaches.
    "ocr_retry_min_chars": 80,
}
# WP-V5: with video ingest on, Kuloko's video profile rides the same profile
# (and so the same hash): the desktop prepares a video with exactly these
# settings, the kuloko-video container with the same code. Off, there is no
# `video` key and the desktop does not decode video at all.
# The upload gate's own reading of the switch (fails closed, like the gate).
_VIDEO_ON = _VIDEO_INGEST
if _VIDEO_ON:
    PROFILE_OPTIONS["video"] = VIDEO_PROFILE

# The docling engine inside ghcr.io/docling-project/docling-serve:v1.33.0
# (compose/docker-compose.yml), read from the image (WP-D127 §1): docling-slim
# 2.127.0, docling-core 2.96.1, docling-parse 7.19.1, docling-ibm-models
# 4.0.2, docling-jobkit 3.6.0. (v1.22.0 was docling-slim 2.99.0.) The version
# reported is docling-slim's — the one distribution present in both the
# server image and a client install. Bump with the image tag.
DOCLING_VERSION = os.environ.get("PREP_DOCLING_VERSION", "2.127.0")

CLIENT_POLICY = {
    "min_build": "0.1.0",
    "accepted_docling_versions": [DOCLING_VERSION],
}

# Default only; live value is get_settings().prep_token_ttl_seconds
# (KULOKO_PREP_TOKEN_TTL_SECONDS / auto/custom.conf).
TOKEN_TTL_SECONDS = 15 * 60
SUBMISSION_TTL_SECONDS = 7 * 24 * 3600
MAX_EXTRACTION_BYTES = 64 * 1024 * 1024


def _token_ttl_seconds() -> int:
    ttl = int(get_settings().prep_token_ttl_seconds)
    return ttl if ttl > 0 else TOKEN_TTL_SECONDS

_META = Path("/mnt/data/shared/rag-files/meta")
_TOKEN_KEY = "kuloko:prep:token:"
_SUB_KEY = "kuloko:prep:sub:"
_SHA_RE = re.compile(r"^[0-9a-f]{64}$")


def profile_hash() -> str:
    """Canonical hash of PROFILE_OPTIONS — the serialisation the client's
    sidecar reproduces byte for byte: JSON, sorted keys, no whitespace,
    UTF-8, SHA-256, lowercase hex."""
    canonical = json.dumps(PROFILE_OPTIONS, sort_keys=True,
                           separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# ── The UX3 hollow rule, ported verbatim from the flow's ux3IsPlaceholderOnly
# A hollow extraction must re-parse, never be trusted (P1-δ). The checkpoint
# pins this port to the flow's verdicts.
_PLACEHOLDER_LINE = (
    re.compile(r"^!\[[^\]]*\]\(\[image omitted\]\)$"),
    re.compile(r"^<!--\s*image\s*-->$"),
    re.compile(r"^<!--\s*formula-not-decoded\s*-->$"),
)
_DATA_URI = re.compile(r"data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+")


def is_placeholder_only(md: str) -> bool:
    text_ = _DATA_URI.sub("[image omitted]", md)
    lines = [l.strip() for l in text_.split("\n") if l.strip()]
    if not lines:
        return False
    return all(any(p.match(l) for p in _PLACEHOLDER_LINE) for l in lines)


def _doc_name(filename: str) -> str:
    name = Path(filename or "").name
    if not name or name != filename or name.startswith("."):
        raise HTTPException(status_code=400, detail="invalid filename")
    return name


async def _ladder() -> list[dict]:
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT id, code, rank, display_label FROM classifications "
                     "ORDER BY rank")
            )
        ).mappings().all()
    return [dict(r) for r in rows]


# ═══════════════════════════════════════════════════════════════════════════
# GET /api/prep/bootstrap
# ═══════════════════════════════════════════════════════════════════════════

@router.get("/bootstrap")
async def bootstrap(ctx: AuthContext = Depends(require("source.upload"))):
    """The session-scoped picture the client renders. A display artefact,
    never a permission: every choice is re-validated at token and submit."""
    perms = ctx.permissions or set()
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    ladder = await _ladder()
    labels = [{"rank": r["rank"], "label": r["display_label"]} for r in ladder]

    # Mirrors _resolve_upload_classification: the ceiling always; lower ranks
    # only with classification.downgrade. Display only — token/submit call
    # the real resolver.
    # WP-AC3a (Q-25): the held levels; a held level that is not the most
    # sensitive one only with classification.downgrade.
    downgrade = "classification.downgrade" in perms
    assignable = [l for l in labels
                  if levels.holds_rank(l["rank"])
                  and (l["rank"] == clearance["rank"] or downgrade)]

    compartments: list[dict] = []
    if "documents.compartment" in perms:
        async with get_engine().connect() as conn:
            rows = await assignable_compartments(
                conn, ctx.user["id"], "compartments.manage" in perms)
        compartments = [{"key": r["key"], "label": r["label"],
                         "visibility": r["visibility"]} for r in rows]

    # WP-AC5a (contract v4, AC0 §4 rows 31-32): the "Restrict to…" picker —
    # open restricted cases the operator is an active member of — and
    # whether "New restricted case…" is offered. Display only: token and
    # submit re-validate the case.
    async with get_engine().connect() as conn:
        # WP-AC5F-1: with restricted cases switched off the desktop offers
        # no "Restrict to…" at all (display only; token/submit re-check).
        on = await cases_enabled(conn)
        member_cases = ([{"handle": c["handle"], "name": c["name"]}
                         for c in await member_open_cases(conn, ctx.user["id"])] if on else [])
        may_create_case = (on and "cases.create" in perms
                           and bool(await creatable_case_types(conn, ctx.user["id"])))

    settings = get_settings()
    return {
        # display_name is nullable in `users`; the contract wants a string.
        "user": {"id": str(ctx.user["id"]), "username": ctx.user["username"],
                 "display_name": ctx.user.get("display_name") or ctx.user["username"]},
        "clearance": {"rank": clearance["rank"],
                      "label": clearance.get("display_label") or clearance["code"]},
        "labels": labels,
        "assignable_classifications": assignable,
        # WP-AC4a (Prep contract v3): labels, many per document.
        "assignable_labels": compartments,
        "defaults": {"classification_rank": clearance["rank"],
                     "label_keys": []},
        "member_cases": member_cases,
        "may_create_case": may_create_case,
        "capabilities": sorted(perms),
        "policy": {
            "allow_network_staging": False,
            "idle_timeout_minutes": max(1, settings.session_idle_seconds // 60),
            "max_file_bytes": None,
            "accepted_types": sorted(e.lstrip(".") for e in SUPPORTED_UPLOAD_EXTENSIONS),
            "container_types": [],
        },
        "extraction_profile": {"docling_version": DOCLING_VERSION,
                               "options": PROFILE_OPTIONS,
                               "profile_hash": profile_hash()},
        "client_policy": CLIENT_POLICY,
    }


# ═══════════════════════════════════════════════════════════════════════════
# POST /api/prep/handshake
# ═══════════════════════════════════════════════════════════════════════════

class HandshakeBody(BaseModel):
    build_id: str = Field(max_length=64)
    docling_version: str = Field(max_length=64)
    profile_hash: str = Field(max_length=64)


def _build_tuple(v: str) -> tuple:
    return tuple(int(p) if p.isdigit() else 0 for p in v.split("."))


@router.post("/handshake")
async def handshake(body: HandshakeBody,
                    ctx: AuthContext = Depends(require("source.upload"))):
    # RELEASING.md §11 step 4: every answer also names the appliance's
    # release and contract level, so the client can log the exact pairing.
    return {**_handshake_verdict(body),
            "appliance_version": __version__, "api_level": API_LEVEL}


def _handshake_verdict(body: HandshakeBody) -> dict:
    if body.docling_version not in CLIENT_POLICY["accepted_docling_versions"]:
        return {"status": "unsupported",
                "message": (f"This appliance accepts Docling "
                            f"{', '.join(CLIENT_POLICY['accepted_docling_versions'])}. "
                            f"This client has {body.docling_version}. "
                            "Update from the appliance.")}
    if body.profile_hash != profile_hash():
        return {"status": "unsupported",
                "message": ("This client's extraction profile does not match the "
                            "appliance's. Update from the appliance.")}
    if _build_tuple(body.build_id) < _build_tuple(CLIENT_POLICY["min_build"]):
        return {"status": "update-available",
                "message": "A newer version of Kuloko Prep is available from the appliance."}
    return {"status": "ok", "message": "Client accepted."}


# ═══════════════════════════════════════════════════════════════════════════
# POST /api/prep/token
# ═══════════════════════════════════════════════════════════════════════════

class TokenBody(BaseModel):
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    filename: str = Field(min_length=1, max_length=255)
    classification_rank: int
    # WP-AC4a (contract v3): the label keys chosen (none = "No compartment
    # change": a new document gets no label, a replace keeps its labels).
    label_keys: list[str] = Field(default_factory=list, max_length=64)
    # WP-AC2 (contract v2, identity half): the identity of a document the
    # operator chose to REPLACE. Absent = a new document.
    replace: str | None = Field(default=None, max_length=255)
    # WP-AC5a (contract v4): "Restrict to…" — the handle of an OPEN restricted
    # case the operator is a member of. Absent = "Not restricted".
    case_handle: str | None = Field(default=None, max_length=16)


async def _resolve_choice(ctx: AuthContext, rank: int, keys: list[str],
                          doc_name: str) -> tuple[dict, list[dict]]:
    """Map the client's (rank, key) onto the web path's (code, id) and run
    the web path's OWN resolvers — same ceiling, same downgrade rule, same
    audited refusals, same no-oracle 404 for a compartment the actor cannot
    assign. An unknown rank maps to a code that cannot exist, so the resolver
    refuses it exactly as it refuses an unknown code."""
    by_rank = {r["rank"]: r for r in await _ladder()}
    code = by_rank[rank]["code"] if rank in by_rank else "__no_such_rank__"
    chosen = await _resolve_upload_classification(ctx, code, doc_name)

    if not keys:
        return chosen, []
    perms = ctx.permissions or set()
    by_key: dict[str, str] = {}
    if "documents.compartment" in perms:
        async with get_engine().connect() as conn:
            rows = await assignable_compartments(
                conn, ctx.user["id"], "compartments.manage" in perms)
        by_key = {r["key"]: r["id"] for r in rows}
    # An unassignable key resolves to an id that cannot exist: the resolver
    # then refuses it with the SAME 404 as a nonexistent one.
    ids = [by_key.get(k, "00000000-0000-0000-0000-000000000000") for k in keys]
    labels, _ = await _resolve_upload_labels(ctx, ids, doc_name)
    return chosen, labels


@router.post("/token")
async def issue_token(body: TokenBody,
                      ctx: AuthContext = Depends(require("source.upload"))):
    # WP-AC2: the token carries the DISPLAY name; the identity is minted (or
    # the replace target resolved again) at submit, before any sidecar.
    doc_name = _doc_name(body.filename)
    replace: str | None = None
    if body.replace:
        # Visible, then not held — the uniform 404 for hidden/missing.
        replace = await resolve_replace_target(ctx, body.replace)
        if Path(doc_name).suffix.lower() != Path(replace).suffix.lower():
            raise HTTPException(
                status_code=422,
                detail="A replacement must be the same file type as the document it replaces.")
    chosen, label_choice = await _resolve_choice(
        ctx, body.classification_rank, body.label_keys, replace or doc_name)
    # WP-AC5a: the case is validated here AND again at submit (by the upload
    # handler, inside the upload transaction) — membership can change in the
    # token's lifetime. Same uniform 404 as the web upload.
    case = await _resolve_upload_case(ctx, body.case_handle, replace or doc_name,
                                      bool(replace))

    token = secrets.token_urlsafe(32)
    ttl = _token_ttl_seconds()
    expires_at = int(time.time()) + ttl
    claims = {"sub": str(ctx.user["id"]), "source_sha256": body.source_sha256,
              "filename": doc_name, "classification_code": chosen["code"],
              "label_ids": [lab["id"] for lab in label_choice],
              "replace": replace,
              "case_id": str(case["id"]) if case else None,
              "case_handle": case["handle"] if case else None,
              "exp": expires_at}
    await get_redis().set(_TOKEN_KEY + token, json.dumps(claims),
                          ex=ttl)
    await audit("prep.token", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=True,
                target_type="document", target_id=doc_name,
                detail={"filename": doc_name, "source_sha256": body.source_sha256,
                        "replace": replace,
                        "classification": chosen["code"],
                        "labels": [lab["key"] for lab in label_choice],
                        **({"case_handle": case["handle"]} if case else {})},
                scope_case_ids=[str(case["id"])] if case else None)
    return {"token": token, "expires_at": expires_at}


# ═══════════════════════════════════════════════════════════════════════════
# POST /api/prep/submit
# ═══════════════════════════════════════════════════════════════════════════

def _write_sidecar(doc_name: str, record: dict) -> Path:
    _META.mkdir(parents=True, exist_ok=True)
    final = _META / f"{doc_name}.prep.json"
    tmp = _META / f".{doc_name}.prep.{uuid.uuid4().hex}.tmp"
    tmp.write_text(json.dumps(record), encoding="utf-8")
    os.replace(tmp, final)  # atomic: the poller never sees a half-written file
    return final


def _remove_sidecar(doc_name: str) -> None:
    try:
        (_META / f"{doc_name}.prep.json").unlink()
    except FileNotFoundError:
        pass


def _bypass_verdict(man: dict, claims: dict, source_sha: str,
                    extraction: bytes | None) -> tuple[str | None, str | None]:
    """(markdown, None) when every check passes, else (None, reason).
    Order is contractual and has no side effects."""
    if extraction is None:
        return None, "No pre-extraction was supplied."
    if man.get("docling_version") not in CLIENT_POLICY["accepted_docling_versions"]:
        return None, f"Client Docling version {man.get('docling_version')} is outside policy."
    if man.get("profile_hash") != profile_hash():
        return None, "Client extraction profile does not match the appliance's."
    if source_sha != claims["source_sha256"]:
        return None, "The source document changed after it was prepared."
    if hashlib.sha256(extraction).hexdigest() != man.get("extraction_sha256"):
        return None, "The extraction output did not match its manifest hash."
    try:
        md = extraction.decode("utf-8")
    except UnicodeDecodeError:
        return None, "Structural check failed: extraction is not UTF-8 text."
    # The chunker's own two-pass rules, applied BEFORE trusting the text, so
    # an outcome of accepted-bypass is always a bypass that actually happens:
    # measured after the same data-URI substitution the chunker performs.
    measured = _DATA_URI.sub("[image omitted]", md).strip()
    if not measured:
        return None, "The extraction was empty; the appliance parsed the original."
    if is_placeholder_only(md):
        return None, "The extraction held only image placeholders; the appliance parsed the original."
    if man.get("ocr_pass") is not True and len(measured) < PROFILE_OPTIONS["ocr_retry_min_chars"]:
        return None, ("The first-pass extraction was too short to be final without OCR; "
                      "the appliance parsed the original.")
    return md, None


class _TooLarge(Exception):
    pass


async def _receive_video_extraction(
        extraction: UploadFile | None) -> tuple[Path | None, str | None, str | None]:
    """WP-V5: stream the desktop's video document to a private file in the
    video queue, hashing as it goes - never all of it in this process's
    memory. (path, sha256, None), or (None, None, reason)."""
    if extraction is None:
        return None, None, "No pre-extraction was supplied."
    from ..video_queue import documents_dir

    limit = get_settings().video_max_extraction_bytes
    tmp = documents_dir() / f".incoming-{uuid.uuid4().hex}.tmp"
    hasher = hashlib.sha256()
    size = 0
    try:
        with tmp.open("wb") as out:
            while chunk := await extraction.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise _TooLarge
                hasher.update(chunk)
                out.write(chunk)
    except _TooLarge:
        tmp.unlink(missing_ok=True)
        return None, None, (f"The video's prepared document was larger than the "
                            f"{limit // (1024 * 1024)} MB this appliance accepts; the "
                            f"appliance prepares the video itself.")
    return tmp, hasher.hexdigest(), None


def _video_verdict(man: dict, claims: dict, source_sha: str, document: Path,
                   document_sha: str) -> str | None:
    """P1-δ for a video: None when every check passes, else the reason. The
    same order as _bypass_verdict, then the video document's structure."""
    if man.get("docling_version") not in CLIENT_POLICY["accepted_docling_versions"]:
        return f"Client Docling version {man.get('docling_version')} is outside policy."
    if man.get("profile_hash") != profile_hash():
        return "Client extraction profile does not match the appliance's."
    if source_sha != claims["source_sha256"]:
        return "The source document changed after it was prepared."
    if document_sha != man.get("extraction_sha256"):
        return "The extraction output did not match its manifest hash."
    try:
        parse_video_document(document.read_bytes())
    except VideoDocumentError as e:
        return f"Structural check failed: {e}; the appliance prepares the video itself."
    return None


@router.post("/submit")
async def submit(manifest: str = Form(...),
                 source: UploadFile = File(...),
                 extraction: UploadFile | None = File(default=None),
                 ctx: AuthContext = Depends(require("source.upload"))):
    submission_id = uuid.uuid4().hex
    try:
        man = json.loads(manifest)
        if not isinstance(man, dict):
            raise ValueError
    except ValueError:
        raise HTTPException(status_code=400, detail="manifest is not valid JSON")

    async def finish(outcome: str, reason: str | None, doc_name: str | None,
                     source_sha: str | None) -> dict:
        record = {"user_id": str(ctx.user["id"]), "filename": doc_name,
                  "outcome": outcome, "reason": reason,
                  "submitted_at": datetime.now(timezone.utc).isoformat()}
        await get_redis().set(_SUB_KEY + submission_id, json.dumps(record),
                              ex=SUBMISSION_TTL_SECONDS)
        await audit("prep.submit", actor_user_id=ctx.user["id"], ip=ctx.ip,
                    user_agent=ctx.user_agent,
                    success=outcome != "rejected",
                    target_type="document", target_id=doc_name,
                    detail={"submission_id": submission_id, "outcome": outcome,
                            "reason": reason, "source_sha256": source_sha,
                            "extraction_sha256": man.get("extraction_sha256"),
                            "docling_version": man.get("docling_version"),
                            "profile_hash": man.get("profile_hash"),
                            "build_id": man.get("build_id")})
        return {"document_id": submission_id, "outcome": outcome, "reason": reason}

    # Token: single use (GETDEL), bound to this user.
    token = man.get("token")
    raw = await get_redis().getdel(_TOKEN_KEY + token) if isinstance(token, str) else None
    if raw is None:
        return await finish("rejected",
                            "The classification token is missing, expired, or already used.",
                            None, None)
    claims = json.loads(raw)
    if claims["sub"] != str(ctx.user["id"]):
        return await finish("rejected",
                            "The classification token was issued to another user.",
                            claims["filename"], None)
    display_name = claims["filename"]
    # WP-AC2 (G-8): the identity is settled BEFORE any sidecar is removed or
    # written. A new document gets a freshly minted identity nobody else
    # has; a replace re-runs the visibility and hold checks (the token's
    # check may be up to TOKEN_TTL old) and refuses with nothing touched.
    replace = claims.get("replace")
    if replace:
        try:
            doc_name = await resolve_replace_target(ctx, replace)
        except HTTPException as e:
            return await finish("rejected", str(e.detail), display_name, None)
    else:
        async with get_engine().connect() as conn:
            doc_name = await mint_unused(conn, display_name)

    # Hash the source while it sits in the spool, then rewind for the handler.
    hasher = hashlib.sha256()
    while chunk := await source.read(1024 * 1024):
        hasher.update(chunk)
    await source.seek(0)
    source_sha = hasher.hexdigest()

    # WP-V5: a video's extraction is its Docling JSON, verified here and kept
    # for the video worker (video_queue), which turns it into the flow's
    # sidecar. Unverified, the worker has the kuloko-video container prepare
    # the video instead: fallback, never rejection.
    is_video = _VIDEO_ON and Path(doc_name).suffix.lower() in VIDEO_EXTENSIONS
    video_verified = False
    if is_video:
        md = None
        document, document_sha, reason = await _receive_video_extraction(extraction)
        if document is not None:
            reason = await asyncio.to_thread(
                _video_verdict, man, claims, source_sha, document, document_sha)
            if reason is None:
                from ..video_queue import commit_desktop_document

                commit_desktop_document(document, source_sha256=source_sha, record={
                    "profile_hash": man.get("profile_hash"),
                    "docling_version": man.get("docling_version"),
                    "extraction_sha256": document_sha,
                    "submission_id": submission_id,
                    "received_at": datetime.now(timezone.utc).isoformat(),
                })
                video_verified = True
            else:
                document.unlink(missing_ok=True)
    else:
        extraction_bytes: bytes | None = None
        if extraction is not None:
            extraction_bytes = await extraction.read(MAX_EXTRACTION_BYTES + 1)
            if len(extraction_bytes) > MAX_EXTRACTION_BYTES:
                extraction_bytes = None  # too large to trust; parse the original

        md, reason = _bypass_verdict(man, claims, source_sha, extraction_bytes)

    # Never leave an older sidecar for this name lying around: whichever way
    # this goes, only THIS submission's verdict may apply.
    _remove_sidecar(doc_name)
    if md is not None:
        _write_sidecar(doc_name, {
            "md_content": md,
            "source_sha256": source_sha,
            "extraction_sha256": man.get("extraction_sha256"),
            "docling_version": man.get("docling_version"),
            "profile_hash": man.get("profile_hash"),
            # Which pass produced the text — the flow tells the chunker, so
            # an OCR-pass result is treated as final exactly as its own is.
            "ocr_pass": man.get("ocr_pass") is True,
            "submission_id": submission_id,
            "received_at": datetime.now(timezone.utc).isoformat(),
        })

    # P1-β: the web upload handler. WP-AC2: the source travels under its
    # display name; the identity settled above is passed in-process.
    source.filename = display_name
    # WP-V4a: the operator's photo context rides the manifest. Descriptive
    # only (never a security claim — those come from the token), and parsed
    # fail-open by the handler; anything but a string is dropped here.
    media = man.get("media") if isinstance(man.get("media"), dict) else {}

    def media_str(key: str) -> str | None:
        val = media.get(key)
        if isinstance(val, bool):
            return None
        return str(val) if isinstance(val, (str, int)) else None

    try:
        upstream = await ingest_document(
            source, classification=claims["classification_code"],
            labels=claims.get("label_ids") or [],
            replace=doc_name if replace else None,
            identity=None if replace else doc_name,
            media_case_number=media_str("case_number"),
            media_camera_label=media_str("camera_label"),
            media_timezone=media_str("timezone"),
            media_clock_offset_s=media_str("clock_offset_s"),
            media_captured_at=media_str("captured_at"),
            # WP-AC5a: re-validated by the handler (member, open) in the
            # upload transaction; the token's case is the only source.
            case_handle=claims.get("case_handle"),
            # WP-OR1: where the workstation read the file from. Descriptive,
            # like media; checked and recorded fail-open by the handler.
            location=man.get("location") if isinstance(man.get("location"), str) else None,
            location_kind=(man.get("location_kind")
                           if isinstance(man.get("location_kind"), str) else None),
            ctx=ctx)
    except HTTPException as e:
        _remove_sidecar(doc_name)
        if video_verified:
            from ..video_queue import drop_desktop_document
            drop_desktop_document(source_sha)
        return await finish("rejected", str(e.detail), doc_name, source_sha)
    if upstream.status_code >= 400:
        _remove_sidecar(doc_name)
        if video_verified:
            from ..video_queue import drop_desktop_document
            drop_desktop_document(source_sha)
        return await finish("rejected",
                            f"The pipeline refused the document ({upstream.status_code}).",
                            doc_name, source_sha)

    if md is not None or video_verified:
        return await finish("accepted-bypass", None, doc_name, source_sha)
    return await finish("accepted-fallback", reason, doc_name, source_sha)


# ═══════════════════════════════════════════════════════════════════════════
# GET /api/prep/status/{submission_id}
# ═══════════════════════════════════════════════════════════════════════════

_NOT_FOUND = HTTPException(status_code=404, detail="Not found.")


def _status_body(sub: dict, state: str, updated_at: str, video: str | None = None) -> dict:
    out = {"status": state, "outcome": sub["outcome"],
           "fallback_reason": (sub["reason"]
                               if sub["outcome"] == "accepted-fallback" else None),
           "updated_at": updated_at}
    if video is not None:
        out["video"] = video  # "queued" | "preparing"; absent otherwise
    return out


@router.get("/status/{submission_id}")
async def status(submission_id: str,
                 ctx: AuthContext = Depends(require("source.upload"))):
    """Sent is not Ingested. Reads the durable ingest_files accounting.
    P1-θ: another user's submission is indistinguishable from none."""
    if not re.fullmatch(r"[0-9a-f]{32}", submission_id):
        raise _NOT_FOUND
    raw = await get_redis().get(_SUB_KEY + submission_id)
    if raw is None:
        raise _NOT_FOUND
    sub = json.loads(raw)
    if sub["user_id"] != str(ctx.user["id"]):
        raise _NOT_FOUND

    if sub["outcome"] == "rejected" or not sub["filename"]:
        return _status_body(sub, "failed", sub["submitted_at"])

    name = sub["filename"]
    # A video with the video worker (queued: one at a time; or preparing).
    # Only this user's own submission reaches here (P1-θ above), and it is a
    # state, never a count of anyone else's videos (video_queue.job_state).
    video = None
    if _VIDEO_ON and Path(name).suffix.lower() in VIDEO_EXTENSIONS:
        from ..video_queue import job_state

        try:
            video = job_state(name)
        except OSError:
            video = None

    def body(state: str, updated_at: str) -> dict:
        return _status_body(sub, state, updated_at,
                            video if state == "accumulating" else None)

    stem = Path(name).stem
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT source_file, filepath, status, updated_at "
                     "FROM ingest_files "
                     "WHERE first_seen_at >= (CAST(:t AS timestamptz) - interval '5 seconds') "
                     "AND (source_file = :n OR filepath LIKE '%/' || :n "
                     "     OR source_file LIKE :stem || '%')"),
                {"t": sub["submitted_at"], "n": name, "stem": stem},
            )
        ).mappings().all()
    # Own row, or split-PDF pages whose parent is this document.
    mine = [r for r in rows
            if Path(r["filepath"] or "").name == name
            or r["source_file"] == name
            or parent_of(r["source_file"] or "") == name]
    if not mine:
        # The appliance has no record of this submission's generation. Early
        # on that is normal (the pipeline has not reported yet). Past the
        # appliance's OWN stall horizon it never will — the pipeline dropped
        # it (a corrupt PDF whose page split failed, an embed batch that
        # failed) — and "accumulating" for the 7-day life of the submission
        # key was "Sent — waiting" for ever. Say "stalled", exactly when the
        # reconciler would have said it about a row it could see.
        #
        # Not while the video worker still has it: a video waits its turn
        # (one at a time - a feature film held the queue for 94 minutes) and
        # reaches the pipeline only after that, so its wait is not a stall.
        horizon_s = _STALL_MINUTES * _STALL_MAX_ATTEMPTS * 60
        submitted = datetime.fromisoformat(sub["submitted_at"])
        if video is None and (datetime.now(timezone.utc) - submitted).total_seconds() > horizon_s:
            return body("stalled", sub["submitted_at"])
        return body("accumulating", sub["submitted_at"])
    states = {r["status"] for r in mine}
    latest = max(r["updated_at"] for r in mine).isoformat()
    for s in ("accumulating", "stalled", "failed"):
        if s in states:
            return body(s, latest)
    if states == {"skipped_empty"}:
        return body("skipped_empty", latest)
    return body("finalized", latest)


# ═══════════════════════════════════════════════════════════════════════════
# GET /api/prep/register-lookup
# ═══════════════════════════════════════════════════════════════════════════

@router.get("/register-lookup")
async def register_lookup(filename: str,
                          ctx: AuthContext = Depends(require("source.upload"))):
    """WP-AC2 (contract v2): which documents THIS USER can see that carry
    this display name — the choices for "Replace it / Keep both" (δ).
    Above-clearance and compartment-hidden documents are simply absent, so
    "none you can see" and "none at all" are the same empty list (D4)."""
    name = Path(filename or "").name
    if not name or name != filename or name.startswith("."):
        return {"matches": []}
    return {"matches": await visible_matches(ctx, name)}

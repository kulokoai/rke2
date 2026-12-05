"""WP-AC2 — every upload gets its own identity; the file name is a display name.

docs/WP-AC2_DocumentIdentity_Kickoff.md §3 (α, β, replace), §4 step 2.

A document's identity used to be its file name, so a second upload of the
same name either overwrote the first (G-1, audit K-3) or refused in a way that
told the uploader the name existed (G-2). From AC2 on, the appliance mints an
identity for every new upload:

    <stem>__<12 lowercase hex>.<ext>       e.g. report__a1b2c3d4e5f6.pdf

48 random bits, never sequential, never derived from content or user. The
identity is what every access table, the landing file, the Qdrant `source`
payload and the audit trail key on. The uploaded file name (basename only,
Q-24) is kept as `documents.display_name` and shown to people.

Legacy documents (uploaded before AC2) keep their names as identities and
have no `documents` row: every reader falls back to the identity itself.

Every router goes through this module to name a document. The checkpoint
(`checkpoint_wp_ac2.sh` line 15) pins that no router derives an identity
from `Path(filename).name` on its own.
"""

from __future__ import annotations

import re
import secrets
from pathlib import Path

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from .governance import PAGE_RE, parent_of

# Linux file names are limited to 255 bytes; the identity must fit.
_MAX_NAME_BYTES = 255
_SUFFIX_HEX = 12
IDENTITY_RE = re.compile(r"^(?P<stem>.+)__(?P<hex>[0-9a-f]{12})(?P<ext>\.[^./\\]*)?$")


def display_basename(filename: str | None) -> str:
    """The display name of an upload: the basename only (Q-24), with no
    folder path from either separator. Never empty."""
    raw = (filename or "").replace("\\", "/")
    name = Path(raw).name.strip()
    return name or "upload.bin"


def _cut_utf8(s: str, max_bytes: int) -> str:
    """Cut `s` to at most `max_bytes` UTF-8 bytes, at a character boundary."""
    out = s.encode("utf-8")[:max(0, max_bytes)]
    return out.decode("utf-8", errors="ignore")


def mint(display_name: str) -> str:
    """A fresh identity for a new upload of `display_name`.

    The stem is cut (at a character boundary) when the whole name would pass
    255 bytes; the display name itself is kept whole by the caller. A stem
    that would make a hidden file (leading dots) is stripped of them, and an
    empty stem becomes "document"."""
    base = display_basename(display_name)
    p = Path(base)
    ext = p.suffix if p.stem else ""
    stem = (p.stem if p.stem else base).lstrip(".") or "document"
    tail = f"__{secrets.token_hex(_SUFFIX_HEX // 2)}{ext}"
    room = _MAX_NAME_BYTES - len(tail.encode("utf-8"))
    stem = _cut_utf8(stem, room) or "document"
    return f"{stem}{tail}"


async def mint_unused(conn: AsyncConnection, display_name: str) -> str:
    """mint(), re-drawn in the (2^-48) case that the identity is already a
    known document name anywhere the appliance records one."""
    for _ in range(8):
        identity = mint(display_name)
        row = (
            await conn.execute(
                text(
                    "SELECT 1 FROM documents WHERE document_name = :n "
                    "UNION ALL "
                    "SELECT 1 FROM document_classifications WHERE document_name = :n "
                    "LIMIT 1"
                ),
                {"n": identity},
            )
        ).first()
        if row is None:
            return identity
    raise HTTPException(status_code=503, detail="could not allocate a document identity")


async def record_new(conn: AsyncConnection, identity: str, display_name: str,
                     user_id) -> None:
    """Write the `documents` row for a freshly minted identity. Called inside
    the same transaction as the classification mapping (β)."""
    await conn.execute(
        text(
            "INSERT INTO documents (document_name, display_name, first_uploaded_by) "
            "VALUES (:n, :d, :uid)"
        ),
        {"n": identity, "d": display_name, "uid": str(user_id) if user_id else None},
    )


def _page_display(name: str, parent_display: str) -> str:
    """A split-PDF page of a minted identity, shown under its parent's
    display name: report.pdf -> report-page-3.pdf."""
    m = PAGE_RE.match(name)
    if not m:
        return parent_display
    page = name[len(m.group("stem")):-len(m.group("ext"))]  # "-page-N"
    dp = Path(parent_display)
    return f"{dp.stem}{page}{dp.suffix or m.group('ext')}"


async def display_names(conn: AsyncConnection, identities) -> dict[str, str]:
    """{identity: display name} for every name given. A name with no
    `documents` row (legacy, or a face-import photo) maps to itself. A split
    page maps through its parent's display name."""
    names = {n for n in identities if n}
    if not names:
        return {}
    lookup = names | {parent_of(n) for n in names}
    rows = (
        await conn.execute(
            text("SELECT document_name, display_name FROM documents "
                 "WHERE document_name = ANY(:names)"),
            {"names": sorted(lookup)},
        )
    ).all()
    known = {r[0]: r[1] for r in rows}
    out: dict[str, str] = {}
    for n in names:
        if n in known:
            out[n] = known[n]
            continue
        parent = parent_of(n)
        if parent != n and parent in known:
            out[n] = _page_display(n, known[parent])
        else:
            out[n] = n
    return out


async def display_name_of(identity: str) -> str:
    from .db import get_engine  # local import: keep this module db-lazy
    async with get_engine().connect() as conn:
        return (await display_names(conn, [identity])).get(identity, identity)


def rewrite_answer_text(answer: str, names: dict[str, str]) -> str:
    """γ (Tery, 2026-11-04): an answer cites documents by the name people
    know. Each identity in `names` — which the caller builds ONLY from that
    response's own visible source list, so nothing AC1 filtered out can be
    named — is replaced by its display name. Longest first, so a page name is
    rewritten before the parent identity it contains."""
    if not answer or not names:
        return answer
    for ident in sorted(names, key=len, reverse=True):
        disp = names[ident]
        if ident and disp and ident != disp:
            answer = answer.replace(ident, disp)
    return answer


async def resolve_replace_target(ctx, identity: str | None) -> str:
    """The checks a replace must pass, in the locked order (§3): the target
    is visible to the caller — clearance, then compartment coverage, then
    existence, through the SAME gate the details/retry routes use
    (documents._visible_gate, AC1's predicate) — and then not under legal
    hold. Hidden, above clearance and nonexistent are one uniform 404
    "document not found". A held target the caller can see is refused
    "under legal hold" (its badge is already visible to them: DOC-09).
    The caller's level rules run after, in the upload's classification
    resolver. Returns the identity. Nothing is written before this returns."""
    from .db import get_engine
    from .legal_holds import current_hold
    from .routers.documents import _visible_gate  # cycle: documents -> gateway

    name = (identity or "").strip()
    if not name or Path(name).name != name or name.startswith("."):
        raise HTTPException(status_code=404, detail="document not found")
    await _visible_gate(name, name, ctx, "ingest.replace")
    async with get_engine().connect() as conn:
        hold = await current_hold(conn, "document", parent_of(name))
    if hold is not None:
        from .audit import audit
        await audit(
            "ingest.replace", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="document", target_id=name,
            detail={"filename": name, "reason": "under legal hold"},
        )
        raise HTTPException(status_code=409, detail="under legal hold")
    return name


async def target_classification_code(identity: str) -> str | None:
    """ε (Tery, 2026-11-04): a replace defaults to the target's current
    level. None for a legacy document with no recorded level."""
    from .db import get_engine
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT c.code FROM document_classifications dc "
                     "JOIN classifications c ON c.id = dc.classification_id "
                     "WHERE dc.document_name = :n"),
                {"n": identity},
            )
        ).first()
    return row[0] if row else None


async def visible_matches(ctx, display_name: str) -> list[dict]:
    """UI-03 / register-lookup (δ): every document the caller can SEE whose
    display name equals `display_name` (case-insensitive). Legacy documents
    match on their own name. Hidden and above-clearance documents are simply
    absent (D4). Each match: {document, display_name, level, added_at,
    added_by}."""
    from .compartments import hidden_document_names, name_hidden, user_compartment_set
    from .db import get_engine
    from .rbac import effective_levels

    want = display_basename(display_name)
    levels = await effective_levels(ctx.user["id"])
    allowed = await user_compartment_set(ctx.user["id"])
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT dc.document_name, "
                    "       COALESCE(d.display_name, dc.document_name) AS display_name, "
                    "       c.rank, c.code, c.display_label, dc.created_at, "
                    "       u.username, u.display_name AS user_display "
                    "FROM document_classifications dc "
                    "JOIN classifications c ON c.id = dc.classification_id "
                    "LEFT JOIN documents d ON d.document_name = dc.document_name "
                    "LEFT JOIN users u ON u.id = COALESCE(d.first_uploaded_by, dc.classified_by) "
                    "WHERE lower(COALESCE(d.display_name, dc.document_name)) = lower(:n) "
                    "ORDER BY dc.created_at DESC"
                ),
                {"n": want},
            )
        ).mappings().all()
        hidden = await hidden_document_names(conn, allowed)
    out: list[dict] = []
    for r in rows:
        if not levels.holds_rank(r["rank"]) or name_hidden(r["document_name"], hidden):
            continue
        out.append({
            "document": r["document_name"],
            "display_name": r["display_name"],
            "level": {"rank": r["rank"], "code": r["code"],
                      "label": r["display_label"] or r["code"]},
            "added_at": r["created_at"].isoformat() if r["created_at"] else None,
            "added_by": (r["user_display"] or r["username"]) if r["username"] else None,
        })
    return out

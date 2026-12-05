"""WP-RT1 — the Kuloko Prep runtime, served to the desktop app.

The desktop app prepares documents with a local Python + Docling + models
(about 3.5 GB). That no longer fits in one Windows installer, and an
installer pins the runtime to the day it was built. So the appliance serves
the runtime in pieces and the app keeps itself matched to it (docs/WP-RT1).

GET /api/prep/runtime/manifest       — what to download. No session.
GET /api/prep/runtime/files/{name}   — one piece. No session; Range + ETag.
PUT /api/prep/runtime/files/{name}   — upload one piece. models.manage.
PUT /api/prep/runtime/manifest       — publish. models.manage.

Downloads are public by decision (Tery, 2026-11-02): software and model
weights, not case data, fetched before the PC has ever signed in.

PUBLISHING: an administrator uploads the pieces and then manifest.json from
the Models screen (the same permission and place as the desktop installer),
or copies them into <installer_dir>/runtime/ on the shared volume
(auto/DEPLOY.md). Pieces are named by their own hash, so a new runtime is
copied in beside the one being served and replacing manifest.json switches
over. Nothing is advertised until it checks out here: every piece present,
the size and sha256 the manifest names, and the Docling version this
appliance's prep contract accepts. A half-copied piece is never served.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from ..audit import audit
from ..config import get_settings
from ..deps import AuthContext
from ..rbac import require
from .prep import DOCLING_VERSION

router = APIRouter(prefix="/api/prep/runtime", tags=["prep"])

ROLES = ("python", "docling", "media")
#: Video profile v3: the frame-caption model and its Ollama. Optional - a
#: runtime without it still serves, and its videos' frames are described here.
OPTIONAL_ROLES = ("vision",)
# <role>-<first 16 hex of its sha256>.zip — the only names ever served, so a
# path can never reach anything but a piece.
_NAME = re.compile(r"^(python|docling|media|vision)-[0-9a-f]{16}\.zip$")
_SHA = re.compile(r"^[0-9a-f]{64}$")

# (name, size, mtime_ns) -> sha256. Hashing 3.5 GB takes seconds; do it once
# per file version, not per request.
_hashes: dict[tuple[str, int, int], str] = {}


def _dir() -> Path:
    return Path(get_settings().installer_dir) / "runtime"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(4 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


async def _verified_sha(path: Path) -> str:
    st = path.stat()
    key = (path.name, st.st_size, st.st_mtime_ns)
    if key not in _hashes:
        _hashes[key] = await asyncio.to_thread(_sha256, path)
    return _hashes[key]


async def _manifest() -> tuple[dict | None, str | None]:
    """(manifest, None) when it can be served, else (None, reason)."""
    # Outside the try: a misconfigured appliance is an error, not "unreadable".
    path = _dir() / "manifest.json"
    try:
        m = json.loads(path.read_text())
    except FileNotFoundError:
        return None, "No workstation runtime has been published on this appliance."
    except (OSError, ValueError):
        return None, "The published workstation runtime's manifest is unreadable."
    return await _check(m)


async def _check(m) -> tuple[dict | None, str | None]:
    """The one set of rules a manifest must pass: served (GET) or uploaded
    (PUT) alike."""
    if not isinstance(m, dict) or m.get("schema") != 1 or not isinstance(m.get("pieces"), list):
        return None, "The published workstation runtime's manifest is not understood."
    if m.get("docling_version") != DOCLING_VERSION:
        return None, (f"The published workstation runtime is Docling "
                      f"{m.get('docling_version')}; this appliance runs {DOCLING_VERSION}.")
    roles = sorted(p.get("role") for p in m["pieces"] if isinstance(p, dict))
    required = sorted(r for r in roles if r not in OPTIONAL_ROLES)
    optional = [r for r in roles if r in OPTIONAL_ROLES]
    if required != sorted(ROLES) or len(optional) != len(set(optional)):
        return None, "The published workstation runtime is missing a piece."

    pieces = []
    for p in m["pieces"]:
        if not isinstance(p, dict):
            return None, "The published workstation runtime's manifest is not understood."
        name, sha, size = p.get("name"), p.get("sha256"), p.get("bytes")
        if not (isinstance(name, str) and _NAME.match(name) and name.startswith(p["role"] + "-")
                and isinstance(sha, str) and _SHA.match(sha) and name[len(p["role"]) + 1:-4] == sha[:16]
                and isinstance(size, int) and size > 0):
            return None, "The published workstation runtime's manifest is not understood."
        path = _dir() / name
        if not path.is_file() or path.stat().st_size != size:
            return None, "The workstation runtime is still being published."
        if await _verified_sha(path) != sha:
            return None, "A published workstation runtime piece does not match its manifest."
        pieces.append({"role": p["role"], "name": name, "bytes": size, "sha256": sha})

    return {"runtime_id": str(m.get("runtime_id") or pieces[0]["sha256"][:16]),
            "docling_version": DOCLING_VERSION, "pieces": pieces}, None


@router.get("/manifest")
async def runtime_manifest() -> dict:
    m, reason = await _manifest()
    if m is None:
        return {"available": False, "reason": reason}
    return {"available": True, **m}


@router.get("/files/{name}")
async def runtime_file(name: str):
    m, _ = await _manifest()
    if not _NAME.match(name) or m is None or name not in {p["name"] for p in m["pieces"]}:
        raise HTTPException(status_code=404, detail="not found")
    # Starlette serves Range (resume) and an ETag; the content never changes
    # under a name, because the name is its hash.
    return FileResponse(_dir() / name, media_type="application/zip",
                        headers={"Cache-Control": "public, max-age=31536000, immutable"})


# ── Publishing: an administrator uploads the pieces, then the manifest ──────
# The same permission as the desktop installer (routers/installer.py). Pieces
# first, manifest.json last: the manifest is checked against the pieces
# already here, and writing it is what switches workstations over.

MAX_PIECE_BYTES = 4 * 1024 * 1024 * 1024  # 4 GiB


@router.put("/files/{name}")
async def upload_piece(name: str, request: Request,
                       ctx: AuthContext = Depends(require("models.manage"))) -> dict:
    """Stream one piece to disk. Its name must be its own hash, so the bytes
    are checked against the name before anything can reference them."""
    if not _NAME.match(name):
        raise HTTPException(status_code=400, detail=(
            "A runtime piece is named <python|docling|media|vision>-<first 16 hex of its sha256>.zip, "
            "as tools/build-prep-runtime.ps1 -Pieces writes it."))
    d = _dir()
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f"{name}.upload"
    h = hashlib.sha256()
    size = 0
    try:
        with tmp.open("wb") as out:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_PIECE_BYTES:
                    raise HTTPException(status_code=413, detail="The piece is too large.")
                h.update(chunk)
                out.write(chunk)
        sha = h.hexdigest()
        if size == 0 or sha[:16] != name.split("-", 1)[1][:16]:
            raise HTTPException(status_code=400, detail=(
                "That file's contents do not match its name. Upload the pieces exactly as built."))
        os.replace(tmp, d / name)
    finally:
        tmp.unlink(missing_ok=True)
    _hashes[(name, size, (d / name).stat().st_mtime_ns)] = sha
    await audit("prep_runtime.piece_upload", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, detail={"name": name, "bytes": size})
    return {"name": name, "bytes": size, "sha256": sha}


@router.put("/manifest")
async def upload_manifest(request: Request,
                          ctx: AuthContext = Depends(require("models.manage"))) -> dict:
    """Publish: the manifest is accepted only if every piece it names is
    already here and matches, and its Docling is this appliance's. Pieces no
    longer named are then removed, so old runtimes do not pile up."""
    try:
        m = json.loads(await request.body())
    except ValueError:
        raise HTTPException(status_code=400, detail="manifest.json is not valid JSON.")
    checked, reason = await _check(m)
    if checked is None:
        raise HTTPException(status_code=400, detail=reason)
    d = _dir()
    tmp = d / "manifest.json.upload"
    tmp.write_text(json.dumps(m, indent=2))
    os.replace(tmp, d / "manifest.json")
    keep = {p["name"] for p in checked["pieces"]}
    for f in d.glob("*.zip"):
        if f.name not in keep:
            f.unlink(missing_ok=True)
    await audit("prep_runtime.published", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent,
                detail={"runtime_id": checked["runtime_id"],
                        "docling_version": checked["docling_version"],
                        "pieces": sorted(keep)})
    return {"available": True, **checked}

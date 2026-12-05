"""The desktop installer download.

The web UI stays available in browsers; this adds a page from which the
Windows desktop app an administrator uploaded can be downloaded.

GET  /install                    — the install page (HTML, no session).
GET  /api/installer              — {available, filename, size, uploaded_at, build}.
GET  /api/installer/download     — the installer file itself.
POST /api/installer              — upload a new installer. models.manage.
"""

from __future__ import annotations

import html
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse

from ..audit import audit
from ..config import get_settings
from ..deps import AuthContext
from ..rbac import require

router = APIRouter()

MAX_INSTALLER_BYTES = 1024 * 1024 * 1024  # 1 GiB
_ALLOWED_EXT = (".exe", ".msi")
_SAFE_NAME = re.compile(r"[^A-Za-z0-9._ ()-]")
# windows-client/build-qa-installer.ps1 names its installer
# "..._b<commit>[-dirty].exe", with the same id the app is stamped with
# (ui/build-stamp.cjs). The desktop app compares the two to tell its user a
# newer version is here (windows-client/app/src/shell/updates.ts). An
# installer named otherwise has no build: nothing to compare, no prompt.
_BUILD_IN_NAME = re.compile(r"_b([0-9a-f]{7,40}(?:-dirty)?)\.(?:exe|msi)$", re.IGNORECASE)


def build_of(filename: str) -> str | None:
    m = _BUILD_IN_NAME.search(filename or "")
    return m.group(1).lower() if m else None


def _dir() -> Path:
    return Path(get_settings().installer_dir)


def _meta() -> dict | None:
    try:
        meta = json.loads((_dir() / "installer.json").read_text())
    except (OSError, ValueError):
        return None
    if not (_dir() / "installer.bin").is_file():
        return None
    return meta


@router.get("/api/installer")
async def installer_info() -> dict:
    meta = _meta()
    if meta is None:
        return {"available": False}
    # An installer uploaded before the build was recorded: read it now.
    return {"available": True, "build": build_of(meta.get("filename", "")), **meta}


@router.get("/api/installer/download")
async def installer_download():
    meta = _meta()
    if meta is None:
        raise HTTPException(status_code=404, detail="No installer has been uploaded.")
    return FileResponse(_dir() / "installer.bin", filename=meta["filename"],
                        media_type="application/octet-stream")


@router.post("/api/installer")
async def installer_upload(
    file: UploadFile = File(),
    ctx: AuthContext = Depends(require("models.manage")),
) -> dict:
    name = _SAFE_NAME.sub("_", os.path.basename(file.filename or ""))[:200]
    if not name.lower().endswith(_ALLOWED_EXT):
        raise HTTPException(status_code=400, detail="The installer must be a .exe or .msi file.")
    d = _dir()
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / "installer.upload"
    size = 0
    with tmp.open("wb") as out:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_INSTALLER_BYTES:
                out.close()
                tmp.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail="The installer is too large.")
            out.write(chunk)
    with tmp.open("rb") as f:
        magic = f.read(8)
    if not (magic.startswith(b"MZ") or magic == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        tmp.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="That file is not a Windows installer.")
    os.replace(tmp, d / "installer.bin")
    meta = {"filename": name, "size": size, "build": build_of(name),
            "uploaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    (d / "installer.json").write_text(json.dumps(meta))
    await audit("installer.upload", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent,
                detail={"filename": name, "size": size, "build": meta["build"]})
    return {"available": True, **meta}


@router.get("/install", response_class=HTMLResponse)
async def install_page() -> HTMLResponse:
    meta = _meta()
    if meta is None:
        body = "<p class='muted'>The installer is not available yet. Ask your administrator.</p>"
    else:
        mb = meta["size"] / (1024 * 1024)
        body = (
            f"<a class='btn' href='/api/installer/download'>Download for Windows</a>"
            f"<p class='muted'>{html.escape(meta['filename'])} · {mb:.1f} MB · "
            f"uploaded {html.escape(meta['uploaded_at'][:10])}</p>"
        )
    return HTMLResponse(_PAGE.replace("{BODY}", body), headers={
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "Cache-Control": "no-store",
    })


_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Install Kuloko</title>
<style>
:root{--bg:#f6f7f9;--fg:#15181d;--muted:#5d6570;--card:#fff;--accent:#1f4fd1}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#e8eaee;--muted:#9aa3ae;--card:#181b21;--accent:#6e94ff}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);
font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;padding:16px;box-sizing:border-box}
main{background:var(--card);border-radius:12px;padding:32px;max-width:440px;width:100%;
box-shadow:0 1px 3px rgba(0,0,0,.12)}
h1{margin:0 0 8px;font-size:1.5rem}
.btn{display:inline-block;margin:16px 0 8px;padding:12px 20px;border-radius:8px;background:var(--accent);
color:#fff;text-decoration:none;font-weight:600}
.muted{color:var(--muted);font-size:.9rem}
</style></head><body><main>
<h1>Kuloko</h1>
<p>Install the Kuloko desktop app on your Windows workstation, then sign in there.</p>
<p class='muted'><a href='/'>Continue to Kuloko in the browser</a></p>
{BODY}
</main></body></html>
"""

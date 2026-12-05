"""kuloko-video — Kuloko's video profile on the appliance (WP-V5 V5-ε).

The fallback for a video that came without a verified desktop document: the
web upload, or a Prep submission whose document failed a check. It runs the
desktop app's OWN code - windows-client/sidecar/kuloko_video.py and
memory_video.py, copied in from the same commit - on Docling 2.127, so a
fallback makes the same document the desktop would have.

Internal network only. One endpoint that matters:

    POST /v1/convert  {"path": "/mnt/data/shared/rag-files/pending/<name>",
                       "video": {...the published video profile...}}
      200  the video's Docling JSON; headers X-Docling-Version,
           X-Kuloko-Video-Version
      404  no such file under pending/ (nothing outside it is ever opened)
      422  a profile this build cannot run, or a video that does not convert
    GET  /health  -> versions and the face detector's hash, once the profile
                     can run here (models present and verified)

One video at a time: Whisper large-v3-turbo on CPU is the cost, and a second
concurrent video would only halve both.
"""

from __future__ import annotations

import asyncio
import importlib.metadata
import logging
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

import kuloko_video

log = logging.getLogger("kuloko.video-worker")
PENDING = Path(os.environ.get("KULOKO_VIDEO_PENDING_DIR", "/mnt/data/shared/rag-files/pending"))
DOCLING_VERSION = importlib.metadata.version("docling-slim")

app = FastAPI(title="kuloko-video", version=str(kuloko_video.VERSION))
_one_at_a_time = asyncio.Lock()


class ConvertBody(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    video: dict


def _pending_path(raw: str) -> Path:
    """The file, only if it is a regular file directly under pending/."""
    path = Path(raw)
    try:
        resolved = path.resolve(strict=True)
    except (OSError, RuntimeError):
        raise HTTPException(status_code=404, detail="not found") from None
    if resolved.parent != PENDING.resolve() or not resolved.is_file():
        raise HTTPException(status_code=404, detail="not found")
    return resolved


@app.get("/health")
def health() -> dict:
    try:
        kuloko_video.settings({})
        detector = kuloko_video.detector_path()
        kuloko_video.ocr_artifacts()
    except kuloko_video.VideoRefused as exc:
        raise HTTPException(status_code=503, detail=exc.reason) from None
    return {"status": "ok", "docling_version": DOCLING_VERSION,
            "kuloko_video_version": kuloko_video.VERSION,
            "detector": kuloko_video.DETECTOR_ID,
            "detector_sha256": kuloko_video.DETECTOR_SHA256,
            "detector_file": detector.name}


@app.post("/v1/convert")
async def convert(body: ConvertBody) -> Response:
    path = _pending_path(body.path)
    try:
        kuloko_video.settings(body.video)
    except kuloko_video.VideoRefused as exc:
        raise HTTPException(status_code=422, detail=exc.reason) from None
    async with _one_at_a_time:
        try:
            raw = await asyncio.to_thread(kuloko_video.convert, str(path), body.video)
        except kuloko_video.VideoRefused as exc:
            raise HTTPException(status_code=422, detail=exc.reason) from None
        except RuntimeError as exc:
            log.warning("video %s did not convert: %s", path.name, exc)
            raise HTTPException(status_code=422, detail="the video did not convert") from None
    return Response(raw, media_type="application/json", headers={
        "X-Docling-Version": DOCLING_VERSION,
        "X-Kuloko-Video-Version": str(kuloko_video.VERSION),
    })

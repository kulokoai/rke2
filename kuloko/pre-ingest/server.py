"""Kuloko pre-ingest sidecar.

Profiles a PDF (PyMuPDF) and returns a *device-agnostic work type* the
Node-RED ingest flow uses to route deterministically instead of guessing by
filename hash:
  - text_fast : born-digital  -> fast convert, no OCR
  - ocr       : scanned/empty -> needs an OCR convert pass

It does NOT choose CPU vs GPU. The OCR pass runs on Docling CPU by default
(GPU-OCR gives no speedup on a ~96% CPU-bound convert pipeline — see
compose/COMPARISON.md); GPU-OCR is opt-in behind the mode-lock
(GPU_DOCLING_ACTIVE), and the flow makes that device choice, not this service.

Shares profiler.profile_bytes() with the CLI corpus pass, so live per-upload
profiling and the offline corpus profile use identical logic.

Endpoints:
  GET  /health
  POST /v1/profile   body = raw PDF bytes (application/pdf / octet-stream)
                     -> {ok, route, needs_ocr, has_tables, klass, pages, ...}
"""
from __future__ import annotations

import os

import profiler
from fastapi import FastAPI, Request, Response
from images import ImageDescriber, Settings, make_preview
from pydantic import BaseModel

# Tunables (env-overridable; defaults match profiler.py).
TEXT_MIN_CHARS = int(os.environ.get("PRE_INGEST_TEXT_MIN_CHARS", profiler.TEXT_MIN_CHARS))
SCANNED_FRAC = float(os.environ.get("PRE_INGEST_SCANNED_FRAC", profiler.SCANNED_FRAC))
MAX_PAGES = int(os.environ.get("PRE_INGEST_MAX_PAGES", profiler.MAX_PAGES))
DETECT_TABLES = os.environ.get("PRE_INGEST_DETECT_TABLES", "1") != "0"
MAX_BYTES = int(os.environ.get("PRE_INGEST_MAX_BYTES", str(512 * 1024 * 1024)))
# Fast-path minimum-text guard: born-digital + no-tables docs whose full PyMuPDF
# extraction yields fewer than this many non-whitespace-stripped chars are NOT
# returned as a usable fast-path result — the flow falls through to Docling
# instead (which can OCR). Mirrors the "no text -> failed/" philosophy: never
# silently index near-empty text. 200 = ~2 pages above the profiler's 100
# char/page T_text floor; below it Docling/OCR is more likely to recover more.
FASTPATH_MIN_CHARS = int(os.environ.get("PRE_INGEST_FASTPATH_MIN_CHARS", "200"))

app = FastAPI(title="pre-ingest", version="1.0.0")
image_describer = ImageDescriber(Settings.from_env())


@app.post("/v1/describe-image")
async def describe_image(request: Request, response: Response) -> dict:
    """Internal-only enrichment endpoint; never a replacement upload route."""
    if not image_describer.settings.enabled:
        return image_describer.unavailable("disabled")
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > image_describer.settings.max_bytes:
            response.status_code = 413
            return image_describer.unavailable("too_large")
    return await image_describer.describe(bytes(data))


@app.post("/v1/preview")
async def preview(request: Request) -> Response:
    """WP-OR1: a small JPEG of a photo or a video frame (PNG/JPEG in), kept on
    the appliance so results can show a picture without the original.
    Internal-only; it stores nothing. Independent of the vision switch."""
    limits = image_describer.settings
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > limits.max_bytes:
            return Response(status_code=413)
    try:
        jpeg, size = make_preview(bytes(data), limits)
    except Exception:  # noqa: BLE001 - any undecodable input is simply refused
        return Response(status_code=422)
    return Response(content=jpeg, media_type="image/jpeg", headers={
        "X-Preview-Width": str(size["width"]), "X-Preview-Height": str(size["height"]),
        "X-Source-Width": str(size["source_width"]),
        "X-Source-Height": str(size["source_height"])})


class ProfileResponse(BaseModel):
    ok: bool
    route: str
    needs_ocr: bool
    has_tables: bool
    klass: str
    pages: int
    sampled: int
    text_pages: int
    image_pages: int
    table_pages: int
    total_text_chars: int
    label: str
    error: str = ""
    # Fast-path extras: markdown is the inline PyMuPDF text the flow indexes
    # WITHOUT calling Docling. Only non-empty when fast_path is true (born-digital
    # + no tables + passes the min-text guard). Otherwise the flow falls through
    # to Docling and fast_path_skip records why.
    fast_path: bool = False
    fast_path_skip: str = ""
    markdown: str = ""
    signals: dict = {}


@app.get("/health")
def health() -> dict:
    return {
        "ok": True,
        "service": "pre-ingest",
        "params": {
            "text_min_chars": TEXT_MIN_CHARS,
            "scanned_frac": SCANNED_FRAC,
            "max_pages": MAX_PAGES,
            "detect_tables": DETECT_TABLES,
            "fastpath_min_chars": FASTPATH_MIN_CHARS,
        },
        # device policy is the flow's job; surfaced here for observability only
        "ocr_device_default": "cpu",
        "image_ingestion": {
            "enabled": image_describer.settings.enabled,
            "model": image_describer.settings.model,
        },
    }


@app.post("/v1/profile", response_model=ProfileResponse)
async def profile(request: Request, response: Response) -> ProfileResponse:
    label = request.headers.get("X-Filename", "<upload>")
    data = await request.body()
    if not data:
        response.status_code = 400
        return ProfileResponse(
            ok=False, route="text_fast", needs_ocr=False, has_tables=False,
            klass="error", pages=0, sampled=0, text_pages=0, image_pages=0,
            table_pages=0, total_text_chars=0, label=label, error="empty body",
        )
    if len(data) > MAX_BYTES:
        response.status_code = 413
        return ProfileResponse(
            ok=False, route="text_fast", needs_ocr=False, has_tables=False,
            klass="error", pages=0, sampled=0, text_pages=0, image_pages=0,
            table_pages=0, total_text_chars=0, label=label,
            error=f"body too large ({len(data)} > {MAX_BYTES})",
        )

    p = profiler.profile_bytes(
        data, label=label,
        text_min_chars=TEXT_MIN_CHARS, scanned_frac=SCANNED_FRAC,
        max_pages=MAX_PAGES, detect_tables=DETECT_TABLES,
    )
    if p.klass == "error":
        # the flow treats this fail-safe: keep its existing two-pass behaviour
        response.status_code = 422

    signals = {
        "chars_per_page": round(p.total_text_chars / p.sampled, 1) if p.sampled else 0.0,
        "img_coverage": round(p.image_pages / p.sampled, 3) if p.sampled else 0.0,
        "table_coverage": round(p.table_pages / p.sampled, 3) if p.sampled else 0.0,
    }

    # Fast-path extraction: ONLY for born-digital, no-table docs (route=text_fast
    # && !has_tables). OCR / table-bearing docs return the classification only and
    # the flow falls through to Docling. The min-text guard forces Docling when
    # the extracted text is too thin to index safely.
    markdown = ""
    fast_path = False
    fast_path_skip = ""
    if p.klass == "error":
        fast_path_skip = "error"
    elif p.route != "text_fast":
        fast_path_skip = p.route                      # e.g. "ocr"
    elif p.has_tables:
        fast_path_skip = "has_tables"                 # tables stay on Docling (COMPARISON.md)
    else:
        try:
            text = profiler.extract_text_bytes(data)
        except Exception as e:  # noqa: BLE001 - any extract failure -> Docling fallback
            text = ""
            fast_path_skip = f"extract_error:{type(e).__name__}"
        if not fast_path_skip:
            if len((text or "").strip()) >= FASTPATH_MIN_CHARS:
                markdown = text
                fast_path = True
            else:
                fast_path_skip = f"thin_text(<{FASTPATH_MIN_CHARS})"

    return ProfileResponse(
        ok=p.klass != "error",
        route=p.route, needs_ocr=p.needs_ocr, has_tables=p.has_tables,
        klass=p.klass, pages=p.pages, sampled=p.sampled,
        text_pages=p.text_pages, image_pages=p.image_pages,
        table_pages=p.table_pages, total_text_chars=p.total_text_chars,
        label=p.path, error=p.error,
        fast_path=fast_path, fast_path_skip=fast_path_skip,
        markdown=markdown, signals=signals,
    )

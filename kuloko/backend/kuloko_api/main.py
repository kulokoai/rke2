"""kuloko-api application entrypoint.

WP2 surface: /healthz only. Auth endpoints land in WP3, admin CRUD in WP4,
the query/ingest gateway in WP5. OpenAPI docs are served only when
KULOKO_ENV=dev.
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy import text

from . import __version__
from .audit import audit
from .build_info import API_LEVEL
from .config import get_settings
from .db import dispose_engine, get_engine
from .logging_setup import setup_logging
from .redis_client import close_redis, get_redis
from .routers import (
    agents,
    audit_log,
    auth,
    cases,
    classifications,
    compartments,
    conversations,
    dashboard,
    documents,
    finalize,
    gateway,
    groups,
    ingestion,
    installer,
    organisation,
    legal_holds,
    models,
    policies,
    preferences,
    faces,
    inventory,
    prep,
    prep_runtime,
    prompts,
    purge,
    structured,
    structured_connections,
    users,
    workflows,
)
from .ollama_edge import router as ollama_edge_router

setup_logging()
log = logging.getLogger("kuloko.api")
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    import asyncio

    log.info("kuloko-api starting", extra={"version": __version__, "env": settings.env})
    await audit("app.start", detail={"version": __version__, "env": settings.env})
    # OAQ-3: native finalize reconciler — stalls go loud and terminal.
    finalize_stop = asyncio.Event()
    finalize_task = asyncio.create_task(finalize.reconciler_loop(finalize_stop))
    from .face_queue import worker_loop as face_queue_loop
    face_stop = asyncio.Event()
    face_task = asyncio.create_task(face_queue_loop(face_stop))
    # WP-V5: the video worker, only while video ingest is on.
    video_stop = asyncio.Event()
    video_task = None
    if settings.video_ingest_enabled:
        from .video_queue import worker_loop as video_loop
        video_task = asyncio.create_task(video_loop(video_stop))
    # WP-OR1: originals not kept are removed once their run is indexed.
    from .originals import sweep_loop as originals_sweep_loop
    originals_stop = asyncio.Event()
    originals_task = asyncio.create_task(originals_sweep_loop(originals_stop))
    # WP-B1: agent runs are in-process tasks — a restart orphans them; mark
    # them failed loudly rather than leaving eternal 'running' rows.
    from .agent import sweep_interrupted_runs
    await sweep_interrupted_runs()
    yield
    face_stop.set()
    video_stop.set()
    finalize_stop.set()
    originals_stop.set()
    await originals_task
    await face_task
    if video_task is not None:
        await video_task
    await finalize_task
    await gateway.close_client()
    from .retrieval import close_retrieval_client
    await close_retrieval_client()
    await dispose_engine()
    await close_redis()
    log.info("kuloko-api stopped")


_dev = settings.env == "dev"
app = FastAPI(
    title="kuloko-api",
    version=__version__,
    lifespan=lifespan,
    docs_url="/docs" if _dev else None,
    redoc_url=None,
    openapi_url="/openapi.json" if _dev else None,
)
app.include_router(auth.router)
app.include_router(users.router)
app.include_router(groups.router)
app.include_router(audit_log.router)
app.include_router(gateway.router)
app.include_router(documents.router)
app.include_router(conversations.router)
app.include_router(preferences.router)
app.include_router(ingestion.router)
app.include_router(classifications.router)
app.include_router(models.router)
app.include_router(finalize.router)
app.include_router(purge.router)
app.include_router(legal_holds.router)
app.include_router(prompts.router)
app.include_router(policies.router)
app.include_router(agents.router)
app.include_router(compartments.router)
app.include_router(workflows.router)
app.include_router(prep.router)  # WP-P1 — Kuloko Prep verify-then-bypass
app.include_router(prep_runtime.router)  # WP-RT1 — the Prep runtime, served
app.include_router(dashboard.router)
app.include_router(faces.router)
app.include_router(structured.router)  # external read-only SQL (feature-flagged)
app.include_router(structured_connections.router)  # WP-S0 connection registry
app.include_router(inventory.router)  # filesystem inventory catalog (web folder pick)
app.include_router(ollama_edge_router)
app.include_router(installer.router)
app.include_router(cases.router)  # WP-AC5a — restricted cases, notices
app.include_router(organisation.router)  # WP-AC5F-1 — organisation profile, first run


@app.middleware("http")
async def csrf_guard(request, call_next):
    """WP7 defense-in-depth: state-changing /api/* calls must carry a custom
    header. Browsers cannot attach custom headers cross-site without a CORS
    preflight (which we never grant), so this backstops SameSite=Strict.
    /internal/* (machine-to-machine, shared-secret) and GET/HEAD/OPTIONS are
    exempt."""
    if (
        request.method in ("POST", "PUT", "PATCH", "DELETE")
        and request.url.path.startswith("/api/")
        and request.headers.get("x-kuloko-csrf") != "1"
    ):
        return JSONResponse(status_code=403, content={"detail": "missing CSRF header"})
    return await call_next(request)


@app.get("/api/version")
async def version() -> dict:
    """RELEASING.md §2: which release this appliance runs and the contract
    level it offers. No session needed: the desktop checks it before sign-in,
    and QA and operators ask "what is this box running?". Nothing else is
    here — no build id, no hostnames, no configuration."""
    return {"version": __version__, "api_level": API_LEVEL}


@app.get("/healthz")
async def healthz() -> JSONResponse:
    """Liveness + dependency check: PostgreSQL (as kuloko_api) and Redis."""
    checks = {"postgres": False, "redis": False}
    try:
        async with get_engine().connect() as conn:
            await conn.execute(text("SELECT 1"))
        checks["postgres"] = True
    except Exception:
        log.exception("healthz: postgres check failed")
    try:
        checks["redis"] = bool(await get_redis().ping())
    except Exception:
        log.exception("healthz: redis check failed")

    ok = all(checks.values())
    return JSONResponse(
        status_code=200 if ok else 503,
        content={"status": "ok" if ok else "degraded", "version": __version__, **checks},
    )

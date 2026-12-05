"""WP-UX6 — GET /api/dashboard/summary.

THE RULE THIS ENDPOINT EXISTS TO ENFORCE: every number it returns is the
result of a query issued at request time. There are no constants, no
placeholders, no "—" standing in for something we could have computed. A
metric that cannot be computed from live state is NOT RETURNED AT ALL, and
the UI therefore cannot render a tile for it. A plausible number looks like
working software; this appliance does not claim what it cannot show.

WHAT IS DELIBERATELY ABSENT, having been checked:
  · storage / disk consumption — no source on the control plane
  · GPU utilisation           — the mode-lock (mode.sh, flock) arbitrates the
                                GPU and exposes no queryable metric
  · retrieval quality         — the eval harness is an offline gate, not live
  · active sessions           — Redis holds opaque tokens with no index
Adding any of these as an estimate would be the exact failure mode above.

WHAT IS NOT HERE, AND WHY: the corpus counts (documents, vectors) and
freshness. Those come from GET /api/documents — the register — because its
totals are computed AFTER the clearance guard and the WP-C2.1 compartment
guard. Re-deriving them here would mean re-implementing two security guards
in a second place, and a raw count(*) would report the whole corpus to a
caller entitled to part of it: a count oracle on the landing page
(deliberate-by-design item 3). One enforcement predicate, reused.

GATING: this endpoint requires only a session, NOT a slug. Each section is
computed only if the caller holds the slug for it, and is OMITTED ENTIRELY
otherwise — absent, not null, not zero. That mirrors the nav tiers and the
admin_count field on /api/auth/me: a caller is never told that a metric
exists but is withheld.
"""

import asyncio

import httpx
from fastapi import APIRouter, Depends
from sqlalchemy import text

from .. import __version__
from ..access import custodian_exists
from ..profile import cases_enabled
from ..build_info import API_LEVEL, build_stamp
from ..config import get_settings
from ..db import get_engine
from ..deps import AuthContext, _resolve_strict
from ..rbac import effective_permissions, require_any
from ..redis_client import get_redis

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])

# SYS-04: service names describe the internal topology, so the health badges
# are for administrators only — any admin-bank slug (the nav's Admin tier).
ADMIN_SLUGS = (
    "audit.view", "users.manage", "groups.manage", "compartments.manage",
    "models.manage", "policies.manage",
)

# The window every "recent" figure is measured over. One number, so the UI
# can state it ("last 7 days") instead of implying an unbounded total.
WINDOW_DAYS = 7


@router.get("/summary")
async def summary(ctx: AuthContext = Depends(_resolve_strict)):
    perms = await effective_permissions(ctx.user["id"])
    out: dict = {"window_days": WINDOW_DAYS}

    async with get_engine().connect() as conn:
        # ── Query performance — audit.view ────────────────────────────────
        # Median, not mean: retrieval latency is long-tailed (a cold model
        # load is tens of seconds) and a mean would be dominated by it and
        # describe nobody's experience. percentile_cont over the actual
        # distribution is the honest statistic.
        if "audit.view" in perms:
            row = (
                await conn.execute(
                    text(
                        "SELECT count(*) AS runs, "
                        "  percentile_cont(0.5) WITHIN GROUP ("
                        "    ORDER BY (detail->>'latency_ms')::numeric) AS p50, "
                        "  percentile_cont(0.95) WITHIN GROUP ("
                        "    ORDER BY (detail->>'latency_ms')::numeric) AS p95 "
                        "FROM audit_log "
                        "WHERE action = 'query.run' "
                        "  AND detail ? 'latency_ms' "
                        "  AND ts >= now() - make_interval(days => :d)"
                    ),
                    {"d": WINDOW_DAYS},
                )
            ).mappings().first()
            # SYS-25: an entitled caller gets {runs: 0} with no latency
            # figures when nobody queried in the window — "no queries" is a
            # fact worth stating (an adoption signal), and still never "0 ms".
            runs = int(row["runs"]) if row else 0
            out["queries"] = (
                {"runs": runs, "p50_ms": int(row["p50"]), "p95_ms": int(row["p95"])}
                if runs else {"runs": 0}
            )

            # SYS-28: these windows are DB-clock on both sides — audit_log.ts
            # is `DEFAULT now()` and audit.py never supplies it — so the
            # app-clock skew noted in the handoff cannot shift the edges.
            denied = (
                await conn.execute(
                    text(
                        "SELECT count(*) FROM audit_log "
                        "WHERE action = 'authz.denied' "
                        "  AND ts >= now() - make_interval(days => :d)"
                    ),
                    {"d": WINDOW_DAYS},
                )
            ).scalar_one()
            out["authz_denied"] = int(denied)

        # ── Agent activity — agent.run OR agent.create ────────────────────
        # Counts and statuses only. The `question` column is never returned:
        # it is user-entered text that may name a document the reader is not
        # entitled to, and a dashboard is the wrong place to find that out.
        if perms & {"agent.run", "agent.create"}:
            rows = (
                await conn.execute(
                    text(
                        "SELECT status, count(*) AS n FROM agent_runs "
                        "WHERE started_at >= now() - make_interval(days => :d) "
                        "GROUP BY status"
                    ),
                    {"d": WINDOW_DAYS},
                )
            ).mappings().all()
            by_status = {r["status"]: int(r["n"]) for r in rows}
            total_runs = sum(by_status.values())
            deployed = (
                await conn.execute(
                    text("SELECT count(*) FROM agents WHERE enabled = true")
                )
            ).scalar_one()
            out["agents"] = {
                "active": int(deployed),
                "runs": total_runs,
                "by_status": by_status,
            }

        # ── The access model — groups.manage ──────────────────────────────
        # The same slug that gates the Groups screen and admin_count on
        # /api/auth/me. A records officer is not shown the shape of the
        # permission model they cannot change.
        if "groups.manage" in perms:
            row = (
                await conn.execute(
                    text(
                        "SELECT "
                        " (SELECT count(*) FROM users WHERE is_active = true) AS users, "
                        " (SELECT count(*) FROM groups) AS groups, "
                        " (SELECT count(*) FROM compartments "
                        "    WHERE active = true) AS compartments"
                    )
                )
            ).mappings().first()
            out["access"] = {
                "active_users": int(row["users"]),
                "groups": int(row["groups"]),
                "active_compartments": int(row["compartments"]),
            }

    return out


# ── Service health — any admin-bank slug (UI gap audit SYS-04) ──────────────
# Healthchecks + dashboard badges are the appliance answer (CLAUDE.md §1): no
# monitoring stack, no new container. Each probe is a short internal-network
# GET of the same endpoint the compose healthcheck uses, run concurrently with
# a hard timeout, and reported as up/down only — never response bodies, URLs
# or error text. This is a status read, not a route to those services (§10).
async def _probe_http(client: httpx.AsyncClient, url: str) -> bool:
    try:
        resp = await client.get(url)
        return resp.status_code < 500
    except Exception:
        return False


async def _probe_postgres() -> bool:
    try:
        async with get_engine().connect() as conn:
            await conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


async def _probe_redis() -> bool:
    try:
        return bool(await get_redis().ping())
    except Exception:
        return False


@router.get("/health")
async def health(ctx: AuthContext = Depends(require_any(*ADMIN_SLUGS))):
    s = get_settings()
    timeout = s.health_probe_timeout_seconds
    http_targets = {
        "ollama": f"{s.ollama_url}/api/tags",
        "qdrant": f"{s.qdrant_url}/readyz",
        "node_red": f"{s.node_red_url}/",
        "docling": f"{s.docling_url}/health",
        "pre_ingest": f"{s.pre_ingest_url}/health",
        "reranker": f"{s.reranker_url}/health",
    }
    names = list(http_targets) + ["postgres", "redis"]
    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
        results = await asyncio.gather(
            *(_probe_http(client, url) for url in http_targets.values()),
            asyncio.wait_for(_probe_postgres(), timeout + 1),
            asyncio.wait_for(_probe_redis(), timeout + 1),
            return_exceptions=True,
        )
    services = {n: (r is True) for n, r in zip(names, results)}
    out = {"services": services, "probe_timeout_seconds": timeout}
    # WP-AC5a (Q-5 safeguard 2): "No custodian assigned" while no active user
    # holds cases.custodian. A separate list, not a `services` entry: it is
    # not a container that is up or down. Says nothing about any case.
    # Omitted (absent, never a guess) if the check itself cannot run.
    try:
        async with get_engine().connect() as conn:
            # WP-AC5F-1: no warning about a feature this appliance has off.
            if await cases_enabled(conn) and not await custodian_exists(conn):
                out["attention"] = [{"key": "no_custodian",
                                     "label": "No custodian assigned"}]
    except Exception:  # noqa: BLE001 — postgres is already reported above
        pass
    return out


# ── About — any session (SYS-29) ────────────────────────────────────────────
# The API's own version (the UI's can differ after a partial update) and the
# configured support contact, for a support call. Nothing else.
# UI-08: plus the contract level and which build this is (id + build time),
# because the release number alone never told two deployments apart.
@router.get("/about")
async def about(ctx: AuthContext = Depends(_resolve_strict)):
    return {"api_version": __version__,
            "api_level": API_LEVEL,
            "build": build_stamp(),
            "support_contact": get_settings().support_contact}

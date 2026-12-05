"""Phase B / WP-B1 — research agents: CRUD + runs, two-point clearance.

docs/phaseB-research-agent-plan.md (LOCKED). Activates the agent.create /
agent.run slugs seeded since 0001 (the Phase-2 prompts idiom — enforcement
code, no new seeds).

Two-axis model, enforced HERE, server-side:
- slugs gate capability: agent.create authors/edits; agent.run invokes.
- clearance gates data, at two points:
  1. create/edit: agent ceiling ≤ the CURRENT editor's clearance — refused
     above it (403 + audit). Default ceiling = creator's clearance
     (fail-safe: a forgotten choice over-protects, never escalates).
  2. run: effective clearance = min(agent ceiling, invoker clearance),
     resolved ONCE here, recorded on the run row, and handed to the core
     loop — which uses it for every gated retrieval.
The guarantee: an agent can never let anyone reach content that neither
its builder nor its runner could reach on their own.
"""

import asyncio
import hashlib
import json
import logging
from uuid import UUID as UUIDv

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..access import labels_only
from ..agent import (BOUND_CAPS, classification_for_rank, resolve_bounds,
                     run_agent)
from ..audit import audit
from ..compartments import (agent_compartment_set, hidden_document_names,
                            name_hidden, user_compartment_set)
from ..db import get_engine
from ..deps import AuthContext
from ..levels import ladder, levels_for_agent
from ..rbac import effective_levels, require, require_any
from .models import allowed_model_tags, visible_models

log = logging.getLogger("kuloko.agents")
router = APIRouter(prefix="/api/agents", tags=["agents"])

# In-process task registry: appliance-simple (no broker — the CLAUDE.md
# rule). Restart orphans are swept at startup (agent.sweep_interrupted_runs).
# PRM-02: keyed by run id so a cancel can find the task for its run.
_tasks: dict[str, asyncio.Task] = {}

CANCELLED_ERROR = "cancelled by user"


class AgentBody(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=1000)
    clearance_code: str | None = None  # default: creator's clearance
    # WP-AC3b: the agent's held SET of levels (each must be held by the
    # editor). When given it wins over clearance_code.
    levels: list[str] | None = Field(default=None, max_length=64)
    model_tag: str | None = Field(default=None, max_length=64)
    bounds: dict | None = None


class AgentPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=1000)
    clearance_code: str | None = None
    levels: list[str] | None = Field(default=None, max_length=64)
    model_tag: str | None = Field(default=None, max_length=64)
    bounds: dict | None = None
    enabled: bool | None = None


class RunBody(BaseModel):
    question: str = Field(min_length=3, max_length=4000)


def _validate_bounds(bounds: dict | None) -> dict:
    if not bounds:
        return {}
    unknown = set(bounds) - set(BOUND_CAPS)
    if unknown:
        raise HTTPException(status_code=422,
                            detail=f"unknown bounds: {sorted(unknown)}")
    for k, v in bounds.items():
        if not isinstance(v, int) or v < 1 or v > BOUND_CAPS[k]:
            raise HTTPException(
                status_code=422,
                detail=f"{k} must be an integer in 1..{BOUND_CAPS[k]}")
    return bounds


async def _classification_by_code(code: str) -> dict | None:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT id, code, rank FROM classifications WHERE code = :c"),
                {"c": code},
            )
        ).mappings().first()
    return dict(row) if row else None


async def _resolve_ceiling(ctx: AuthContext, requested_code: str | None,
                           action: str, agent_name: str) -> dict:
    """Enforcement point 1: the agent's level must be one the current editor
    holds (WP-AC3a: a held set, not "≤ a rank")."""
    editor_levels = await effective_levels(ctx.user["id"])
    editor = editor_levels.top
    if requested_code is None:
        return await _classification_by_code(editor["code"])
    cls = await _classification_by_code(requested_code)
    if cls is None:
        raise HTTPException(status_code=422, detail="unknown classification")
    if not editor_levels.holds_code(cls["code"]):
        await audit(
            action, actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="agent", target_id=agent_name,
            detail={"reason": "ceiling above creator clearance",
                    "requested": cls["code"], "creator_clearance": editor["code"]},
        )
        raise HTTPException(status_code=403,
                            detail="agent ceiling above your clearance")
    return cls


async def _resolve_agent_levels(ctx: AuthContext, codes: list[str] | None,
                                code: str | None, action: str, agent_name: str
                                ) -> tuple[dict, list[str]]:
    """WP-AC3a/b (γ): the agent's level SET and its most sensitive level
    (agents.clearance_id, for display). Each level must be one the editor
    holds — enforcement point 1, through _resolve_ceiling. A single
    clearance_code grants ONLY that level (Tery, 2026-11-04)."""
    if codes is not None and not codes:
        # An explicit empty set means the lowest level only — never a silent
        # fallback to the editor's most sensitive level.
        async with get_engine().connect() as conn:
            codes = [(await ladder(conn))[0]["code"]]
    picked = [await _resolve_ceiling(ctx, c, action, agent_name)
              for c in sorted(set(codes))] if codes else []
    if not picked:
        picked = [await _resolve_ceiling(ctx, code, action, agent_name)]
    top = max(picked, key=lambda r: r["rank"])
    return top, [r["code"] for r in picked]


async def _write_agent_levels(conn, ctx: AuthContext, agent_id, codes: list[str]) -> list[str]:
    """Write the agent's level set (only levels the editor holds; the lowest
    level is implicit). Returns the codes written."""
    editor_levels = await effective_levels(ctx.user["id"])
    want = [r for r in await ladder(conn)
            if r["code"] in set(codes) and editor_levels.holds_code(r["code"])]
    await conn.execute(text("DELETE FROM agent_levels WHERE agent_id = :a"),
                       {"a": str(agent_id)})
    for r in want:
        await conn.execute(
            text("INSERT INTO agent_levels (agent_id, classification_id) "
                 "VALUES (:a, :c) ON CONFLICT DO NOTHING"),
            {"a": str(agent_id), "c": str(r["id"])})
    return [r["code"] for r in want]


_AGENT_SELECT = (
    "SELECT a.id, a.name, a.description, a.model_tag, a.bounds, a.enabled, "
    "a.created_at, a.updated_at, c.code AS clearance_code, "
    "c.rank AS clearance_rank, c.display_label AS clearance_label, "
    "u.username AS created_by_username, "
    "u.display_name AS created_by_display_name, "
    # WP-AC3b: the agent's held set of levels, rank-ordered.
    "coalesce((SELECT array_agg(c2.code ORDER BY c2.rank) FROM agent_levels al "
    "  JOIN classifications c2 ON c2.id = al.classification_id "
    "  WHERE al.agent_id = a.id), '{}') AS level_codes "
    "FROM agents a JOIN classifications c ON c.id = a.clearance_id "
    "LEFT JOIN users u ON u.id = a.created_by "
)


def _agent_public(r: dict) -> dict:
    return {
        "id": str(r["id"]), "name": r["name"], "description": r["description"],
        "clearance": {"code": r["clearance_code"], "rank": r["clearance_rank"],
                      "display_label": r["clearance_label"]},
        "levels": list(r.get("level_codes") or []),
        "model_tag": r["model_tag"], "bounds": r["bounds"] or {},
        "enabled": r["enabled"],
        "created_by": {"username": r["created_by_username"],
                       "display_name": r["created_by_display_name"]},
        "created_at": r["created_at"].isoformat(),
        "updated_at": r["updated_at"].isoformat(),
    }


@router.get("")
async def list_agents(
    ctx: AuthContext = Depends(require_any("agent.run", "agent.create"))
):
    """The list serves both surfaces (WP-B3 per-surface rule): the run
    picker (agent.run) and the manage screen (agent.create). Either slug
    reads; every WRITE and RUN keeps its own single-slug gate."""
    async with get_engine().connect() as conn:
        rows = (await conn.execute(text(_AGENT_SELECT + "ORDER BY a.name"))).mappings().all()
    return {"agents": [_agent_public(dict(r)) for r in rows]}


@router.post("", status_code=201)
async def create_agent(body: AgentBody,
                       ctx: AuthContext = Depends(require("agent.create"))):
    bounds = _validate_bounds(body.bounds)
    ceiling, level_codes = await _resolve_agent_levels(
        ctx, body.levels, body.clearance_code, "agent.created", body.name)
    # PRM-14: an author may pin only a model they may use themselves (the
    # catalog visibility rule, allowed_model_tags — one rule, reused).
    if body.model_tag:
        if body.model_tag not in await allowed_model_tags(ctx.user["id"]):
            raise HTTPException(status_code=422, detail="model not permitted")
    async with get_engine().begin() as conn:
        dup = (await conn.execute(
            text("SELECT 1 FROM agents WHERE name = :n"), {"n": body.name})).first()
        if dup:
            raise HTTPException(status_code=409, detail="agent name exists")
        row = (
            await conn.execute(
                text(
                    "INSERT INTO agents (name, description, clearance_id, "
                    "model_tag, bounds, created_by) "
                    "VALUES (:n, :d, CAST(:c AS uuid), :m, CAST(:b AS jsonb), "
                    "CAST(:u AS uuid)) RETURNING id"
                ),
                {"n": body.name, "d": body.description, "c": str(ceiling["id"]),
                 "m": body.model_tag,
                 "b": json.dumps(bounds),
                 "u": str(ctx.user["id"])},
            )
        ).first()
        agent_levels = await _write_agent_levels(conn, ctx, row[0], level_codes)
    await audit(
        "agent.created", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="agent", target_id=str(row[0]),
        detail={"name": body.name, "ceiling": ceiling["code"],
                "levels": agent_levels,
                "model_tag": body.model_tag, "bounds": bounds},
    )
    return {"id": str(row[0]), "clearance": {"code": ceiling["code"],
                                             "rank": ceiling["rank"]}}


@router.patch("/{agent_id}")
async def update_agent(agent_id: UUIDv, body: AgentPatch,
                       ctx: AuthContext = Depends(require("agent.create"))):
    async with get_engine().connect() as conn:
        existing = (
            await conn.execute(
                text(_AGENT_SELECT + "WHERE a.id = :id"), {"id": str(agent_id)})
        ).mappings().first()
    if existing is None:
        raise HTTPException(status_code=404, detail="agent not found")

    fields: dict = {}
    changes: dict = {}
    if body.name is not None and body.name != existing["name"]:
        # PRM-01: renames are now reachable from the UI; refuse a clash the
        # same way create does instead of surfacing the unique-index 500.
        async with get_engine().connect() as conn:
            dup = (await conn.execute(
                text("SELECT 1 FROM agents WHERE name = :n AND id <> :id"),
                {"n": body.name, "id": str(agent_id)})).first()
        if dup:
            raise HTTPException(status_code=409, detail="agent name exists")
        fields["name"] = body.name
        changes["name"] = {"old": existing["name"], "new": body.name}
    if body.description is not None and \
            body.description != (existing["description"] or ""):
        fields["description"] = body.description or None
        changes["description"] = True  # PRM-01: audited, text not copied
    if body.enabled is not None and body.enabled != existing["enabled"]:
        fields["enabled"] = body.enabled
        changes["enabled"] = {"old": existing["enabled"], "new": body.enabled}
    if body.bounds is not None:
        fields["bounds"] = json.dumps(_validate_bounds(body.bounds))
        changes["bounds"] = {"old": existing["bounds"], "new": body.bounds}
    if body.model_tag is not None and \
            (body.model_tag or None) != existing["model_tag"]:
        # PRM-14: "" clears the pin (each invoker's default model). A pin is
        # checked with the same rule as create, against the CURRENT editor.
        if body.model_tag and \
                body.model_tag not in await allowed_model_tags(ctx.user["id"]):
            raise HTTPException(status_code=422, detail="model not permitted")
        fields["model_tag"] = body.model_tag or None
        changes["model_tag"] = {"old": existing["model_tag"],
                                "new": body.model_tag or None}
    level_codes: list[str] | None = None
    if body.levels is not None or body.clearance_code is not None:
        # Enforcement point 1 applies to EDITS too, vs the CURRENT editor.
        cls, level_codes = await _resolve_agent_levels(
            ctx, body.levels, body.clearance_code, "agent.updated", existing["name"])
        fields["clearance_id"] = str(cls["id"])
        if cls["code"] != existing["clearance_code"]:
            changes["ceiling"] = {"old": existing["clearance_code"],
                                  "new": cls["code"]}
    if not fields:
        return {"ok": True, "unchanged": True}

    sets = ", ".join(
        f"{k} = " + ("CAST(:%s AS uuid)" % k if k == "clearance_id"
                     else "CAST(:%s AS jsonb)" % k if k == "bounds"
                     else f":{k}")
        for k in fields
    )
    async with get_engine().begin() as conn:
        await conn.execute(
            text(f"UPDATE agents SET {sets}, updated_at = now() WHERE id = :id"),
            {**fields, "id": str(agent_id)},
        )
        if level_codes is not None:
            changes["levels"] = await _write_agent_levels(conn, ctx, agent_id, level_codes)
    await audit(
        "agent.updated", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="agent", target_id=str(agent_id),
        detail={"name": existing["name"], "changes": changes},
    )
    return {"ok": True}


@router.post("/{agent_id}/run", status_code=202)
async def start_run(agent_id: UUIDv, body: RunBody,
                    ctx: AuthContext = Depends(require("agent.run"))):
    async with get_engine().connect() as conn:
        agent_row = (
            await conn.execute(
                text(_AGENT_SELECT + "WHERE a.id = :id"), {"id": str(agent_id)})
        ).mappings().first()
        running = (
            await conn.execute(
                text("SELECT 1 FROM agent_runs WHERE invoked_by = :u "
                     "AND status = 'running' LIMIT 1"),
                {"u": str(ctx.user["id"])},
            )
        ).first()
    if agent_row is None or not agent_row["enabled"]:
        raise HTTPException(status_code=404, detail="agent not found")
    if running:
        raise HTTPException(status_code=409, detail="a run is already in progress")

    # Enforcement point 2 (WP-AC3a, γ): the run's levels = the agent's set ∩
    # the invoker's set (AC0 §3.2; replaces the min() two-point rule). The
    # lowest level is in both. `effective` is the run's most sensitive level,
    # for display and the brief's fail-safe level.
    invoker_levels = await effective_levels(ctx.user["id"])
    invoker = invoker_levels.top
    async with get_engine().connect() as conn:
        agent_lv = await levels_for_agent(conn, agent_id)
    run_levels = agent_lv.intersect(invoker_levels)
    effective = await classification_for_rank(run_levels.top["rank"])
    bounds = resolve_bounds(agent_row["bounds"])

    # WP-C4 (C4-α): effective compartment coverage = agent grants ∩ invoker
    # coverage, resolved LIVE per run from the same Postgres authority as C1
    # retrieval — empty on either side ⇒ empty intersection ⇒ no
    # compartmented docs (D7 tightens, never lends). Resolved once here
    # (mirroring the clearance enforcement point above) and handed to the
    # core loop for every retrieval in this run; the NEXT run re-resolves,
    # so revocation of either side's membership is live next-run.
    agent_comps = await agent_compartment_set(agent_id)
    invoker_comps = await user_compartment_set(ctx.user["id"])
    compartments = agent_comps & invoker_comps

    # Model: the agent's tag if set, else the invoker's catalog default —
    # ALWAYS validated against the INVOKER's visibility (WP1a-4 rule).
    models = await visible_models(ctx.user["id"])
    model = None
    if agent_row["model_tag"]:
        model = next((m for m in models if m["tag"] == agent_row["model_tag"]), None)
        if model is None:
            await audit(
                "agent.run.refused", actor_user_id=ctx.user["id"], ip=ctx.ip,
                user_agent=ctx.user_agent, success=False,
                target_type="agent", target_id=str(agent_id),
                detail={"reason": "agent model not visible to invoker",
                        "model_tag": agent_row["model_tag"]},
            )
            raise HTTPException(status_code=403, detail="agent model not permitted")
    else:
        model = next((m for m in models if m["is_default"]),
                     models[0] if models else None)
        if model is None:
            raise HTTPException(status_code=503, detail="no model available")

    async with get_engine().begin() as conn:
        run_row = (
            await conn.execute(
                text(
                    "INSERT INTO agent_runs (agent_id, invoked_by, "
                    "effective_clearance_id, effective_level_ids, question) "
                    "VALUES (CAST(:a AS uuid), CAST(:u AS uuid), "
                    "CAST(:c AS uuid), CAST(:lv AS uuid[]), :q) RETURNING id"
                ),
                {"a": str(agent_id), "u": str(ctx.user["id"]),
                 "c": str(effective["id"]), "lv": run_levels.ids,
                 "q": body.question},
            )
        ).first()
    run_id = str(run_row[0])
    await audit(
        "agent.run.started", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="agent_run", target_id=run_id,
        detail={
            "agent": agent_row["name"], "agent_id": str(agent_id),
            "question_hash": hashlib.sha256(body.question.encode()).hexdigest(),
            "agent_ceiling": agent_row["clearance_code"],
            "invoker_clearance": invoker["code"],
            "effective_clearance": effective["code"],
            # WP-AC3a (γ): each side's set and the intersection the run uses.
            "agent_levels": sorted(agent_lv.codes),
            "invoker_levels": sorted(invoker_levels.codes),
            "effective_levels": sorted(run_levels.codes),
            "clearance_capped_by": (
                "equal" if agent_lv.codes == invoker_levels.codes
                else "agent_ceiling" if run_levels.codes == agent_lv.codes
                else "invoker" if run_levels.codes == invoker_levels.codes
                else "both"),
            "model": model["tag"], "bounds": bounds,
            # WP-C4: the run's effective compartment set (intersected ids)
            # plus each side's count — the log proves the AND, not a union.
            "compartments": labels_only(compartments),
            "compartments_agent_count": len(agent_comps),
            "compartments_invoker_count": len(labels_only(invoker_comps)),
        },
    )
    task = asyncio.create_task(run_agent(
        run_id, body.question, effective, bounds, model, ctx.user["id"],
        compartments=compartments, levels=run_levels,
        agent_name=agent_row["name"],
        invoker_label=(f"{ctx.user['display_name']} ({ctx.user['username']})"
                       if ctx.user.get("display_name")
                       and ctx.user["display_name"] != ctx.user["username"]
                       else ctx.user["username"])))
    _tasks[run_id] = task
    task.add_done_callback(lambda _t, rid=run_id: _tasks.pop(rid, None))
    return {"run_id": run_id,
            "effective_clearance": {"code": effective["code"],
                                    "rank": effective["rank"],
                                    "display_label": effective.get("display_label")}}


@router.post("/runs/{run_id}/cancel")
async def cancel_run(run_id: UUIDv,
                     ctx: AuthContext = Depends(require_any("agent.run",
                                                            "agent.create"))):
    """PRM-02: stop a run in progress. Allowed for the run's owner (who
    holds agent.run) or an agent manager (agent.create). Anyone else gets the
    same 404 as a missing run (no oracle). Idempotent: cancelling a run that
    already ended changes nothing and says so. Audited either way."""
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT invoked_by, status FROM agent_runs WHERE id = :id"),
                {"id": str(run_id)},
            )
        ).mappings().first()
    perms = ctx.permissions or set()
    is_owner = row is not None and str(row["invoked_by"]) == str(ctx.user["id"])
    if row is None or not ((is_owner and "agent.run" in perms)
                           or "agent.create" in perms):
        raise HTTPException(status_code=404, detail="run not found")

    rid = str(run_id)
    # Stop the work first, then close the row only if it is still running:
    # a run that finished in the meantime keeps its real outcome.
    # (CancelledError is not an Exception, so run_agent's failure handler
    # does not fire and write its own 'failed' row over this one.)
    task = _tasks.get(rid)
    if task is not None and not task.done():
        task.cancel()
        await asyncio.wait({task}, timeout=5)
    async with get_engine().begin() as conn:
        closed = (
            await conn.execute(
                text("UPDATE agent_runs SET status = 'failed', error = :e, "
                     "finished_at = now() "
                     "WHERE id = :id AND status = 'running' RETURNING id"),
                {"e": CANCELLED_ERROR, "id": rid},
            )
        ).first()
        status = (
            await conn.execute(
                text("SELECT status FROM agent_runs WHERE id = :id"), {"id": rid})
        ).scalar_one()
    await audit(
        "agent.run.cancelled", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="agent_run", target_id=rid,
        detail={"by": "owner" if is_owner else "agent_manager",
                "changed": closed is not None, "status": status},
    )
    return {"ok": True, "cancelled": closed is not None, "status": status}


@router.get("/runs")
async def list_runs(ctx: AuthContext = Depends(require("agent.run"))):
    """WP-B3: the caller's OWN run history — metadata ONLY. Findings and
    HTML are never in the list shape; the single-run and brief routes do
    the per-fetch clearance re-check when content is requested."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT r.id, r.question, r.status, r.started_at, "
                    "r.finished_at, a.name AS agent_name, "
                    "c.code AS effective_code, c.rank AS effective_rank, "
                    "c.display_label AS effective_label, "
                    "bc.code AS brief_classification, "
                    "bc.rank AS brief_rank, bc.display_label AS brief_label, "
                    "r.error, "
                    "b.html IS NOT NULL AS has_brief "
                    "FROM agent_runs r "
                    "JOIN agents a ON a.id = r.agent_id "
                    "JOIN classifications c ON c.id = r.effective_clearance_id "
                    "LEFT JOIN agent_run_briefs b ON b.run_id = r.id "
                    "LEFT JOIN classifications bc ON bc.id = b.classification_id "
                    "WHERE r.invoked_by = CAST(:u AS uuid) "
                    "ORDER BY r.started_at DESC LIMIT 50"
                ),
                {"u": str(ctx.user["id"])},
            )
        ).mappings().all()
    return {"runs": [
        {
            "id": str(r["id"]), "question": r["question"],
            "status": r["status"], "agent_name": r["agent_name"],
            "effective_clearance": {"code": r["effective_code"],
                                    "rank": r["effective_rank"],
                                    "display_label": r["effective_label"]},
            "brief_classification": r["brief_classification"],
            # PRM-17: the chip is coloured by the BRIEF's own level.
            "brief_rank": r["brief_rank"],
            "brief_label": r["brief_label"],
            # PRM-11: a failed run's reason, readable after the fact.
            "error": r["error"],
            "has_brief": bool(r["has_brief"]),
            "started_at": r["started_at"].isoformat(),
            "finished_at": (r["finished_at"].isoformat()
                            if r["finished_at"] else None),
        }
        for r in rows
    ]}


@router.get("/runs/{run_id}")
async def get_run(run_id: UUIDv,
                  ctx: AuthContext = Depends(require("agent.run"))):
    """Run status + findings. Owner-scoped in Phase B (404 otherwise — the
    no-oracle idiom); the B2 brief download additionally re-checks the
    caller's clearance against the brief's classification on EVERY fetch."""
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT r.id, r.agent_id, r.question, r.plan, r.status, "
                    "r.sub_questions_used, r.retrievals_used, r.bounds_hit, "
                    "r.error, r.started_at, r.finished_at, r.invoked_by, "
                    "c.code AS effective_code, c.rank AS effective_rank, "
                    "c.display_label AS effective_label, "
                    "b.findings, b.html IS NOT NULL AS has_brief, "
                    "bc.code AS brief_classification, "
                    "bc.rank AS brief_rank, b.classification_id AS brief_cls_id, "
                    "b.level_ids AS brief_level_ids "
                    "FROM agent_runs r "
                    "JOIN classifications c ON c.id = r.effective_clearance_id "
                    "LEFT JOIN agent_run_briefs b ON b.run_id = r.id "
                    "LEFT JOIN classifications bc ON bc.id = b.classification_id "
                    "WHERE r.id = :id"
                ),
                {"id": str(run_id)},
            )
        ).mappings().first()
    if row is None or str(row["invoked_by"]) != str(ctx.user["id"]):
        raise HTTPException(status_code=404, detail="run not found")
    # The brief is a CLASSIFIED ARTIFACT (locked Q3): its content — the
    # findings included — is re-checked against the caller's CURRENT
    # clearance on every fetch. A caller demoted since the run keeps the
    # run's metadata but not its content.
    caller_levels = await effective_levels(ctx.user["id"])
    withheld = (row["brief_rank"] is not None
                and not caller_levels.holds_all_ids(_brief_ids(row)))
    # WP-AC5a (AC4 O-1, A-10): and withheld when any source the brief cites
    # is now hidden from the caller (a label no longer held, a restricted
    # case the caller is not in) — the same hidden set every list uses.
    if not withheld and await _cites_hidden(row["findings"], ctx.user["id"]):
        withheld = True
    return {
        "id": str(row["id"]), "agent_id": str(row["agent_id"]),
        "question": row["question"], "plan": row["plan"],
        "status": row["status"],
        "sub_questions_used": row["sub_questions_used"],
        "retrievals_used": row["retrievals_used"],
        "bounds_hit": row["bounds_hit"], "error": row["error"],
        "effective_clearance": {"code": row["effective_code"],
                                "rank": row["effective_rank"],
                                "display_label": row["effective_label"]},
        "brief_classification": row["brief_classification"],
        "has_brief": bool(row["has_brief"]),
        "findings": None if withheld else row["findings"],
        "findings_withheld": withheld,
        "started_at": row["started_at"].isoformat(),
        "finished_at": row["finished_at"].isoformat() if row["finished_at"] else None,
    }


def _cited_sources(findings) -> list[str]:
    """Every source a stored brief lists (its source registry, which is what
    the HTML's source list renders), plus each finding's own sources."""
    if isinstance(findings, str):
        try:
            findings = json.loads(findings)
        except ValueError:
            return []
    if not isinstance(findings, dict):
        return []
    names: set[str] = set()
    for s in findings.get("sources") or []:
        if isinstance(s, dict) and s.get("source"):
            names.add(str(s["source"]))
    for f in findings.get("findings") or []:
        for s in (f.get("sources") or []) if isinstance(f, dict) else []:
            if isinstance(s, dict) and s.get("source"):
                names.add(str(s["source"]))
    return sorted(names)


async def _cites_hidden(findings, user_id) -> bool:
    """WP-AC5a: does the brief cite a source now hidden from this user?"""
    names = _cited_sources(findings)
    if not names:
        return False
    allowed = await user_compartment_set(user_id)
    async with get_engine().connect() as conn:
        hidden = await hidden_document_names(conn, allowed)
    return any(name_hidden(n, hidden) for n in names)


def _brief_ids(row) -> list[str]:
    """WP-AC3a (δ): every level the brief cites; a reader must hold all.
    A pre-AC3 brief has no level_ids and reads through its one level."""
    if row["brief_level_ids"]:
        return [str(i) for i in row["brief_level_ids"]]
    return [str(row["brief_cls_id"])] if row["brief_cls_id"] else []


@router.get("/runs/{run_id}/brief")
async def download_brief(run_id: UUIDv,
                         ctx: AuthContext = Depends(require("agent.run"))):
    """The stored brief, as its self-contained HTML file. Locked Q3: a brief
    is a classified artifact — owner-scoped AND clearance re-checked on
    EVERY fetch. A caller below the brief's classification gets the same
    404 as a nonexistent run (no oracle), audited as a refusal."""
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT r.invoked_by, b.html, b.findings, "
                    "bc.code AS brief_code, bc.rank AS brief_rank, "
                    "b.classification_id AS brief_cls_id, "
                    "b.level_ids AS brief_level_ids "
                    "FROM agent_runs r "
                    "LEFT JOIN agent_run_briefs b ON b.run_id = r.id "
                    "LEFT JOIN classifications bc ON bc.id = b.classification_id "
                    "WHERE r.id = :id"
                ),
                {"id": str(run_id)},
            )
        ).mappings().first()
    if row is None or str(row["invoked_by"]) != str(ctx.user["id"]):
        raise HTTPException(status_code=404, detail="run not found")
    # Clearance first (the WP1a-3 download discipline): refused before the
    # artifact's existence is considered.
    caller_levels = await effective_levels(ctx.user["id"])
    caller = caller_levels.top
    if row["brief_rank"] is not None and not caller_levels.holds_all_ids(_brief_ids(row)):
        await audit(
            "agent.brief.download", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="agent_run", target_id=str(run_id),
            detail={"reason": "below brief classification",
                    "brief_classification": row["brief_code"],
                    "clearance": caller["code"]},
        )
        raise HTTPException(status_code=404, detail="run not found")
    # WP-AC5a (AC4 O-1, A-10): a brief citing a source now hidden from the
    # caller (labels or restricted cases) is the same 404, audited.
    if await _cites_hidden(row["findings"], ctx.user["id"]):
        await audit(
            "agent.brief.download", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="agent_run", target_id=str(run_id),
            detail={"reason": "cites a hidden source",
                    "brief_classification": row["brief_code"]},
        )
        raise HTTPException(status_code=404, detail="run not found")
    if not row["html"]:
        raise HTTPException(status_code=404, detail="brief not available")
    await audit(
        "agent.brief.download", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="agent_run",
        target_id=str(run_id),
        detail={"brief_classification": row["brief_code"],
                "clearance": caller["code"]},
    )
    return HTMLResponse(
        content=row["html"],
        headers={"Content-Disposition":
                 f'attachment; filename="kuloko-brief-{run_id}.html"'})

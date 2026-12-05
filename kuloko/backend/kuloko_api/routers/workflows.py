"""WP-W1 — /api/workflows: workflow DEFINITION authoring. No execution.

The builder UI (WorkflowBuilderScreen) authors a JSON node-graph; this
router persists it. Nothing here runs a node, schedules anything, or
touches the pipeline — Deploy is an honest 501 stub (W1-α) until the
execution-time security model exists.

Gate: agent.create — seeded since 0001 as "Build custom workflows in
Workflow Builder" (this screen); the wireframe stub activated for its
literal purpose. Every route requires it; every write is audited.

Scope: definitions are OWNER-SCOPED (list/get/update/delete see only
created_by = caller; anyone else's id answers 404, the no-oracle idiom).
Definitions embed compartment labels, so a shared library would be a
cross-author disclosure surface — that visibility model is designed with
the execution phase, not the spike.

WFL-11 (UI gap audit): delete is a SOFT delete (workflows.deleted_at, 0022)
and every save appends a workflow_versions row. ONE visibility predicate,
_LIVE, hides deleted rows from every live route; only the owner's
"recently deleted" list and restore see them. Versions are reached only
through the owner-scoped parent fetch, so they inherit its 404 idiom.

W1-γ (born security-aware): compartment references anywhere in the
definition are validated against the author's C2-β assignable set
(members' compartments, or all active for compartments.manage) — an
unassignable id refuses with the upload path's "compartment not found"
404, never confirming existence. Classification codes (workflow-level
and node-level) must exist and sit at or below the author's effective
clearance. The saved definition is exactly what a future engine inherits.
"""

import json
import re
from uuid import UUID as UUIDv

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..compartments import assignable_compartments
from ..db import get_engine
from ..deps import AuthContext
from ..rbac import effective_levels, require

router = APIRouter(prefix="/api/workflows", tags=["workflows"])

# The twelve palette node types — the wireframe's three groups, verbatim
# (screen 6). The server refuses definitions containing anything else so
# a stored definition is always renderable by the palette that made it.
NODE_TYPES = frozenset({
    # Triggers
    "manual", "schedule", "new_document", "webhook",
    # AI Actions
    "rag_query", "classify", "extract_fields", "generate_draft",
    # Control
    "human_checkpoint", "condition", "send_notification", "route_to_user",
})

# W1-γ: the node types whose configs carry data-scoping context. Only
# these may reference a compartment/classification; a trigger or plumbing
# node has no data scope to declare.
SCOPED_NODE_TYPES = frozenset({
    "rag_query", "classify", "send_notification", "route_to_user",
})

_NODE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MAX_NODES = 100
MAX_EDGES = 200


class WorkflowBody(BaseModel):
    name: str = Field(min_length=2, max_length=128)
    classification_code: str | None = Field(default=None, max_length=64)
    definition: dict
    # WFL-18: optional purpose text, shown in the library.
    description: str | None = Field(default=None, max_length=2000)


def _validate_shape(definition: dict) -> tuple[list[dict], list[dict]]:
    """Structural validation: {nodes:[{id,type,label,x,y,config}],
    edges:[{from,to,label?}]} — ids unique, types known, edges reference
    existing nodes. Refusals are 422 (malformed request, not authz)."""
    def bad(reason: str):
        raise HTTPException(status_code=422, detail=f"invalid definition: {reason}")

    if not isinstance(definition, dict):
        bad("must be an object")
    nodes = definition.get("nodes", [])
    edges = definition.get("edges", [])
    if not isinstance(nodes, list) or not isinstance(edges, list):
        bad("nodes and edges must be lists")
    if len(nodes) > MAX_NODES or len(edges) > MAX_EDGES:
        bad("too large")
    seen: set[str] = set()
    for n in nodes:
        if not isinstance(n, dict):
            bad("node must be an object")
        nid = n.get("id")
        if not isinstance(nid, str) or not _NODE_ID_RE.match(nid):
            bad("node id missing/malformed")
        if nid in seen:
            bad(f"duplicate node id '{nid}'")
        seen.add(nid)
        if n.get("type") not in NODE_TYPES:
            bad(f"unknown node type '{n.get('type')}'")
        if not isinstance(n.get("config", {}), dict):
            bad("node config must be an object")
        for coord in ("x", "y"):
            if not isinstance(n.get(coord, 0), (int, float)):
                bad(f"node {coord} must be a number")
    for e in edges:
        if not isinstance(e, dict):
            bad("edge must be an object")
        if e.get("from") not in seen or e.get("to") not in seen:
            bad("edge references a missing node")
    return nodes, edges


async def _resolve_classification(ctx: AuthContext, code: str | None,
                                  wf_name: str) -> dict:
    """The upload-gate D3 rule, authoring flavour: default = the author's
    ceiling; above the ceiling never (you cannot author an artifact you
    could not read). Below-ceiling is allowed WITHOUT downgrade here —
    a workflow is authored content like a prompt body, not a document
    being declassified."""
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT id, code, rank, display_label FROM classifications")
            )
        ).mappings().all()
    by_code = {r["code"]: dict(r) for r in rows}
    if code is None:
        chosen = by_code.get(clearance["code"])
        if chosen is None:
            raise HTTPException(status_code=500, detail="ladder misconfigured")
        return chosen
    chosen = by_code.get(code)
    # WP-AC3a: any HELD level (workflows keep the no-downgrade rule).
    if chosen is None or not levels.holds_code(chosen["code"]):
        # One refusal for unknown AND above-ceiling: no ladder oracle.
        await audit(
            "workflow.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="workflow", target_id=wf_name,
            detail={"reason": "classification not available",
                    "requested_classification": code},
        )
        raise HTTPException(status_code=422,
                            detail="classification not available")
    return chosen


async def _validate_scoping(ctx: AuthContext, nodes: list[dict],
                            author_rank: int, wf_name: str) -> None:
    """W1-γ: every compartment id referenced in a node config must be in
    the author's C2-β assignable set (refusal indistinguishable from
    not-exists — the upload idiom); node classification codes must exist
    and sit at or below the author's clearance. The stored context is
    normalised: compartment -> {id,key,label} snapshot at save time."""
    manager = "compartments.manage" in (ctx.permissions or set())
    author_levels = await effective_levels(ctx.user["id"])
    async with get_engine().connect() as conn:
        assignable = {r["id"]: r for r in await assignable_compartments(
            conn, ctx.user["id"], manager)}
        ladder = {
            r["code"]: dict(r) for r in (await conn.execute(
                text("SELECT code, rank FROM classifications"))).mappings()
        }

    async def deny(reason: str, detail_extra: dict, status: int):
        await audit(
            "workflow.denied", actor_user_id=ctx.user["id"], ip=ctx.ip,
            user_agent=ctx.user_agent, success=False,
            target_type="workflow", target_id=wf_name,
            detail={"reason": reason, **detail_extra},
        )
        raise HTTPException(status_code=status, detail=reason)

    for n in nodes:
        config = n.get("config", {})
        # WP-AC4a: a node may carry several labels (`label_ids`).
        label_ids = [str(i) for i in (config.get("label_ids") or [])]
        cls = config.get("classification_code")
        if (label_ids or cls is not None) \
                and n["type"] not in SCOPED_NODE_TYPES:
            await deny("node type carries no data scope",
                       {"node_type": n["type"]}, 422)
        if label_ids:
            snap = []
            for lid in label_ids:
                chosen = assignable.get(lid)
                if chosen is None:
                    # No-oracle: guessed/unassignable ids look like not-exists.
                    await deny("compartment not found", {"label_id": lid}, 404)
                snap.append({"id": chosen["id"], "key": chosen["key"],
                             "label": chosen["label"]})
            # Snapshot the labels the author saw; the picker showed them, so
            # they are not new information to them (C2-β/C5.1-α reasoning).
            config["labels"] = snap
        if cls is not None:
            rung = ladder.get(cls)
            # WP-AC3b: the step's level must be one the AUTHOR holds (tags:
            # sitting below the workflow's level no longer implies that), and
            # not above the workflow's own level.
            if (rung is None or not author_levels.holds_code(rung["code"])
                    or rung["rank"] > author_rank):  # level-order: a step vs its own workflow, not access
                await deny("classification not available",
                           {"requested_classification": cls}, 422)


def _record(row: dict) -> dict:
    d = dict(row)
    return {
        "id": str(d["id"]), "name": d["name"], "status": d["status"],
        "description": d.get("description"),
        "definition": d["definition"],
        "classification": {"code": d["code"], "rank": d["rank"],
                           "display_label": d["display_label"]},
        "created_at": d["created_at"].isoformat(),
        "updated_at": d["updated_at"].isoformat(),
    }


_SELECT = (
    "SELECT w.id, w.name, w.status, w.description, w.definition, "
    "w.created_at, w.updated_at, w.deleted_at, "
    "c.code, c.rank, c.display_label "
    "FROM workflows w JOIN classifications c ON c.id = w.classification_id "
)

# WFL-11: THE visibility predicate. Every live route filters on it; only the
# owner's recently-deleted list and restore use its negation (_DELETED).
_LIVE = "w.deleted_at IS NULL"
_DELETED = "w.deleted_at IS NOT NULL"


async def _get_owned_or_404(workflow_id: UUIDv, ctx: AuthContext,
                            visibility: str = _LIVE) -> dict:
    """Owner-scoped fetch: someone else's workflow id answers exactly like
    a nonexistent one (the agent-runs per-invoker no-oracle idiom). A
    soft-deleted workflow is likewise "not found" on every live route."""
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(_SELECT + "WHERE w.id = :id AND w.created_by = :uid "
                     f"AND {visibility}"),
                {"id": str(workflow_id), "uid": str(ctx.user["id"])},
            )
        ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="workflow not found")
    return dict(row)


async def _append_version(conn, workflow_id: str, body: "WorkflowBody",
                          definition: dict, classification_id,
                          user_id) -> int:
    """WFL-11: one append-only row per save, numbered per workflow."""
    row = (
        await conn.execute(
            text(
                "INSERT INTO workflow_versions "
                "(workflow_id, version, name, description, definition, "
                " classification_id, created_by) "
                "SELECT :wid, COALESCE(MAX(version), 0) + 1, :n, :desc, "
                "CAST(:d AS jsonb), :cid, :uid "
                "FROM workflow_versions WHERE workflow_id = :wid "
                "RETURNING version"
            ),
            {"wid": workflow_id, "n": body.name, "desc": body.description,
             "d": json.dumps(definition), "cid": str(classification_id),
             "uid": str(user_id)},
        )
    ).first()
    return int(row[0])


def _summary(r) -> dict:
    rec = _record(dict(r))
    # The library list needs shape, not the full graph.
    rec["node_count"] = len((r["definition"] or {}).get("nodes", []))
    del rec["definition"]
    return rec


@router.get("")
async def list_workflows(ctx: AuthContext = Depends(require("agent.create"))):
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(_SELECT + f"WHERE w.created_by = :uid AND {_LIVE} "
                     "ORDER BY w.updated_at DESC"),
                {"uid": str(ctx.user["id"])},
            )
        ).mappings().all()
    return {"workflows": [_summary(r) for r in rows]}


@router.get("/deleted")
async def list_deleted_workflows(
        ctx: AuthContext = Depends(require("agent.create"))):
    """WFL-11: the owner's "Recently deleted" list — their own rows only."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(_SELECT + f"WHERE w.created_by = :uid AND {_DELETED} "
                     "ORDER BY w.deleted_at DESC"),
                {"uid": str(ctx.user["id"])},
            )
        ).mappings().all()
    out = []
    for r in rows:
        rec = _summary(r)
        rec["deleted_at"] = r["deleted_at"].isoformat()
        out.append(rec)
    return {"workflows": out}


@router.post("", status_code=201)
async def create_workflow(body: WorkflowBody,
                          ctx: AuthContext = Depends(require("agent.create"))):
    nodes, edges = _validate_shape(body.definition)
    chosen = await _resolve_classification(ctx, body.classification_code,
                                           body.name)
    await _validate_scoping(ctx, nodes, chosen["rank"], body.name)
    async with get_engine().begin() as conn:
        row = (
            await conn.execute(
                text(
                    "INSERT INTO workflows "
                    "(name, description, definition, classification_id, "
                    " created_by) "
                    "VALUES (:n, :desc, CAST(:d AS jsonb), :cid, :uid) "
                    "RETURNING id"
                ),
                {"n": body.name, "desc": body.description,
                 "d": json.dumps({"nodes": nodes, "edges": edges}),
                 "cid": str(chosen["id"]), "uid": str(ctx.user["id"])},
            )
        ).first()
        workflow_id = str(row[0])
        await _append_version(conn, workflow_id, body,
                              {"nodes": nodes, "edges": edges},
                              chosen["id"], ctx.user["id"])
    await audit(
        "workflow.created", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="workflow",
        target_id=workflow_id,
        detail={"name": body.name, "classification": chosen["code"],
                "nodes": len(nodes), "edges": len(edges)},
    )
    return {"id": workflow_id, "status": "draft"}


@router.get("/{workflow_id}")
async def get_workflow(workflow_id: UUIDv,
                       ctx: AuthContext = Depends(require("agent.create"))):
    return {"workflow": _record(await _get_owned_or_404(workflow_id, ctx))}


@router.put("/{workflow_id}")
async def update_workflow(workflow_id: UUIDv, body: WorkflowBody,
                          ctx: AuthContext = Depends(require("agent.create"))):
    existing = await _get_owned_or_404(workflow_id, ctx)
    nodes, edges = _validate_shape(body.definition)
    chosen = await _resolve_classification(ctx, body.classification_code,
                                           body.name)
    await _validate_scoping(ctx, nodes, chosen["rank"], body.name)
    async with get_engine().begin() as conn:
        await conn.execute(
            text(
                "UPDATE workflows SET name = :n, description = :desc, "
                "definition = CAST(:d AS jsonb), classification_id = :cid, "
                "updated_at = now() "
                "WHERE id = :id AND created_by = :uid AND deleted_at IS NULL"
            ),
            {"n": body.name, "desc": body.description,
             "d": json.dumps({"nodes": nodes, "edges": edges}),
             "cid": str(chosen["id"]), "id": str(workflow_id),
             "uid": str(ctx.user["id"])},
        )
        version = await _append_version(conn, str(workflow_id), body,
                                        {"nodes": nodes, "edges": edges},
                                        chosen["id"], ctx.user["id"])
    await audit(
        "workflow.updated", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="workflow",
        target_id=str(workflow_id),
        detail={"name": body.name, "previous_name": existing["name"],
                "classification": chosen["code"], "version": version,
                "nodes": len(nodes), "edges": len(edges)},
    )
    return {"status": "ok", "version": version}


@router.delete("/{workflow_id}")
async def delete_workflow(workflow_id: UUIDv,
                          ctx: AuthContext = Depends(require("agent.create"))):
    existing = await _get_owned_or_404(workflow_id, ctx)
    # WFL-11: soft delete — the row and its versions stay; restore undoes it.
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE workflows SET deleted_at = now() "
                 "WHERE id = :id AND created_by = :uid "
                 "AND deleted_at IS NULL"),
            {"id": str(workflow_id), "uid": str(ctx.user["id"])},
        )
    await audit(
        "workflow.deleted", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="workflow",
        target_id=str(workflow_id),
        detail={"name": existing["name"], "soft": True},
    )
    return {"status": "ok"}


@router.post("/{workflow_id}/restore")
async def restore_workflow(workflow_id: UUIDv,
                           ctx: AuthContext = Depends(require("agent.create"))):
    """WFL-11: undo a soft delete. Owner-scoped like every other route; a
    live, foreign or unknown id answers the same 404."""
    existing = await _get_owned_or_404(workflow_id, ctx, _DELETED)
    async with get_engine().begin() as conn:
        await conn.execute(
            text("UPDATE workflows SET deleted_at = NULL, updated_at = now() "
                 "WHERE id = :id AND created_by = :uid"),
            {"id": str(workflow_id), "uid": str(ctx.user["id"])},
        )
    await audit(
        "workflow.restored", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, target_type="workflow",
        target_id=str(workflow_id), detail={"name": existing["name"]},
    )
    return {"status": "ok"}


@router.get("/{workflow_id}/versions")
async def list_workflow_versions(
        workflow_id: UUIDv,
        ctx: AuthContext = Depends(require("agent.create"))):
    """WFL-11: the saves of one live workflow, newest first. Reached only
    through the owner-scoped parent fetch."""
    await _get_owned_or_404(workflow_id, ctx)
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT v.version, v.name, v.definition, v.created_at, "
                    "c.code, c.rank, c.display_label "
                    "FROM workflow_versions v "
                    "JOIN classifications c ON c.id = v.classification_id "
                    "WHERE v.workflow_id = :id ORDER BY v.version DESC"
                ),
                {"id": str(workflow_id)},
            )
        ).mappings().all()
    return {"versions": [
        {"version": r["version"], "name": r["name"],
         "node_count": len((r["definition"] or {}).get("nodes", [])),
         "classification": {"code": r["code"], "rank": r["rank"],
                            "display_label": r["display_label"]},
         "created_at": r["created_at"].isoformat()}
        for r in rows
    ]}


@router.get("/{workflow_id}/versions/{version}")
async def get_workflow_version(
        workflow_id: UUIDv, version: int,
        ctx: AuthContext = Depends(require("agent.create"))):
    """WFL-11: one saved version's full definition, for loading back into
    the canvas. It becomes current only when the author saves it again —
    which re-runs every W1-γ check against their access today."""
    await _get_owned_or_404(workflow_id, ctx)
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT v.version, v.name, v.description, v.definition, "
                    "v.created_at, c.code, c.rank, c.display_label "
                    "FROM workflow_versions v "
                    "JOIN classifications c ON c.id = v.classification_id "
                    "WHERE v.workflow_id = :id AND v.version = :v"
                ),
                {"id": str(workflow_id), "v": version},
            )
        ).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="workflow not found")
    return {"version": {
        "version": row["version"], "name": row["name"],
        "description": row["description"], "definition": row["definition"],
        "classification": {"code": row["code"], "rank": row["rank"],
                           "display_label": row["display_label"]},
        "created_at": row["created_at"].isoformat()}}


@router.post("/{workflow_id}/deploy", status_code=501)
async def deploy_workflow(workflow_id: UUIDv,
                          ctx: AuthContext = Depends(require("agent.create"))):
    """W1-α: the HONEST stub. Deploy exists as a surface so its absence
    is never a silent no-op — but it refuses loudly, changes no state,
    and audits the attempt. It gains a body only when the execution-time
    security model (clearance + compartments + C4 intersection at run
    time) is designed and built."""
    existing = await _get_owned_or_404(workflow_id, ctx)
    await audit(
        "workflow.deploy.refused", actor_user_id=ctx.user["id"], ip=ctx.ip,
        user_agent=ctx.user_agent, success=False, target_type="workflow",
        target_id=str(workflow_id),
        detail={"name": existing["name"],
                "reason": "execution not yet available"},
    )
    return {"detail": "workflow execution is not yet available"}

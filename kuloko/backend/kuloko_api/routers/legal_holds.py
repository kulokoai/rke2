"""WP-C6 (C6-delta/epsilon, §3a) — legal/evidentiary hold apply/release,
compartment-bulk sweep, and provenance surfacing.

documents.legalhold is a RECORDS-OFFICER function, orthogonal to
compartments.manage and to clearance — the same "managing != membership"
precedent compartments.manage already established (a compartments.manage
holder administers a compartment without being a covering member; a
documents.legalhold holder administers retention without needing the
clearance or compartment coverage to read the artifact's content). Every
route here is existence-checked only, never clearance/coverage-gated —
applying or releasing a hold reveals nothing about content, only that a
named artifact exists, and the holder already knows that (they typed the
name or picked it from a list their OWN admin surface gave them).

The enforcement consumer — documents.purge refusing a held document — lives
in routers/purge.py (C6-epsilon), reusing current_hold() from
kuloko_api.legal_holds. Nothing here touches retrieval, coverage, or
classification.
"""

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..audit import audit
from ..compartments import (covered, document_tags, source_tag_names,
                           user_compartment_set, visible_names)
from ..db import get_engine
from ..deps import AuthContext
from ..governance import parent_of
from ..legal_holds import apply_hold, current_hold, hold_history, release_hold
from ..rbac import effective_levels, require
from ..access import member_case_ids, restricted_cases_of
from .documents import _document_exists

router = APIRouter(prefix="/api", tags=["legal-holds"])


async def _hold_target_or_404(name: str, ctx: AuthContext) -> None:
    """The per-document hold gate: existence (C6-β, unchanged for everything
    else) and — WP-AC5a, Q-16 / AC0 §4 row 20 — for a document in a
    restricted case, only that case's owner or a custodian. Anyone else gets
    exactly the 404 a nonexistent document gets. Both lookups always run, so
    the missing and the case-refused paths do the same work."""
    exists = await _document_exists(name)
    async with get_engine().connect() as conn:
        cases = await restricted_cases_of(conn, name)
    if cases and "cases.custodian" not in (ctx.permissions or set()):
        uid = str(ctx.user["id"])
        if not all(str(c["owner_user_id"]) == uid for c in cases):
            exists = False
    if not exists:
        raise HTTPException(status_code=404, detail="document not found")


class HoldBody(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)


class ReleaseBody(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)


def _hold_public(hold: dict | None) -> dict | None:
    if hold is None:
        return None
    return {"reason": hold["reason"],
            "applied_by": str(hold["applied_by"]) if hold["applied_by"] else None,
            "applied_at": hold["applied_at"].isoformat()}


def _history_public(rows: list[dict]) -> list[dict]:
    return [
        {"event": r["event"], "reason": r["reason"],
         "actor": str(r["actor_user_id"]) if r["actor_user_id"] else None,
         "occurred_at": r["occurred_at"].isoformat()}
        for r in rows
    ]


async def _identity_names(conn, ids) -> dict[str, str]:
    """user id -> "Display Name (username)" (or the username alone), for
    the ids given. Deactivated users keep their stored identity."""
    wanted = sorted({str(i) for i in ids if i})
    if not wanted:
        return {}
    rows = (
        await conn.execute(
            text("SELECT id, username, display_name FROM users "
                 "WHERE id = ANY(CAST(:ids AS uuid[]))"),
            {"ids": wanted},
        )
    ).mappings().all()
    out = {}
    for r in rows:
        dn, un = r["display_name"], r["username"]
        out[str(r["id"])] = f"{dn} ({un})" if dn and un and dn != un else (dn or un)
    return out


# ── Document holds ───────────────────────────────────────────────────────


@router.get("/documents/{filename}/hold")
async def get_document_hold(
    filename: str, ctx: AuthContext = Depends(require("documents.legalhold")),
):
    name = parent_of(Path(filename).name)
    await _hold_target_or_404(name, ctx)
    async with get_engine().connect() as conn:
        hold = await current_hold(conn, "document", name)
        history = await hold_history(conn, "document", name)
        # DOC-09: who applied / released, as a name a records officer can
        # read. Additive keys beside the existing id fields (unchanged).
        names = await _identity_names(
            conn, [hold["applied_by"] if hold else None]
            + [r["actor_user_id"] for r in history])
    public_hold = _hold_public(hold)
    if public_hold is not None:
        public_hold["applied_by_name"] = names.get(public_hold["applied_by"])
    public_history = _history_public(history)
    for h in public_history:
        h["actor_name"] = names.get(h["actor"])
    return {"document_name": name, "held": hold is not None,
            "hold": public_hold, "history": public_history}


@router.post("/documents/{filename}/hold")
async def apply_document_hold(
    filename: str, body: HoldBody,
    ctx: AuthContext = Depends(require("documents.legalhold")),
):
    name = parent_of(Path(filename).name)
    await _hold_target_or_404(name, ctx)
    async with get_engine().begin() as conn:
        existing = await current_hold(conn, "document", name)
        if existing is not None:
            raise HTTPException(status_code=409, detail="already held")
        row = await apply_hold(conn, "document", name, body.reason,
                               ctx.user["id"])
    await audit(
        "document.legalhold.applied", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="document", target_id=name,
        detail={"filename": name, "reason": body.reason},
    )
    return {"document_name": name, "held": True,
            "applied_at": row["occurred_at"].isoformat()}


@router.post("/documents/{filename}/hold/release")
async def release_document_hold(
    filename: str, body: ReleaseBody,
    ctx: AuthContext = Depends(require("documents.legalhold")),
):
    name = parent_of(Path(filename).name)
    await _hold_target_or_404(name, ctx)
    async with get_engine().begin() as conn:
        existing = await current_hold(conn, "document", name)
        if existing is None:
            raise HTTPException(status_code=409, detail="not currently held")
        row = await release_hold(conn, "document", name, body.reason,
                                 ctx.user["id"])
    await audit(
        "document.legalhold.released", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="document", target_id=name,
        detail={"filename": name, "reason": body.reason},
    )
    return {"document_name": name, "held": False,
            "released_at": row["occurred_at"].isoformat()}


# ── Provenance surfacing (§3a.2) — data already captured, only surfaced ──


@router.get("/documents/{filename}/provenance")
async def document_provenance(
    filename: str, ctx: AuthContext = Depends(require("documents.govern")),
):
    """§3a.2: continuity of possession is demonstrable after withdrawal
    from service. The sha256 has been captured in the immutable audit_log
    on every ingest.upload since WP1a-3 — this surfaces it (and any purge
    history) rather than capturing anything new.

    WP-C6.2 (alpha): a THREE-BRANCH, STATE-AWARE gate — the fix to a brief
    defect in C6.1, not a build defect. C6.1 correctly closed an existence/
    classification oracle (findings #9a) by applying full coverage +
    clearance gating uniformly — but coverage comes from
    user_compartment_set, which filters c.active, and a compartment going
    DORMANT OR RETIRED (both introduced by C6) made provenance 404 to
    EVERYONE, permanently in the retired case. That defeats §3a.2 in
    exactly the scenario it exists for: a records officer attesting to
    chain of custody years after a case closes and its compartment retires.
    The rule this establishes, reused nowhere else by design (retrieval and
    display must still go dark — C3-alpha, untouched):

        live document   -> full coverage + clearance gating (C6.1, VERBATIM
                            — this branch is not weakened by one line)
        purged document -> documents.govern ALONE. Coverage/clearance are
                            not engaged: the document cannot be retrieved
                            (it is purged) and continuity of possession is
                            a requirement, not a nice-to-have (C6 Sec3a.2).
        never existed   -> 404, body BYTE-IDENTICAL to a live-but-refused
                            document, so the three states are indistin-
                            guishable from the outside except "purged"
                            (a deliberate, ratified residual disclosure —
                            see WP-C6.2_AttestationSurvivesDormancy_Kickoff.md
                            C6.2-alpha).

    "Purged" requires BOTH a successful ingest.upload row and a successful
    document.purge row for the same name (WP-C6.2 assumption 2) — the only
    code path that ever deletes document_classifications is purge.py, so
    this pair is an unspoofable discriminator: a never-existed name cannot
    acquire a document.purge row without an ingest.upload row first.

    A purge row is only dispositive if it is the MORE RECENT of the two: a
    name can be purged and later re-uploaded (same filename, fresh content),
    which is ordinary re-ingestion, not evidence of a purge that no longer
    applies. Comparing timestamps (rather than mere row existence) is what
    keeps that re-uploaded document on the LIVE branch, fully coverage- and
    clearance-gated, instead of leaking through the govern-alone branch on
    the strength of a purge event its current content was never subject to."""
    name = parent_of(Path(filename).name)
    async with get_engine().connect() as conn:
        upload = (
            await conn.execute(
                text(
                    "SELECT ts, detail->>'sha256' AS sha256, "
                    "detail->>'classification' AS classification "
                    "FROM audit_log WHERE action = 'ingest.upload' "
                    "AND target_id = :n AND success ORDER BY ts DESC LIMIT 1"
                ),
                {"n": name},
            )
        ).mappings().first()
        if upload is None:
            raise HTTPException(status_code=404, detail="document not found")

        purge = (
            await conn.execute(
                text(
                    "SELECT ts, detail->>'retained_under' AS retained_under, "
                    "detail->>'document_classification' AS classification "
                    "FROM audit_log WHERE action = 'document.purge' "
                    "AND target_id = :n AND success ORDER BY ts DESC LIMIT 1"
                ),
                {"n": name},
            )
        ).mappings().first()

        if purge is None or purge["ts"] < upload["ts"]:
            # LIVE branch — C6.1, unchanged. Coverage: the D3/D4 predicate,
            # read live (the compartment tag survives purge regardless, but
            # this branch only runs when there was no purge at all, OR the
            # purge is stale — superseded by a later re-upload of the same
            # name).
            classification_code = upload["classification"]
            tags = await document_tags(conn, source_tag_names(name))
            allowed = await user_compartment_set(ctx.user["id"])
            if not covered(name, tags, allowed):
                raise HTTPException(status_code=404, detail="document not found")

            # Clearance: below the document's classification -> the SAME
            # 404, byte-identical to the coverage refusal and to "no such
            # document" (uniform no-oracle — a distinguishable refusal IS
            # the oracle).
            levels = await effective_levels(ctx.user["id"])
            clearance = levels.top
            rank_row = (
                await conn.execute(
                    text("SELECT rank FROM classifications WHERE code = :c"),
                    {"c": classification_code},
                )
            ).first()
            doc_rank = rank_row[0] if rank_row is not None else 0
            if not levels.holds_rank(doc_rank):
                raise HTTPException(status_code=404, detail="document not found")
        else:
            # PURGED branch (WP-C6.2-alpha): documents.govern ALONE.
            # Coverage and clearance are deliberately NOT engaged here — the
            # document cannot be retrieved (it no longer exists to serve),
            # and gating attestation on a compartment's live/dormant/retired
            # state would defeat the exact records-continuity requirement
            # this endpoint exists for. Classification comes from the
            # purge audit row (document_classifications is gone by now).
            classification_code = purge["classification"]
            # WP-AC5a (AC0 §4 row 21): a purged RESTRICTED-CASE document's
            # provenance is for its case's members and custodians only —
            # anyone else gets the same 404 as a name that never existed.
            cases = await restricted_cases_of(conn, name)
            if cases and "cases.custodian" not in (ctx.permissions or set()):
                mine = await member_case_ids(conn, ctx.user["id"])
                if not all(str(c["id"]) in mine for c in cases):
                    raise HTTPException(status_code=404, detail="document not found")

    return {
        "document_name": name,
        "sha256": upload["sha256"],
        "uploaded_at": upload["ts"].isoformat(),
        "classification_at_upload": classification_code,
        "purged": purge is not None,
        "purged_at": purge["ts"].isoformat() if purge else None,
        "retained_under": purge["retained_under"] if purge else None,
    }


# ── Agent-brief holds (§3a: the derivative work — protect it too) ───────


async def _brief_run_or_404(conn, run_id) -> None:
    row = (
        await conn.execute(
            text("SELECT 1 FROM agent_run_briefs WHERE run_id = :id"),
            {"id": str(run_id)},
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=404, detail="brief not found")


@router.get("/agents/runs/{run_id}/hold")
async def get_brief_hold(
    run_id: str, ctx: AuthContext = Depends(require("documents.legalhold")),
):
    async with get_engine().connect() as conn:
        await _brief_run_or_404(conn, run_id)
        hold = await current_hold(conn, "agent_brief", str(run_id))
        history = await hold_history(conn, "agent_brief", str(run_id))
    return {"run_id": str(run_id), "held": hold is not None,
            "hold": _hold_public(hold), "history": _history_public(history)}


@router.post("/agents/runs/{run_id}/hold")
async def apply_brief_hold(
    run_id: str, body: HoldBody,
    ctx: AuthContext = Depends(require("documents.legalhold")),
):
    async with get_engine().begin() as conn:
        await _brief_run_or_404(conn, run_id)
        existing = await current_hold(conn, "agent_brief", str(run_id))
        if existing is not None:
            raise HTTPException(status_code=409, detail="already held")
        row = await apply_hold(conn, "agent_brief", str(run_id), body.reason,
                               ctx.user["id"])
    await audit(
        "agent_brief.legalhold.applied", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="agent_run", target_id=str(run_id),
        detail={"run_id": str(run_id), "reason": body.reason},
    )
    return {"run_id": str(run_id), "held": True,
            "applied_at": row["occurred_at"].isoformat()}


@router.post("/agents/runs/{run_id}/hold/release")
async def release_brief_hold(
    run_id: str, body: ReleaseBody,
    ctx: AuthContext = Depends(require("documents.legalhold")),
):
    async with get_engine().begin() as conn:
        await _brief_run_or_404(conn, run_id)
        existing = await current_hold(conn, "agent_brief", str(run_id))
        if existing is None:
            raise HTTPException(status_code=409, detail="not currently held")
        row = await release_hold(conn, "agent_brief", str(run_id),
                                 body.reason, ctx.user["id"])
    await audit(
        "agent_brief.legalhold.released", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="agent_run", target_id=str(run_id),
        detail={"run_id": str(run_id), "reason": body.reason},
    )
    return {"run_id": str(run_id), "held": False,
            "released_at": row["occurred_at"].isoformat()}


# ── Compartment-bulk hold/release (§4: "the convenience layer for a whole
# case file... should sweep both the compartment's documents and the briefs
# derived from them"). Documents are a STRUCTURAL sweep (document_compart-
# ments WHERE compartment_id = X — exact, no ambiguity). Briefs have no
# stored citation/provenance link to a compartment (no table records which
# sources a run actually retrieved) — the closest schema-backed proxy is
# every run's AUDITED compartment set, WP-C6.1 (beta): agent.run.started's
# detail->>'compartments' is the run's point-in-time C4 intersection
# (agent grants ∩ invoker coverage), written once to audit_log, which the
# app role cannot UPDATE or DELETE.
#
# This replaces the C6 original — the agent's CURRENT compartment
# membership (agent_group_members join) — which C6.1 finding #2 showed is
# under-inclusive in the unsafe direction: C4 built live grant revocation
# and C5.1 built agent add/remove from groups, both ordinary operations, so
# a brief produced while the agent WAS a member is missed once that grant
# is later revoked. The audited set is immune to that drift because it is
# never touched again after the run starts.
#
# WP-C6.1 (gamma): TWO branches only, not three —
#   detail ? 'compartments' absent   -> pre-C4 (79 of 209 runs, 2026-07-19
#                                        to 07-24) -> IN SCOPE (over-
#                                        inclusive, the safe direction)
#   detail ? 'compartments' present  -> use the set AS RECORDED (an empty
#                                        array is a real "no overlap" and
#                                        is correctly NOT swept — this is
#                                        NOT the same case as absent)
# A third branch — "provably out of scope before the first compartment
# audit row" — was drafted and WITHDRAWN as unsafe: the fixture setup
# scripts (wpc1_compartment_setup.py and friends) INSERT INTO compartments/
# document_compartments DIRECTLY via `docker exec kuloko-api python -`,
# writing no audit row at all. Measured: the standing ia-case-kestrel
# compartment's first document.compartment.updated audit row (2026-07-24
# 17:55) PREDATES its own compartment.created row (2026-07-25 17:58) —
# tagging apparently before creation, only explicable because the
# compartment was created outside the API. No audit date can therefore
# prove a run out of scope; both branches above are total and safe. This
# is deliberately OVER-inclusive for both the absent case and any run whose
# audited set names the compartment — a precise sweep needs a citation
# table (what a run actually CITED, not what it could reach) that Phase
# D's R5/R6 will want anyway; recorded here rather than silently guessed
# past (WP-C6_Findings.md's standing limitation). ─────────────────────────


async def _run_ids_for_compartment(conn, compartment_id: str) -> list[str]:
    """WP-C6.1 (beta/gamma): the runs whose brief this compartment's bulk
    hold sweeps — audited compartment set if recorded, else in-scope by
    default (pre-C4 fallback). Only runs that produced a brief matter."""
    rows = (
        await conn.execute(
            text(
                "SELECT DISTINCT r.id FROM agent_runs r "
                "JOIN agent_run_briefs b ON b.run_id = r.id "
                "JOIN audit_log al ON al.action = 'agent.run.started' "
                "AND al.target_id = r.id::text "
                # jsonb_exists(), not the "?" operator: "?" collides with
                # this driver's bind-parameter parsing inside text() (a
                # literal ":id" reached Postgres unsubstituted — reproduced
                # live). Semantically identical to detail ? 'compartments'.
                "WHERE NOT jsonb_exists(al.detail, 'compartments') "
                "OR al.detail -> 'compartments' @> to_jsonb(CAST(:id AS text))"
            ),
            {"id": str(compartment_id)},
        )
    ).scalars().all()
    return [str(r) for r in rows]


class CompartmentHoldBody(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)


@router.post("/compartments/{compartment_id}/hold")
async def apply_compartment_hold(
    compartment_id: str, body: CompartmentHoldBody,
    ctx: AuthContext = Depends(require("documents.legalhold")),
):
    async with get_engine().connect() as conn:
        doc_names = (
            await conn.execute(
                text("SELECT DISTINCT document_name FROM document_labels "
                     "WHERE compartment_id = :id"),
                {"id": str(compartment_id)},
            )
        ).scalars().all()
        run_ids = await _run_ids_for_compartment(conn, compartment_id)

    held_docs, held_briefs, skipped = [], [], []
    async with get_engine().begin() as conn:
        for name in doc_names:
            existing = await current_hold(conn, "document", name)
            if existing is not None:
                skipped.append({"artifact_type": "document", "artifact_id": name})
                continue
            await apply_hold(conn, "document", name, body.reason, ctx.user["id"])
            held_docs.append(name)
        for rid in run_ids:
            existing = await current_hold(conn, "agent_brief", str(rid))
            if existing is not None:
                skipped.append({"artifact_type": "agent_brief", "artifact_id": str(rid)})
                continue
            await apply_hold(conn, "agent_brief", str(rid), body.reason, ctx.user["id"])
            held_briefs.append(str(rid))

    await audit(
        "compartment.legalhold.applied", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="compartment", target_id=str(compartment_id),
        detail={"reason": body.reason, "documents_held": len(held_docs),
                "briefs_held": len(held_briefs), "already_held": len(skipped)},
    )
    return {"documents_held": await _names_caller_may_see(held_docs, ctx),
            "briefs_held": held_briefs}


async def _names_caller_may_see(names: list[str], ctx: AuthContext) -> list[str]:
    """WP-AC1 (AC1-ι): a compartment-wide hold still acts on EVERY document
    in the compartment (C6-β: a records officer holds what they cannot
    read), but its reply names only documents the caller may see, and
    counts nothing: the old reply listed every name in the compartment to
    any legal-hold holder (audit K-6, AC0 G-5). The audit row keeps the
    counts."""
    levels = await effective_levels(ctx.user["id"])
    clearance = levels.top
    allowed = await user_compartment_set(ctx.user["id"])
    async with get_engine().connect() as conn:
        return await visible_names(conn, names, levels, allowed)


@router.post("/compartments/{compartment_id}/hold/release")
async def release_compartment_hold(
    compartment_id: str, body: ReleaseBody,
    ctx: AuthContext = Depends(require("documents.legalhold")),
):
    async with get_engine().connect() as conn:
        doc_names = (
            await conn.execute(
                text("SELECT DISTINCT document_name FROM document_labels "
                     "WHERE compartment_id = :id"),
                {"id": str(compartment_id)},
            )
        ).scalars().all()
        run_ids = await _run_ids_for_compartment(conn, compartment_id)

    released_docs, released_briefs = [], []
    async with get_engine().begin() as conn:
        for name in doc_names:
            existing = await current_hold(conn, "document", name)
            if existing is None:
                continue
            await release_hold(conn, "document", name, body.reason, ctx.user["id"])
            released_docs.append(name)
        for rid in run_ids:
            existing = await current_hold(conn, "agent_brief", str(rid))
            if existing is None:
                continue
            await release_hold(conn, "agent_brief", str(rid), body.reason, ctx.user["id"])
            released_briefs.append(str(rid))

    await audit(
        "compartment.legalhold.released", actor_user_id=ctx.user["id"],
        ip=ctx.ip, user_agent=ctx.user_agent, success=True,
        target_type="compartment", target_id=str(compartment_id),
        detail={"reason": body.reason, "documents_released": len(released_docs),
                "briefs_released": len(released_briefs)},
    )
    return {"documents_released": await _names_caller_may_see(released_docs, ctx),
            "briefs_released": released_briefs}

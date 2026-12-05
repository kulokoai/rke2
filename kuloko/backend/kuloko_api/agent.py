"""Phase B / WP-B1 — the read-only research agent's core loop.

docs/phaseB-research-agent-plan.md (LOCKED 2026-07-19).

THE CORE CONSTRAINT: this module is READ-ONLY by construction. Its only
capabilities are (a) the ONE gated retrieval path (classified_retrieve —
every retrieval runs at the run's effective clearance), (b) the existing
flow generation contract for grounded sub-answers, (c) direct Ollama
generation for planning/synthesis (internal, zero egress), and (d) writing
its OWN run/brief rows. It imports no ingestion, upload, purge,
governance-write, or external-client surface — the acceptance suite pins
this import surface. A capability that could retrieve outside the gate is
a design error to escalate, not to ship.

Clearance: the caller (routers/agents.py) resolves effective clearance =
min(agent ceiling, invoker clearance) BEFORE the run row exists; this
module receives the resolved rank and uses it for every retrieval. It
never widens, never re-resolves, never sees a raw ceiling. Compartments
(WP-C4) follow the same discipline: the caller resolves agent-set ∩
invoker-set once per run and this module passes it verbatim into every
classified_retrieve — default empty, never re-resolved mid-run.

Bounds are enforced here and made LEGIBLE (locked requirement): the run row
records bounds_hit and the findings carry a human sentence ("used 6 of 6
sub-questions") so a capped partial brief is never mistaken for thorough.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from datetime import datetime, timezone

from sqlalchemy import text

from . import brief as brief_mod
from .access import labels_only
from .audit import audit
from .config import get_settings
from .db import get_engine
from .retrieval import (classified_retrieve, get_retrieval_client,
                        trim_points_to_budget)

log = logging.getLogger("kuloko.agent")

# Soft defaults / hard caps (LOCKED: 6/8/15 soft, 10/12/15 hard).
BOUND_DEFAULTS = {"max_sub_questions": 6, "max_retrievals": 8,
                  "max_minutes": 15}
BOUND_CAPS = {"max_sub_questions": 10, "max_retrievals": 12,
              "max_minutes": 15}

# The flow's two DETERMINISTIC not-found replies (parity constants): the
# zero-retrieval short-circuit and the grounding prompt's instructed
# nothing-in-context reply. Matching these is honesty bookkeeping, not
# LLM-phrasing guesswork — free-text hedging stays "answered" and is B2's
# synthesis problem.
_NOT_FOUND_PHRASES = ("no matching documents", "not found in provided context")

_PLAN_PROMPT = """You are the planning step of a read-only research agent \
for a police records corpus. Decompose the research question into at most \
{max_n} focused sub-questions, each answerable by retrieving documents \
(who/what/when/where/how-many style). Order them logically. Do not answer \
them. Tag each sub-question with its kind: "factual" (a single retrievable \
fact or statement) or "comparative" (requires ranking, a superlative, \
aggregation, a trend, or arithmetic ACROSS multiple retrieved values — \
busiest, most, highest, lowest, total across, compare, which day, average, \
and the like). When unsure, tag it "comparative". Respond ONLY with JSON \
of the shape:
{{"sub_questions": [{{"q": "...", "kind": "factual"}}, \
{{"q": "...", "kind": "comparative"}}]}}

Research question: {question}"""

# Comparative gather ENUMERATES instead of concluding (the R5 guardrail):
# the model reliably states retrieved figures; ranking/summing them is the
# synthesis backstop's job to present, flagged, never to assert.
_ENUMERATE_PREFIX = (
    "List every specific figure or value in the context relevant to this "
    "question, one per line in the form '<label>: <value>'. Do not rank, "
    "compare, total, or conclude. Question: ")


def _plan_kind(q: str, tagged: str | None) -> str:
    """Model tag OR the shared vocabulary backstop (brief.COMPARATIVE_RE) —
    either says comparative, it is comparative. A model that forgets to tag
    cannot silently reintroduce the confident-wrong-comparison bug."""
    if tagged == "comparative" or brief_mod.COMPARATIVE_RE.search(q):
        return "comparative"
    return "factual"

_SYNTH_PROMPT = """You are the synthesis step of a read-only research agent \
for a police records corpus. Compose a concise research brief from the \
gathered sub-answers below and NOTHING else — no outside knowledge, never \
fill a gap with a guess. Cite ONLY the numbered sources listed. Every \
paragraph and every figure MUST carry the numbers of the sources it rests \
on in its "cites" array; a claim you cannot cite must be omitted.

For a sub-question marked FACTUAL, write normal cited paragraphs.
For a sub-question marked COMPARATIVE, do NOT state a bare conclusion. \
List the underlying figures one per entry (label and value, each cited); \
you MAY then add ONE short "conclusion" drawn from those figures — the \
reader will see it flagged as an unverified comparison to check against \
the figures. The summary must not make superlative or ranking claims; \
leave those to the comparative section's conclusion.

Respond ONLY with JSON of the shape:
{{"summary": [{{"text": "...", "cites": [1]}}], \
"sections": [\
{{"question": "...", "kind": "factual", "paragraphs": [{{"text": "...", "cites": [2]}}]}}, \
{{"question": "...", "kind": "comparative", \
"figures": [{{"text": "Tuesday 14 July: 129 calls", "cites": [3]}}], \
"conclusion": {{"text": "...", "cites": [3]}}}}]}}

Research question: {question}

Numbered sources:
{sources}

Gathered sub-answers:
{material}"""


def resolve_bounds(agent_bounds: dict | None) -> dict:
    """Per-agent bounds within the hard caps; missing keys take defaults."""
    out = {}
    for k, dflt in BOUND_DEFAULTS.items():
        v = (agent_bounds or {}).get(k, dflt)
        try:
            v = int(v)
        except (TypeError, ValueError):
            v = dflt
        out[k] = max(1, min(v, BOUND_CAPS[k]))
    return out


async def classification_for_rank(rank: int) -> dict:
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT id, code, rank, display_label FROM classifications "
                     "WHERE rank = :r"),
                {"r": rank},
            )
        ).mappings().first()
    if row is None:  # ladder is fixed 0..3; this is a config error, not runtime
        raise RuntimeError(f"no classification at rank {rank}")
    return dict(row)


async def _generate_json(model: dict, prompt: str) -> dict:
    """One internal Ollama generation (zero egress), JSON-constrained."""
    s = get_settings()
    resp = await get_retrieval_client().post(
        f"{s.ollama_url}/api/generate",
        json={"model": model["tag"], "prompt": prompt, "stream": False,
              "format": "json",
              "options": {"num_ctx": model.get("num_ctx") or 4096,
                          "temperature": 0.1}},
    )
    resp.raise_for_status()
    return json.loads(resp.json().get("response") or "{}")


async def _grounded_answer(question: str, levels,
                           model: dict, run_id: str, step: int,
                           invoked_by, kind: str = "factual",
                           compartments: frozenset[str] = frozenset()) -> dict:
    """One gated retrieval + one grounded generation through the EXISTING
    contracts — classified_retrieve for data, the flow's /query-classified
    for the answer. Audited with the run id so every retrieval is
    attributable to its step. A comparative sub-question retrieves on its
    ORIGINAL text but generates an ENUMERATION of the underlying figures —
    never the comparison itself (the R5 guardrail)."""
    s = get_settings()
    # WP-C4: `compartments` is the run's effective coverage — agent grants ∩
    # invoker coverage, resolved once per run by start_run (C4-α). The
    # default stays the empty set so a caller that passes nothing remains
    # default-deny (the same fail-safe classified_retrieve itself keeps).
    retrieval = await classified_retrieve(question, levels,
                                          compartments=compartments)
    points = trim_points_to_budget(retrieval["points"], s.handoff_ctx_char_cap)
    await audit(
        "agent.run.retrieval", actor_user_id=invoked_by,
        target_type="agent_run", target_id=run_id,
        detail={
            "step": step,
            "kind": kind,
            "question_hash": hashlib.sha256(question.encode()).hexdigest(),
            "effective_clearance_rank": levels.top["rank"],
            # WP-AC3a (γ): the run's held set, agent ∩ invoker.
            "effective_levels": sorted(levels.codes),
            "collections": retrieval["collections"],
            "retrieval_mode": retrieval["mode"],
            "reranked": retrieval.get("reranked", False),
            "exclude_expired": retrieval.get("exclude_expired", False),
            "expired_dropped": retrieval.get("expired_dropped", 0),
            # WP-C4: the intersected set this retrieval actually ran with —
            # recorded so the log proves the scoping per step.
            "compartments": labels_only(compartments),
            "compartment_dropped": retrieval.get("compartment_dropped", 0),
            "results": len(points),
        },
    )
    cls_by_source: dict[str, dict] = {}
    for p in points:
        src = (p.get("payload") or {}).get("source") or "unknown"
        if src not in cls_by_source and p.get("_classification"):
            cls_by_source[src] = p["_classification"]

    if not points:
        return {"question": question, "kind": kind, "unanswered": True,
                "reason": "no documents retrieved", "answer": None,
                "sources": []}

    handoff = {
        "query": (_ENUMERATE_PREFIX + question) if kind == "comparative"
                 else question,
        "points": points,
        "embed_tokens": retrieval["embed_tokens"],
        "chat_model": model["tag"],
        "chat_model_num_ctx": model.get("num_ctx") or 4096,
    }
    if model.get("ctx_char_budget"):
        handoff["chat_model_ctx_chars"] = model["ctx_char_budget"]
    from .routers.gateway import get_client  # the flow contract's owner
    upstream = await get_client().post("/query-classified", json=handoff)
    upstream.raise_for_status()
    body = upstream.json()
    answer = (body.get("answer") or "").strip()
    cited = [s0.get("source") for s0 in (body.get("sources") or [])
             if isinstance(s0, dict) and s0.get("source")]
    unanswered = (not answer) or any(
        p in answer.lower() for p in _NOT_FOUND_PHRASES)
    return {
        "question": question,
        "kind": kind,
        "unanswered": unanswered,
        "reason": "pipeline returned no grounded answer" if unanswered else None,
        "answer": None if unanswered else answer,
        "sources": [
            {"source": c,
             "classification": cls_by_source.get(c)}
            for c in cited
        ] if not unanswered else [],
    }


async def _set_run(run_id: str, **fields) -> None:
    sets = ", ".join(f"{k} = :{k}" for k in fields)
    params = {
        k: (json.dumps(v) if isinstance(v, (dict, list)) else v)
        for k, v in fields.items()
    }
    async with get_engine().begin() as conn:
        await conn.execute(
            text(f"UPDATE agent_runs SET {sets} WHERE id = CAST(:id AS uuid)"),
            {**params, "id": run_id},
        )


async def run_agent(run_id: str, question: str, effective: dict,
                    bounds: dict, model: dict, invoked_by,
                    agent_name: str = "", invoker_label: str = "",
                    compartments: frozenset[str] = frozenset(),
                    levels=None) -> None:
    """The bounded loop: plan -> gather -> synthesize -> the cited brief.
    agent_name / invoker_label are display strings for the brief's run
    metadata only — every decision uses ids, the resolved clearance, and
    the resolved compartment intersection (WP-C4: computed by the caller
    once per run; default empty = default-deny)."""
    started = time.monotonic()
    bounds_hit: dict = {"plan_truncated": False, "retrievals_capped": False,
                        "wall_clock_hit": False}

    def out_of_time() -> bool:
        return (time.monotonic() - started) > bounds["max_minutes"] * 60

    try:
        plan = await _generate_json(
            model, _PLAN_PROMPT.format(max_n=bounds["max_sub_questions"],
                                       question=question))
        subs: list[dict] = []
        for item in plan.get("sub_questions") or []:
            if isinstance(item, dict):
                q = str(item.get("q") or item.get("question") or "").strip()
                tagged = str(item.get("kind") or "").strip().lower()
            else:  # tolerate the untagged legacy shape — the backstop tags
                q, tagged = str(item).strip(), None
            if q:
                subs.append({"q": q, "kind": _plan_kind(q, tagged)})
        if not subs:
            raise RuntimeError("planner produced no sub-questions")
        if len(subs) > bounds["max_sub_questions"]:
            bounds_hit["plan_truncated"] = True
            subs = subs[:bounds["max_sub_questions"]]
        # plan JSONB keeps the original string-array contract; kinds ride
        # in a parallel array (the comparative tag is part of the audited
        # plan — recorded BEFORE any retrieval).
        await _set_run(run_id, plan={"sub_questions": [s["q"] for s in subs],
                                     "kinds": [s["kind"] for s in subs]})
        await audit(
            "agent.run.planned", actor_user_id=invoked_by,
            target_type="agent_run", target_id=run_id,
            detail={"sub_questions": [s["q"] for s in subs],
                    "kinds": [s["kind"] for s in subs],
                    "plan_truncated": bounds_hit["plan_truncated"],
                    "effective_clearance": effective["code"]},
        )

        findings: list[dict] = []
        retrievals = 0
        for i, sub in enumerate(subs):
            if out_of_time():
                bounds_hit["wall_clock_hit"] = True
                break
            if retrievals >= bounds["max_retrievals"]:
                bounds_hit["retrievals_capped"] = True
                break
            retrievals += 1
            findings.append(await _grounded_answer(
                sub["q"], levels, model, run_id, i, invoked_by,
                kind=sub["kind"], compartments=compartments))
            await _set_run(run_id, sub_questions_used=len(findings),
                           retrievals_used=retrievals)

        unplanned = subs[len(findings):]
        for sub in unplanned:  # legibility: capped steps are named, not lost
            findings.append({"question": sub["q"], "kind": sub["kind"],
                            "unanswered": True,
                            "reason": "run bound reached before this step",
                            "answer": None, "sources": []})

        # ── Synthesize (WP-B2, D1 step 3): ONE generation from the gathered
        # material only — synthesis has no retrieval capability — then the
        # MECHANICAL grounding check (D4): a paragraph with no valid citation
        # moves to the gaps section, never silently kept. A synthesis failure
        # fails the run loudly via the outer handler (the D1 rule).
        registry = brief_mod.build_source_registry(findings)
        n_by_source = {s["source"]: s["n"] for s in registry}
        answered = [f for f in findings if not f["unanswered"]]
        summary, sections, moved = [], [], []
        if answered:
            material = "\n\n".join(
                f"Sub-question ({f.get('kind', 'factual').upper()}): "
                f"{f['question']}\n"
                f"Answer: {(f['answer'] or '')[:1200]}\n"
                "Source numbers: " + str(sorted(
                    {n_by_source[s['source']] for s in f['sources']
                     if s.get('source') in n_by_source}))
                for f in answered)
            synth = await _generate_json(model, _SYNTH_PROMPT.format(
                question=question,
                sources="\n".join(f"[{s['n']}] {s['source']}" for s in registry),
                material=material))
            summary, sections, moved = brief_mod.grounding_check(
                synth, set(n_by_source.values()),
                comparative_questions=[
                    f["question"] for f in findings
                    if f.get("kind") == "comparative"],
                comparative_sources={
                    f["question"].lower(): sorted(
                        {n_by_source[s["source"]] for s in f["sources"]
                         if s.get("source") in n_by_source})
                    for f in answered if f.get("kind") == "comparative"})

        # Brief classification = highest classification among the sources the
        # KEPT paragraphs actually cite (locked D2 — derived at synthesis,
        # not from everything gathered); a brief that cites nothing
        # over-protects at the effective clearance (fail-safe, never a leak).
        used_ns = brief_mod.cited_ns(summary, sections)
        cited_sources = [s for s in registry if s["n"] in used_ns]
        # WP-AC3a (δ): the brief records EVERY level it cites; a reader must
        # hold all of them. Its display level is the most sensitive cited.
        # A brief citing nothing over-protects at the run's top level.
        cited_codes = {
            (s.get("classification") or {}).get("code")
            for s in cited_sources
            if (s.get("classification") or {}).get("code")
        }
        async with get_engine().connect() as conn:
            ladder_rows = (await conn.execute(text(
                "SELECT id, code, rank, display_label FROM classifications "
                "ORDER BY rank"))).mappings().all()
        cited_rows = [dict(r) for r in ladder_rows if r["code"] in cited_codes]
        if not cited_rows:
            cited_rows = [dict(r) for r in ladder_rows if r["code"] == effective["code"]]
        brief_cls = max(cited_rows, key=lambda r: r["rank"])
        brief_level_ids = [str(r["id"]) for r in cited_rows]

        partial = bounds_hit["wall_clock_hit"] or bounds_hit["retrievals_capped"]
        # The LEGIBLE bound sentence (locked requirement) — rendered into the
        # B2 brief verbatim and stored with the findings now.
        bounds_note = (
            f"used {len([f for f in findings if 'run bound' not in (f.get('reason') or '')])} "
            f"of {bounds['max_sub_questions']} sub-questions and {retrievals} "
            f"of {bounds['max_retrievals']} retrievals"
            + ("; hit the wall-clock cap" if bounds_hit["wall_clock_hit"] else "")
            + ("; hit the retrieval cap" if bounds_hit["retrievals_capped"] else "")
            + ("; the plan was truncated to the sub-question cap"
               if bounds_hit["plan_truncated"] else "")
        )

        # ── Render + store (WP-B2, D2): the self-contained classified HTML.
        # Freshness through the ONE implementation (WPA-3, gateway helper) —
        # same scoring, same verbatim reason sentences as chat citations.
        gaps = [f["question"] for f in findings if f["unanswered"]]
        from .routers.gateway import _source_freshness
        fresh = (await _source_freshness([s["source"] for s in registry])
                 if registry else {})
        for s in registry:
            s["freshness"] = fresh.get(s["source"])
        html = brief_mod.render_html(
            {"question": question, "agent_name": agent_name, "run_id": run_id,
             "invoker": invoker_label, "model": model["tag"],
             "effective_code": effective["code"],
             "brief_code": brief_cls["code"], "brief_rank": brief_cls["rank"],
             "generated_at": datetime.now(timezone.utc).strftime(
                 "%Y-%m-%d %H:%M UTC"),
             "status": "partial" if partial else "completed",
             "bounds_note": bounds_note},
            summary, sections, gaps, moved, registry)

        async with get_engine().begin() as conn:
            await conn.execute(
                text(
                    "INSERT INTO agent_run_briefs (run_id, classification_id, "
                    "level_ids, findings, html) "
                    "VALUES (CAST(:r AS uuid), CAST(:c AS uuid), "
                    "CAST(:lv AS uuid[]), CAST(:f AS jsonb), :h) "
                    "ON CONFLICT (run_id) DO UPDATE SET "
                    "classification_id = EXCLUDED.classification_id, "
                    "level_ids = EXCLUDED.level_ids, "
                    "findings = EXCLUDED.findings, html = EXCLUDED.html"
                ),
                {"r": run_id, "c": str(brief_cls["id"]), "lv": brief_level_ids,
                 "f": json.dumps({"findings": findings,
                                  "bounds_note": bounds_note,
                                  "unanswered": gaps,
                                  "summary": summary,
                                  "sections": sections,
                                  "uncited_moved": moved,
                                  "sources": registry}),
                 "h": html},
            )
        await _set_run(
            run_id,
            status="partial" if partial else "completed",
            bounds_hit=bounds_hit,
            finished_at=datetime.now(timezone.utc),
        )
        await audit(
            "agent.run.completed", actor_user_id=invoked_by,
            target_type="agent_run", target_id=run_id,
            detail={"status": "partial" if partial else "completed",
                    "sub_questions": len(subs),
                    "retrievals": retrievals,
                    "unanswered": len(gaps),
                    # D3: the sources the brief ACTUALLY cites (post
                    # grounding check), not everything gathered.
                    "cited_sources": sorted(s["source"] for s in cited_sources),
                    "brief_classification": brief_cls["code"],
                    "uncited_moved": len(moved),
                    "brief_bytes": len(html),
                    "bounds_hit": bounds_hit,
                    "bounds_note": bounds_note,
                    "duration_s": int(time.monotonic() - started)},
        )
    except Exception as exc:
        log.exception("agent run %s failed", run_id)
        await _set_run(run_id, status="failed", error=str(exc)[:500],
                       finished_at=datetime.now(timezone.utc))
        await audit(
            "agent.run.failed", actor_user_id=invoked_by, success=False,
            target_type="agent_run", target_id=run_id,
            detail={"error": str(exc)[:300],
                    "duration_s": int(time.monotonic() - started)},
        )


async def sweep_interrupted_runs() -> int:
    """Startup hygiene: an API restart orphans in-process runs — mark them
    failed loudly rather than leaving eternal 'running' rows."""
    async with get_engine().begin() as conn:
        rows = (
            await conn.execute(
                text(
                    "UPDATE agent_runs SET status='failed', "
                    "error='interrupted by API restart', finished_at=now() "
                    "WHERE status='running' RETURNING id"
                )
            )
        ).all()
    if rows:
        log.warning("swept %d interrupted agent run(s)", len(rows))
    return len(rows)

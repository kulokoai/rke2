"""WP1a-2 — clearance-gated retrieval, native in kuloko-api.

The strangler move (phase1-decisions.md D6): NEW cross-collection retrieval
logic lives here, in the backend; generation stays in the Node-RED flow,
reached through the additive /query-classified entry
(scripts/patch-flows-classified-query.cjs). Mike's original /query path is
untouched and unused by the gateway.

Flow-parity notes (semantics mirror the live query path):
- dense embed via Ollama /api/embeddings, sparse via sparse-embed /v1/embed
  (sparse failure tolerated -> dense-only, like HYBRID_SPARSE_ENABLED=0)
- per collection: dense and sparse legs each fetched with their raw scores,
  limit = retrieval_top_k per leg
- billing-total questions use the flow's broad scroll instead of vector
  search (deterministic-billing parity), across the SAME allowed set
- cross-collection merge: relevance-driven global RRF (2026-07-14 fix).
  Dense scores are pooled across the allowed collections into one ranking
  (cosine in a single embedding space is directly comparable); sparse
  scores likewise (BM25/IDF, approximately comparable). The two global
  rankings are RRF-fused (K=60), keyed by (collection, id) — point ids are
  only unique within a collection. This replaced a per-collection
  rank-quota merge that gave every collection's rank-1 an identical score,
  interleaving irrelevant top-K chunks from every searched collection
  ahead of genuinely relevant rank-2+ chunks and starving the downstream
  context budget of relevant text.

- re-ranking (2026-07-16, Phase 1b): when the catalog's reranker row is
  enabled, the head of the merged ranking (rerank_pool) is re-scored by the
  CPU cross-encoder sidecar and reordered by true relevance before the
  gateway's context-budget trim. First-stage scores are too coarse at the
  budget margin — GPU embedding jitter reordered near-tie chunks run-to-run
  and decided what entered the context (the measured xdoc-tue-vs-sat-calls
  flap). The cross-encoder's scores separate decisively and are bitwise
  deterministic on CPU, with an explicit (score, collection, id) tie-break.
  Re-ranking REORDERS WITHIN the already-clearance-gated candidate set —
  it never issues a search, never widens the set. Fails open to RRF order.

THE SECURITY CLAIM: allowed_collections() is computed from the user's
effective clearance rank and this module never issues a Qdrant call outside
that set. Nothing downstream (flow, UI) ever sees an over-clearance chunk
because it is never retrieved. The re-ranker only permutes that same set.
"""

import logging
import re

import httpx
from sqlalchemy import text

from .audit import audit
from .compartments import (covered, document_tags, hidden_document_names,
                           qdrant_exclusion_filter)
from .config import get_settings
from .db import get_engine
from .governance import expired_document_names, parent_of, policy_bool

log = logging.getLogger("kuloko.retrieval")

_RRF_K = 60  # flow's merge constant

_BILLING_TOTAL_RE = (
    re.compile(r"(how much|total|sum|overall|combined|grand total)"),
    re.compile(r"(bill|billed|billing|invoice|amount|due)"),
)

_client: httpx.AsyncClient | None = None


def get_retrieval_client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=180.0,
                                                          write=180.0, pool=5.0))
    return _client


async def close_retrieval_client() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
    _client = None


def is_billing_total(query: str) -> bool:
    q = query.lower()
    return bool(_BILLING_TOTAL_RE[0].search(q) and _BILLING_TOTAL_RE[1].search(q))


async def allowed_collections(levels) -> list[dict]:
    """WP-AC3a: the collections of the HELD levels (levels.Levels), each
    level's write collection plus its read-side legacy collections
    (rag-docs -> the lowest level). Returns [{collection, code, rank,
    display_label}], lowest rank first."""
    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT code, rank, display_label, collection_name, "
                    "legacy_collections FROM classifications "
                    "WHERE rank = ANY(:ranks) ORDER BY rank"
                ),
                {"ranks": levels.ranks},
            )
        ).mappings().all()
    out: list[dict] = []
    for r in rows:
        cls = {"code": r["code"], "rank": r["rank"], "display_label": r["display_label"]}
        for coll in [*(r["legacy_collections"] or []), r["collection_name"]]:
            out.append({"collection": coll, **cls})
    return out


async def _embed_dense(query: str) -> tuple[list[float], int]:
    s = get_settings()
    resp = await get_retrieval_client().post(
        f"{s.ollama_url}/api/embeddings",
        json={"model": s.embed_model, "prompt": query},
    )
    resp.raise_for_status()
    body = resp.json()
    emb = body.get("embedding") or body.get("embeddings")
    if not isinstance(emb, list) or not emb:
        raise RuntimeError("embedding model returned no vector")
    tokens = body.get("prompt_eval_count")
    return emb, int(tokens) if isinstance(tokens, (int, float)) and tokens > 0 else 0


async def _embed_sparse(query: str) -> dict | None:
    s = get_settings()
    try:
        resp = await get_retrieval_client().post(
            f"{s.sparse_embed_url}/v1/embed", json={"input": [query]}
        )
        resp.raise_for_status()
        embs = resp.json().get("embeddings") or []
        if embs and isinstance(embs[0].get("indices"), list):
            return {"indices": embs[0]["indices"], "values": embs[0]["values"]}
    except Exception as exc:  # sparse leg is best-effort, like the flow
        log.warning("sparse embed failed (dense-only retrieval): %s", exc)
    return None


async def _search_leg(collection: str, body: dict) -> list[dict]:
    s = get_settings()
    resp = await get_retrieval_client().post(
        f"{s.qdrant_url}/collections/{collection}/points/query", json=body
    )
    resp.raise_for_status()
    result = resp.json().get("result") or {}
    pts = result.get("points") if isinstance(result, dict) else result
    return pts if isinstance(pts, list) else []


async def _search_collection(collection: str, dense: list[float],
                             sparse: dict | None, limit: int,
                             qfilter: dict | None = None) -> dict:
    """Both retrieval legs in ONE collection, with their raw scores kept —
    dense returns cosine similarity, sparse returns BM25/IDF. The scores
    (not per-collection ranks) drive the cross-collection fusion. WP-AC1:
    both legs carry the caller's exclusion filter, so `limit` counts only
    chunks the caller may see."""
    legs: dict = {"dense": [], "sparse": []}
    extra = {"filter": qfilter} if qfilter else {}
    legs["dense"] = await _search_leg(
        collection, {"query": dense, "limit": limit, "with_payload": True, **extra}
    )
    if sparse and sparse["indices"]:
        legs["sparse"] = await _search_leg(
            collection,
            {"query": {"indices": sparse["indices"], "values": sparse["values"]},
             "using": "sparse", "limit": limit, "with_payload": True, **extra},
        )
    return legs


async def _scroll_collection(collection: str, limit: int,
                             qfilter: dict | None = None) -> list[dict]:
    """Billing-total parity: the flow scrolls broadly instead of searching."""
    s = get_settings()
    body = {"limit": limit, "with_payload": True, "with_vector": False}
    if qfilter:
        body["filter"] = qfilter
    resp = await get_retrieval_client().post(
        f"{s.qdrant_url}/collections/{collection}/points/scroll", json=body,
    )
    resp.raise_for_status()
    return (resp.json().get("result") or {}).get("points") or []


def _rrf_merge(per_collection: list[tuple[dict, dict]], cap: int) -> list[dict]:
    """Relevance-driven RRF across collections: pool each leg's results from
    ALL searched collections into one score-ranked list (dense cosine is
    directly comparable across collections; sparse BM25/IDF approximately),
    then RRF-fuse the two global rankings. Keyed by (collection, id):
    deterministic point ids repeat across collections for same-named docs.
    Ranking by score, not per-collection rank, is what keeps an irrelevant
    collection's rank-1 from outranking a relevant collection's rank-2."""
    entries: dict[tuple[str, object], dict] = {}
    for leg in ("dense", "sparse"):
        pool = [
            (cls, p)
            for cls, legs in per_collection
            for p in legs[leg]
        ]
        pool.sort(key=lambda cp: cp[1].get("score") or 0.0, reverse=True)
        for rank, (cls, p) in enumerate(pool):
            key = (cls["collection"], p.get("id"))
            entry = entries.setdefault(
                key, {"point": p, "cls": cls, "rrf": 0.0, "vec": None}
            )
            entry["rrf"] += 1.0 / (_RRF_K + rank + 1)
            if leg == "dense":
                entry["vec"] = p.get("score")
    merged = sorted(entries.values(),
                    key=lambda e: (e["rrf"], e["vec"] or 0.0), reverse=True)
    out = []
    for e in merged[:cap]:
        p = dict(e["point"])
        p["score"] = e["rrf"]  # fused score, best-first for the handoff trim
        if e["vec"] is not None:
            p["_vecScore"] = e["vec"]  # cosine, for the flow's source scoring
        p["_collection"] = e["cls"]["collection"]
        p["_classification"] = {
            "code": e["cls"]["code"],
            "rank": e["cls"]["rank"],
            "display_label": e["cls"]["display_label"],
        }
        out.append(p)
    return out


def trim_points_to_budget(points: list[dict], budget: int) -> list[dict]:
    """Keep the generation prompt inside the flow's num_ctx: trim the ranked
    list (already best-first) at the char budget so Ollama never truncates
    away the top-ranked chunks. Shared by the gateway query path and the
    Phase B agent's gather step — one budget rule, no drift."""
    kept, used = [], 0
    for p in points:
        text_len = len(((p.get("payload") or {}).get("text") or ""))
        if kept and used + text_len > budget:
            break
        kept.append(p)
        used += text_len
    return kept


async def rerank_enabled() -> bool:
    """The model_catalog row IS the runtime toggle (admin > Models flips
    `enabled`; a box under memory pressure turns re-ranking off without a
    deploy). No row = off."""
    s = get_settings()
    async with get_engine().connect() as conn:
        row = (
            await conn.execute(
                text("SELECT enabled FROM model_catalog "
                     "WHERE tag = :t AND purpose = 'reranker'"),
                {"t": s.reranker_model_tag},
            )
        ).first()
    return bool(row and row[0])


async def _rerank(query: str, points: list[dict]) -> tuple[list[dict], bool]:
    """Re-score the head of the merged ranking with the cross-encoder sidecar,
    reorder it by true relevance, and SELECT what goes to generation:

    - keep every chunk scoring >= rerank_keep_floor (confident-relevant);
    - if fewer than rerank_min_keep survive, top up in score order down to
      rerank_topup_floor (the measured weak-but-real band — some queries'
      only true chunk scores mildly negative, but always ranks first);
    - never return empty from a non-empty pool (grounded not-found beats a
      blind "No matching documents");
    - chunks below the floors — and the unscored tail past rerank_pool —
      are DROPPED, not demoted: pool-filling with confident-junk padding
      measurably flipped generation to "not found" even with the relevant
      chunk in the prompt (blue-file case, 2026-07-16).

    Selection only ever narrows the already-clearance-gated candidate set.
    Any failure fails OPEN to the untouched RRF order — quality degrades,
    the query never breaks. Deterministic: sidecar scores are bitwise
    stable and ties break on (collection, id)."""
    s = get_settings()
    pool = points[:s.rerank_pool]
    if len(pool) < 2:
        return points, False
    try:
        resp = await get_retrieval_client().post(
            f"{s.reranker_url}/v1/rerank",
            json={"query": query,
                  "documents": [((p.get("payload") or {}).get("text") or "")
                                for p in pool]},
            timeout=s.rerank_timeout_seconds,
        )
        resp.raise_for_status()
        scores = resp.json().get("scores")
        if not isinstance(scores, list) or len(scores) != len(pool):
            raise RuntimeError("reranker returned wrong-length scores")
    except Exception as exc:
        log.warning("rerank failed (RRF order kept): %s", exc)
        return points, False
    order = sorted(
        range(len(pool)),
        key=lambda i: (-scores[i], pool[i]["_collection"], str(pool[i].get("id"))),
    )
    kept: list[dict] = []
    for i in order:
        sc = float(scores[i])
        if sc >= s.rerank_keep_floor or (
            len(kept) < s.rerank_min_keep and sc >= s.rerank_topup_floor
        ):
            p = pool[i]  # already a per-request copy (made in _rrf_merge)
            p["_rerankScore"] = sc
            kept.append(p)
    if not kept:
        i = order[0]
        p = pool[i]
        p["_rerankScore"] = float(scores[i])
        kept = [p]
    return kept, True


async def _drop_uncovered(points: list[dict],
                          compartments: frozenset[str]) -> tuple[list[dict], int]:
    """WP-C1 (D2/D3): the compartment filter — drop every candidate whose
    compartment tag (own source or parent, Postgres authority) the caller's
    set does not cover. Untagged candidates pass untouched. Default-deny:
    a lookup failure raises and fails the whole retrieval CLOSED (the
    gateway's audited 503) — never 'unsure -> show'."""
    names: set[str] = set()
    for p in points:
        src = (p.get("payload") or {}).get("source") or ""
        names.add(src)
        names.add(parent_of(src))
    names.discard("")
    if not names:
        return points, 0
    async with get_engine().connect() as conn:
        tags = await document_tags(conn, sorted(names))
    if not tags:
        return points, 0
    kept = [
        p for p in points
        if covered((p.get("payload") or {}).get("source") or "", tags, compartments)
    ]
    return kept, len(points) - len(kept)


async def _note_prefilter_miss(dropped: int, mode: str) -> None:
    """WP-AC1 (AC1-β): the post-filter dropped something the Qdrant filter
    let through. Results are still correct (it was dropped); this records
    that the pushdown missed — expected only for split-page chunks not yet
    stamped with `document_name`. A count only, never a name."""
    if not dropped:
        return
    log.warning("access prefilter miss: %d candidate(s) dropped after the "
                "Qdrant filter (%s)", dropped, mode)
    await audit("access.prefilter_miss", target_type="retrieval",
                detail={"dropped": dropped, "mode": mode})


async def classified_retrieve(query: str, levels,
                              top_k: int | None = None,
                              compartments: frozenset[str] = frozenset()) -> dict:
    """The WP1a-2 core: fan the hybrid search across exactly the collections
    of the caller's held levels (WP-AC3a: a levels.Levels set, not a rank)
    and RRF-merge the results.

    WP-C1: `compartments` is the caller's RESOLVED compartment-membership set
    (compartment-id strings) — resolved by the caller (gateway:
    compartments.user_compartment_set; WP-C4 agents: the intersected set),
    never looked up here, so the predicate stays caller-agnostic. The default
    is the EMPTY set: a caller that passes nothing sees no compartmented
    document — default-deny is the fail-safe direction (never 'forgot the
    argument -> saw everything').

    The filter sits at the candidate-pool stage: after the cross-collection
    RRF merge, before the re-ranker and its floors — hidden docs never occupy
    a rerank_pool (60) slot. Clearance fan-out and RRF are untouched:
    compartment is a filter crossed on top (D2), exactly like the WPA-3
    expired filter beside it.

    WP-AC1 corrected the old claim that the merged pool "refills from below,
    so dropped candidates cannot starve top-K": each collection is fetched
    only `limit` deep per leg, so enough hidden chunks could push every
    visible one out of the fetch. The hidden set is now pushed into every
    Qdrant request (AC1-α); the post-filter stays as the authority (AC1-β).

    Returns {points, collections, embed_tokens, mode} — points carry
    _collection and _classification; collections is the exact searched set
    (for the audit row); compartment_dropped rides along for the audit row."""
    s = get_settings()
    allowed = await allowed_collections(levels)
    limit = top_k if top_k and 0 < top_k <= 200 else s.retrieval_top_k
    merged_cap = max(min(top_k, 300), 30) if top_k else s.retrieval_merged_cap

    # WPA-3 (locked D3): the exclude-expired policy is enforced HERE, in the
    # single gated path, next to the clearance gate — never a second filter
    # mechanism. Narrowing only (drops chunks of governance-expired
    # documents; page chunks inherit the parent's expiry), deterministic
    # date comparison, OFF by default. Exclusion is not deletion (D5).
    exclude_expired = await policy_bool("retrieval.exclude_expired")
    expired: set[str] = set()
    if exclude_expired:
        async with get_engine().connect() as conn:
            expired = await expired_document_names(conn)

    # WP-AC1 (AC1-α): the compartment guard's answer goes INTO every Qdrant
    # request — the same hidden_document_names() every listing subtracts,
    # computed fresh, never cached. A hidden chunk then never takes one of
    # the `limit` slots, so it cannot crowd a visible one out of the fetch
    # (the starvation a post-filter allows) or sit in the RRF ranks. The
    # post-filter below stays as the authority (AC1-β).
    async with get_engine().connect() as conn:
        hidden = await hidden_document_names(conn, compartments)
    qfilter = qdrant_exclusion_filter(hidden)

    def drop_expired(pts: list[dict]) -> tuple[list[dict], int]:
        if not expired:
            return pts, 0
        kept = [
            p for p in pts
            if ((p.get("payload") or {}).get("source") or "") not in expired
            and parent_of((p.get("payload") or {}).get("source") or "") not in expired
        ]
        return kept, len(pts) - len(kept)

    if is_billing_total(query):
        # Flow parity: broad scroll, deterministic extraction happens in the
        # flow's build-prompt. Same clearance set, no vector search.
        scroll_limit = min(max(limit * 200, 30000), 200000)
        per_coll = []
        expired_dropped = 0
        for cls in allowed:
            pts = await _scroll_collection(cls["collection"], scroll_limit, qfilter)
            pts, n_dropped = drop_expired(pts)
            expired_dropped += n_dropped
            per_coll.append((cls, pts))
        points = []
        for cls, pts in per_coll:
            for p in pts:
                p = dict(p)
                p["_collection"] = cls["collection"]
                p["_classification"] = {"code": cls["code"], "rank": cls["rank"],
                                        "display_label": cls["display_label"]}
                points.append(p)
        # WP-C1: the scroll path is retrieval too — same predicate, same
        # filter. A compartmented invoice must not leak through a total.
        points, compartment_dropped = await _drop_uncovered(points, compartments)
        await _note_prefilter_miss(compartment_dropped, "scroll")
        return {
            "points": points,
            "collections": [c["collection"] for c in allowed],
            "embed_tokens": 0,
            "mode": "scroll",
            "reranked": False,  # deterministic-extraction path: order unused
            "exclude_expired": exclude_expired,
            "expired_dropped": expired_dropped,
            "compartment_dropped": compartment_dropped,
        }

    dense, embed_tokens = await _embed_dense(query)
    sparse = await _embed_sparse(query)
    per_coll: list[tuple[dict, dict]] = []
    expired_dropped = 0
    for cls in allowed:
        try:
            legs = await _search_collection(cls["collection"], dense, sparse, limit,
                                            qfilter)
        except httpx.HTTPStatusError as exc:
            # A missing/broken collection must degrade, not leak or 500 —
            # fail SAFE: that collection contributes nothing.
            log.warning("search failed for %s: %s", cls["collection"], exc)
            legs = {"dense": [], "sparse": []}
        if expired:
            # Filter each leg BEFORE the merge so cap/fusion semantics act
            # on the surviving candidates (pure narrowing).
            for leg in ("dense", "sparse"):
                legs[leg], n_dropped = drop_expired(legs[leg])
                expired_dropped += n_dropped
        per_coll.append((cls, legs))

    points = _rrf_merge(per_coll, merged_cap)
    # WP-C1: compartment filter at the candidate-pool stage — post-merge,
    # pre-rerank (see docstring). The re-ranker below only ever REORDERS and
    # NARROWS this already-filtered set; it can never resurface a drop.
    # WP-AC1: after the pushdown this should drop nothing; it stays as the
    # Postgres-authoritative guard behind the Qdrant filter.
    points, compartment_dropped = await _drop_uncovered(points, compartments)
    await _note_prefilter_miss(compartment_dropped, "hybrid" if sparse else "dense")
    reranked = False
    if await rerank_enabled():
        points, reranked = await _rerank(query, points)
    return {
        "points": points,
        "collections": [c["collection"] for c in allowed],
        "embed_tokens": embed_tokens,
        "mode": "hybrid" if sparse else "dense",
        "reranked": reranked,
        "exclude_expired": exclude_expired,
        "expired_dropped": expired_dropped,
        "compartment_dropped": compartment_dropped,
    }

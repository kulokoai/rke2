"""CPU cross-encoder re-ranking sidecar (FastEmbed ONNX).

Scores (query, document) pairs with a cross-encoder so retrieval can order
candidates by true relevance instead of first-stage vector-score near-ties.
Same shape as the sparse-embed sidecar: model baked into the image at build
time (sovereignty: zero network egress at runtime), internal network only,
CPU inference — zero VRAM, no mode-lock involvement.

Determinism: ONNX CPU inference is bitwise-deterministic for identical
inputs (measured across repeated runs, 2026-07-16), so equal candidate sets
always produce equal orderings upstream.

Caching: an LRU keyed by (query, document) SHA-256 pairs. Repeated queries
(retries, evals, users re-asking) skip inference for pairs already scored.
"""

from __future__ import annotations

import hashlib
import os
import threading
import time
from collections import OrderedDict
from typing import List

from fastapi import FastAPI
from fastembed.rerank.cross_encoder import TextCrossEncoder
from pydantic import BaseModel, Field

MODEL_NAME = os.environ.get("RERANKER_MODEL", "Xenova/ms-marco-MiniLM-L-12-v2")
# Bounded so the sidecar stays a good citizen on a busy appliance; the
# measured figures in docs/gpu-concurrency.md are at this default.
THREADS = int(os.environ.get("RERANKER_THREADS", "8"))
# Inference micro-batch. Peak RSS scales with batch (padded-to-512-token
# activations): batch 64 peaked ~1.9 GiB and tripped the container memory
# limit; batch 16 measured ~1.1 GiB peak at equal latency (2026-07-16).
BATCH_SIZE = int(os.environ.get("RERANKER_BATCH_SIZE", "16"))
CACHE_MAX_PAIRS = int(os.environ.get("RERANKER_CACHE_MAX_PAIRS", "50000"))

app = FastAPI(title="reranker", version="1.0.0")
_model: TextCrossEncoder | None = None
_model_lock = threading.Lock()

_cache: OrderedDict[bytes, float] = OrderedDict()
_cache_lock = threading.Lock()
_stats = {"requests": 0, "pairs": 0, "cache_hits": 0}


def get_model() -> TextCrossEncoder:
    global _model
    with _model_lock:
        if _model is None:
            _model = TextCrossEncoder(model_name=MODEL_NAME, threads=THREADS)
        return _model


def _pair_key(query: str, document: str) -> bytes:
    h = hashlib.sha256()
    h.update(query.encode())
    h.update(b"\x00")
    h.update(document.encode())
    return h.digest()


class RerankRequest(BaseModel):
    query: str = Field(min_length=1, max_length=8000)
    documents: List[str] = Field(min_length=1, max_length=500)


class RerankResponse(BaseModel):
    scores: List[float]
    model: str
    pairs_scored: int
    cache_hits: int
    took_ms: int


@app.get("/health")
def health() -> dict:
    return {"ok": True, "model": MODEL_NAME, "threads": THREADS, **_stats}


@app.post("/v1/rerank", response_model=RerankResponse)
def rerank(req: RerankRequest) -> RerankResponse:
    t0 = time.monotonic()
    docs = [d if (d and d.strip()) else " " for d in req.documents]
    keys = [_pair_key(req.query, d) for d in docs]

    scores: list[float | None] = [None] * len(docs)
    with _cache_lock:
        for i, k in enumerate(keys):
            if k in _cache:
                _cache.move_to_end(k)
                scores[i] = _cache[k]
    todo = [i for i, s in enumerate(scores) if s is None]

    if todo:
        fresh = list(get_model().rerank(req.query, [docs[i] for i in todo],
                                        batch_size=BATCH_SIZE))
        with _cache_lock:
            for i, s in zip(todo, fresh):
                scores[i] = float(s)
                _cache[keys[i]] = float(s)
                _cache.move_to_end(keys[i])
            while len(_cache) > CACHE_MAX_PAIRS:
                _cache.popitem(last=False)

    hits = len(docs) - len(todo)
    _stats["requests"] += 1
    _stats["pairs"] += len(docs)
    _stats["cache_hits"] += hits
    return RerankResponse(
        scores=[float(s) for s in scores],  # type: ignore[arg-type]
        model=MODEL_NAME,
        pairs_scored=len(todo),
        cache_hits=hits,
        took_ms=int((time.monotonic() - t0) * 1000),
    )

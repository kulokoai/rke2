"""CPU BM25 sparse embeddings for Qdrant hybrid search (FastEmbed Qdrant/bm25)."""

from __future__ import annotations

import os
from typing import List

from fastapi import FastAPI
from fastembed import SparseTextEmbedding
from pydantic import BaseModel, Field

MODEL_NAME = os.environ.get("SPARSE_EMBED_MODEL", "Qdrant/bm25")

app = FastAPI(title="sparse-embed", version="1.0.0")
_model: SparseTextEmbedding | None = None


def get_model() -> SparseTextEmbedding:
    global _model
    if _model is None:
        _model = SparseTextEmbedding(model_name=MODEL_NAME)
    return _model


class EmbedRequest(BaseModel):
    input: List[str] = Field(min_length=1)


class SparseVector(BaseModel):
    indices: List[int]
    values: List[float]


class UsageStats(BaseModel):
    text_count: int
    active_terms: int
    char_count: int


class EmbedResponse(BaseModel):
    embeddings: List[SparseVector]
    model: str
    usage: UsageStats


@app.get("/health")
def health() -> dict:
    return {"ok": True, "model": MODEL_NAME}


@app.post("/v1/embed", response_model=EmbedResponse)
def embed(req: EmbedRequest) -> EmbedResponse:
    texts = [t if (t and str(t).strip()) else " " for t in req.input]
    vectors = []
    active_terms = 0
    char_count = 0
    for text in texts:
        char_count += len(text)
    for emb in get_model().embed(texts):
        indices = emb.indices.tolist()
        active_terms += len(indices)
        vectors.append(
            SparseVector(
                indices=indices,
                values=[float(v) for v in emb.values.tolist()],
            )
        )
    return EmbedResponse(
        embeddings=vectors,
        model=MODEL_NAME,
        usage=UsageStats(
            text_count=len(texts),
            active_terms=active_terms,
            char_count=char_count,
        ),
    )

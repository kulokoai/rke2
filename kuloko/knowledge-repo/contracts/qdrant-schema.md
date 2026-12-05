# Qdrant Schema and Query Contract

## Collection

- Name: `rag-docs`
- Vector config:
  - `size: 768`
  - `distance: Cosine`

Created via helper flow:

- `PUT /collections/rag-docs`
- body:
  - `{ "vectors": { "size": 768, "distance": "Cosine" }, "sparse_vectors": { "sparse": { "modifier": "idf" } } }`

Optional text payload index setup:

- `PUT /collections/rag-docs/index`
- body:
  - `{ "field_name": "text", "field_schema": "text" }`

## Upsert Contract

Endpoint:

- `PUT /collections/rag-docs/points`

Flow writes one point per chunk:

```json
{
  "points": [
    {
      "id": "uuid",
      "vector": [0.01, 0.02],
      "sparse_vectors": {
        "sparse": { "indices": [1, 42], "values": [0.22, 0.8] }
      },
      "payload": {
        "text": "<chunk text>",
        "source": "invoice-page-1.pdf",
        "chunk_index": 0,
        "chunk_type": "full|fragment",
        "doc_id": "<document id from the control-plane Postgres>"
      }
    }
  ]
}
```

Point ID generation:

- Deterministic SHA-256 UUID: `SHA-256(collection + ':' + source + ':' + chunk_index)` formatted as a UUID string
- Hash input: `rag-docs:<filename>:<chunk_index>` (general) or `rag-code:<filename>:<chunk_index>` (code)
- UUID format: first 32 hex chars of the SHA-256 digest, split as `8-4-4-4-12`
- Same file + same chunk position = same point ID = upsert is idempotent
- Requires `crypto` module in Node-RED function node `libs`
- Legacy: older points may have integer IDs from the previous `Date.now() * 1000 + chunk_index` scheme; Qdrant supports mixed ID types

## Search Contract

Endpoint pattern:

- `POST /collections/rag-docs/points/{{qdrant_mode}}`

Modes used:

- `search` for vector retrieval
- `scroll` for broad recall in deterministic billing totals

Hybrid retrieval (default when `HYBRID_SPARSE_ENABLED=1`):

- **Dense:** Ollama `nomic-embed-text` → default Qdrant vector (768-d cosine)
- **Sparse:** CPU `sparse-embed` sidecar (`Qdrant/bm25`) → `sparse_vectors.sparse` with IDF modifier
- **Query:** single `POST /collections/{name}/points/query` with prefetch + RRF fusion

Legacy dual dense search (payload keyword filter + Node-RED RRF) applies when `HYBRID_SPARSE_ENABLED=0`.

`doc_id` links each chunk to its document row in the control-plane Postgres (SQLite was retired in WP6). Backfill legacy dense-only points with `scripts/backfill-qdrant-sparse.cjs`.

## Required Payload Fields for RAG

The prompt builder expects these payload keys to exist in results:

- `payload.text`
- `payload.source`
- `payload.chunk_index`
- optional `payload.chunk_type`
- optional `payload.doc_id` (control-plane Postgres document id; recommended for reconciliation and filtered delete)

## Upgrade Recommendations

- Add metadata fields:
  - `doc_id` — **done at ingest** (see `patch-flows-ingest-integrity.cjs`). No backfill path for legacy points: `reconcile-qdrant-doc-ids.cjs` was removed because it read the retired SQLite `Document` table. Re-ingest, or reimplement it against Postgres.
  - `uploaded_at`
  - `tenant_id` (if multi-tenant)
  - `doc_type`
- Move from time-based IDs to deterministic IDs:
  - hash of `source + chunk_index + text_hash`
- Add filters for tenant/source/date scoped retrieval.

# Extension Backlog

## Prioritization Framework

- **P0**: reliability/data integrity risk
- **P1**: major product capability
- **P2**: optimization and quality improvements

## P0 Reliability

## 1) ✅ Idempotent indexing with deterministic point IDs

- Status: **Done** — SHA-256(collection:source:chunk_index) UUID in both `aaa004buildqdrant` and `code013buildqdrant`
- Why:
  - Prevent duplicate vectors and ensure safe retries.
- Scope:
  - Replace time-based IDs with content-derived IDs.
- Acceptance:
  - Reprocessing same file does not create duplicate points.
- Files changed:
  - `appliance/ragtiny.json` (authoritative flow)
  - `scripts/patch-flows-idempotent-ids.cjs` (patch for `flows.json`)
  - `knowledge-repo/contracts/qdrant-schema.md` (updated contract)

## 2) Upsert verification gate before file move

- Status: **Done** — `aaa005bverifyupsert` + failed/ routing in `patch-flows-ingest-integrity.cjs`
- Why:
  - Avoid false “processed” state when indexing failed.
- Scope:
  - Inspect Qdrant response and count failed chunks.
- Acceptance:
  - Any failed chunk routes file to `failed/`.

## 3) Durable ingest lock and status store

- Why:
  - In-memory lock lost on restart.
- Scope:
  - Introduce Redis/SQLite for lock + file lifecycle state.
- Acceptance:
  - Restart does not duplicate inflight files.

## P1 Product Features

## 4) Metadata-aware retrieval filters

- Why:
  - Precision and tenant/domain controls.
- Scope:
  - Store `doc_type`, `uploaded_at`, optional `tenant_id`.
  - Add filter support in `/query`.
- Acceptance:
  - Query can limit by metadata criteria.

## 5) Source-grounded citations in every answer

- Why:
  - Trust and traceability.
- Scope:
  - Return top source chunks and scores in response payload.
- Acceptance:
  - Every answer includes machine-readable source list.

## 6) Async job API for upload/ingest lifecycle

- Why:
  - Upload success currently does not mean indexed success.
- Scope:
  - Return job ID from `/upload`, add `/jobs/:id`.
- Acceptance:
  - Client can observe full state: uploaded -> split -> indexed|failed.

## P2 Quality and Performance

## 7) Adaptive chunking per document class

- Why:
  - One-size chunking underperforms across invoices/manuals/forms.
- Scope:
  - Tune MAX/OVERLAP by doc type.
- Acceptance:
  - Improved retrieval hit quality in eval set.

## 8) Retrieval quality eval harness

- Why:
  - Need measurable regressions/progress.
- Scope:
  - Gold query set + target citations + score reporting.
- Acceptance:
  - CI check reports retrieval quality deltas.

## 9) Model fallback + SLA policies

- Why:
  - Large models may fail/time out.
- Scope:
  - Fallback chain and timeout classes by query type.
- Acceptance:
  - Query API meets defined latency/error budgets.

## Suggested Execution Order

1. P0 items 1-3
2. P1 item 6
3. P1 items 4-5
4. P2 items 7-9

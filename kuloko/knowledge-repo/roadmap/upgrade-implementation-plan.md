# Upgrade Implementation Plan

## Objective

Upgrade the current flow from "working prototype" to "reliable feature platform" without breaking current endpoints.

## Phase 1: Reliability Foundation (1-2 weeks)

## Deliverables

- Deterministic Qdrant point IDs
- Upsert success validation gate
- Durable ingest locks/status persistence
- Structured error taxonomy in logs

## Suggested Approach

1. Introduce a shared utility function node pattern for:
   - id generation
   - status transitions
   - standardized error envelope
2. Add a persistent store (Redis or SQLite) with keys:
   - `ingest:lock:<filename>`
   - `ingest:job:<filename>`
3. Update success/failure branches to read/write durable status.

## Exit Criteria

- Re-ingesting same file is idempotent.
- No file reaches `processed/` if any chunk upsert fails.
- Restart during ingestion does not duplicate or orphan jobs.

## Phase 2: Product Capability (1-2 weeks)

## Deliverables

- Metadata filters in query API
- Standardized source citations in all responses
- Upload/ingest job status endpoint contract

## Suggested Approach

1. Expand chunk payload schema in Qdrant.
2. Extend `/query` request schema with optional metadata filters.
3. Return `sources` for both direct and LLM-generated answers.
4. Add job IDs to `/upload` and track state transitions.

## Exit Criteria

- Query supports filterable retrieval.
- Every response has traceable sources.
- Clients can poll ingestion status.

## Phase 3: Quality and Scale (ongoing)

## Deliverables

- Retrieval eval harness
- Adaptive chunking policy
- Model fallback and latency budget controls

## Exit Criteria

- Regression tests for retrieval quality exist.
- Documented SLOs for answer latency and failure rate.
- Runtime knobs can tune cost/performance without code edits.

# Failure Modes

## Ingestion Stage Failures

## 1) Invalid filename in pending

Symptom:

- Warn log: invalid pending filename.

Cause:

- Empty, path traversal, or slash-containing name.

Impact:

- File skipped; no indexing.

Mitigation:

- Enforce safe naming upstream.
- Add quarantine folder for invalid names.

## 2) Docling convert response missing `task_id`

Symptom:

- Error log from task-id check function.

Impact:

- Routed to failure branch and moved to `failed/`.

Mitigation:

- Validate Docling contract version.
- Add retries for transient 5xx.

## 3) Poll network errors (`ECONNREFUSED`, `ECONNRESET`)

Current behavior:

- Retries up to 6 times.
- On exhaustion -> failure path.

Risk:

- Temporary outages can move otherwise good files to `failed/`.

Mitigation:

- Increase retry budget with exponential backoff.
- Add service health gate before processing next files.

## 4) Empty conversion result text

Symptom:

- Warning: no md/text content.

Impact:

- File treated as failed and moved.

Mitigation:

- Keep OCR enabled (already enabled).
- Add alternative parser fallback for problematic PDFs.

## 5) Embedding response malformed

Symptom:

- No `embedding` in payload.

Impact:

- Upsert stage drops message.

Mitigation:

- Add explicit error path and file failure routing for embed errors.
- Add retry and dead-letter queue.

## 6) Qdrant upsert failures not escalated

Symptom:

- Upsert response may contain error but flow does not hard-fail.

Impact:

- Source file may still move to processed despite partial index failure.

Mitigation:

- Validate upsert status and success count before last-chunk move.

## Query Stage Failures

## 7) Retrieval returns no results

Current behavior:

- Returns `No matching documents.` for non-billing path.

Mitigation:

- Add fallback to broader search (`scroll`) with low confidence marker.

## 8) Generation errors/timeouts

Current behavior:

- `format response` emits detailed diagnostic in `answer`.

Mitigation:

- Add model fallback and timeout-specific user messages.

## Upload Stage Failures

## 9) Upload succeeds but split fails

Current behavior:

- HTTP response already sent as success.
- Split error only visible in debug logs.

Mitigation:

- Introduce async job tracking and client-visible processing status.

## Cross-Cutting Risks

- In-memory lock state can be lost on restart.
- Time-based point IDs can collide under high throughput.
- No tenant isolation in index schema.

## Priority Fixes

1. Harden Qdrant upsert success checks.
2. Add durable ingest job status and idempotent IDs.
3. Expose upload/ingest lifecycle status API.

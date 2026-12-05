# Runbook

## Daily Operational Checks

- Confirm Node-RED flow is deployed and healthy.
- Verify service reachability:
  - Docling
  - Ollama
  - Qdrant
- Check folder health:
  - `landing/`, `pending/`, `processed/`, `failed/`

## Index Setup Procedure

When starting from empty Qdrant:

1. Trigger `Create Qdrant Collection` inject node.
2. Confirm debug output reports success for:
   - collection create
   - text payload index create

Optional reset:

1. Trigger `Delete Qdrant Collection`.
2. Re-run create sequence.

## Ingestion Validation Procedure

1. Place test PDF or page PDFs into `pending/`.
2. Wait for scheduler (up to 60s) or manually trigger ingestion entry.
3. Confirm logs/debug:
   - task_id generated
   - status reaches success
   - chunking message appears
   - qdrant upsert responses are OK
4. Confirm source file moved to `processed/`.

Failure expectation:

- If conversion/embedding/upsert fails, file should land in `failed/`.

## Query Validation Procedure

1. Send `POST /query` with simple known fact question.
2. Validate response has:
   - `answer` string
   - `model` value
3. Send billing-total style query.
4. Validate deterministic answer and optional source list.

## Upload Validation Procedure

1. Send `POST /upload` with a PDF file.
2. Expect immediate success JSON.
3. Confirm file written to `landing/`.
4. Confirm page-split files appear in `pending/`.

## Recommended Monitoring Signals

- Size of `pending/` over time (ingest lag).
- Size of `failed/` over time (error trend).
- Docling task success/failure ratio.
- Ollama embed/generate latency.
- Qdrant upsert success ratio.

## Incident Triage Order

1. External service health (Docling/Ollama/Qdrant).
2. Filesystem permissions and disk space.
3. Flow debug/warn errors around failed branch.
4. Query endpoint response quality and timeouts.

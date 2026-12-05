# Node-RED Handover: Document Ingestion Hub

## Summary

The UI now includes a Document Ingestion Hub for:

- Browser drag/drop uploads.
- Admin/superuser configuration of appliance-visible local folders.
- Admin/superuser configuration of appliance-visible network or mapped locations.
- Manual Test Access and Run Now actions.
- Display of ingestion source status and audit history.

The UI stores source configuration and audit/check history in SQLite. Node-RED must implement the backend execution layer for folder validation, manual scans, scheduled scans, and indexing.

## Ownership Boundary

### UI / Next.js Owns

- Authentication and role checks.
- Source configuration records.
- User-facing source status cards.
- Audit trail display.
- Calling Node-RED through backend provider endpoints.
- Deterministic mock fallback while Node-RED endpoints are not available.

### Node-RED Owns

- Accessing local and network paths from the appliance/service account.
- Validating folder reachability.
- Enumerating eligible files.
- Running Docling conversion, embedding, and Qdrant upsert.
- Creating/updating/disabling scheduled jobs.
- Returning per-run counts and safe status messages.
- Backend logs and trace IDs.

## UI Calls Into Node-RED

The UI calls `NEXT_PUBLIC_API_BASE_URL`, defaulting to `http://localhost:1880`.

Required Node-RED endpoints:

- `POST /upload`
- `POST /ingestion/sources/validate`
- `POST /ingestion/sources/run`
- `POST /ingestion/sources/schedule`

Full payloads and response shapes are documented in `knowledge-repo/contracts/document-ingestion-backend-api.md`.

## Required Response Contract

Validation and scan endpoints should return:

```json
{
  "ok": true,
  "backendRunId": "scan_01hza...",
  "message": "Scan completed.",
  "filesDiscovered": 42,
  "filesAdded": 3,
  "filesUpdated": 2,
  "filesSkipped": 37,
  "filesFailed": 0
}
```

The UI stores these values in `IngestionSourceCheck` and `IngestionEvent`. Counts must be integers.

## Source Configuration Payload

Example UI payload:

```json
{
  "sourceId": "clx...",
  "enabled": true,
  "name": "Policy folder",
  "sourceType": "mapped_location",
  "path": "\\\\server\\share\\policies",
  "scheduleMode": "daily",
  "scheduleExpression": "02:00",
  "intervalMinutes": null
}
```

Allowed values:

- `sourceType`: `local_folder`, `mapped_location`
- `scheduleMode`: `manual`, `interval`, `daily`, `weekly`

## Recommended Node-RED Flow Design

### 1. Shared Payload Validation Function

Validate:

- Required fields.
- Allowed `sourceType`.
- Allowed `scheduleMode`.
- Path is non-empty.
- Path is within allowed roots or mounted shares.
- Path does not include traversal or disallowed shell characters.

Do not accept network credentials from the UI.

### 2. Validate Path Flow

Endpoint: `POST /ingestion/sources/validate`

Steps:

- Parse JSON body.
- Validate payload and path policy.
- Check path exists and is readable by the Node-RED service account.
- Enumerate eligible files, preferably with recursion limits.
- Return `filesDiscovered`, with added/updated/skipped/failed counts set to `0` unless known.

### 3. Manual Run Flow

Endpoint: `POST /ingestion/sources/run`

Steps:

- Parse JSON body.
- Validate payload and path policy.
- Enumerate eligible files.
- For each eligible file, run the existing Docling -> chunk -> embed -> Qdrant flow.
- Use stable IDs or content hashes to skip unchanged files and avoid duplicate Qdrant points.
- Return discovered/added/updated/skipped/failed counts.

### 4. Schedule Upsert Flow

Endpoint: `POST /ingestion/sources/schedule`

Steps:

- If `enabled=false` or `scheduleMode=manual`, disable/remove scheduled job for `sourceId`.
- If `interval`, schedule by `intervalMinutes`.
- If `daily`, schedule by `scheduleExpression` such as `02:00`.
- If `weekly`, schedule by `scheduleExpression` such as `Mon 02:00`.
- Scheduled job execution should call the same internal scan logic as Run Now.

### 5. Direct Upload Flow

Endpoint: `POST /upload`

Keep the current browser upload path working. The UI forwards multipart form data with field `file`. Return JSON with at least:

```json
{
  "ok": true,
  "message": "Upload accepted.",
  "backendRunId": "upload_01hza..."
}
```

## Idempotency Requirements

Manual and scheduled scans should not duplicate documents in Qdrant.

Recommended document identity:

- `sourceId`
- normalized file path
- file size
- modified timestamp
- optional content hash

Recommended Qdrant payload additions:

- `source_id`
- `source_name`
- `source_type`
- `source_path`
- `document_path`
- `document_name`
- `content_hash`
- `mtime`
- `backend_run_id`

## Logging Requirements

Every validate, run, scheduled run, and upload should log:

- `backendRunId`
- `sourceId` when applicable
- `sourceType`
- normalized path or uploaded file name
- start time and end time
- discovered/added/updated/skipped/failed counts
- failure reason and error code

Logs must not include credentials, raw extracted document text, embeddings, or sensitive document content.

## Error Response Shape

Use non-2xx responses for real failures:

```json
{
  "ok": false,
  "message": "Path is not reachable from the appliance service account.",
  "errorCode": "PATH_UNREACHABLE"
}
```

Recommended error codes:

- `INVALID_SOURCE_TYPE`
- `INVALID_PATH`
- `PATH_NOT_ALLOWED`
- `PATH_UNREACHABLE`
- `PERMISSION_DENIED`
- `UNSUPPORTED_FILE_TYPE`
- `FILE_TOO_LARGE`
- `SCAN_TIMEOUT`
- `DOC_CONVERSION_FAILED`
- `EMBEDDING_FAILED`
- `QDRANT_UPSERT_FAILED`
- `BACKEND_UNAVAILABLE`

## Backend Acceptance Test Checklist

- Validate a reachable local folder and confirm `ok=true`.
- Validate an unreachable local folder and confirm a safe non-2xx error.
- Validate a reachable network/mapped location using the service account.
- Run Now on a folder with mixed supported/unsupported files.
- Run Now twice and confirm unchanged files are skipped or updated idempotently, not duplicated.
- Configure `manual` schedule and confirm no scheduled job runs.
- Configure `interval` schedule and confirm the job runs repeatedly.
- Configure `daily` and `weekly` schedules and confirm the job registration is correct.
- Disable a source and confirm its scheduled job stops.
- Upload a file through `POST /upload` and confirm existing ingestion still works.
- Confirm UI Audit Trail shows realistic counts after Test Access and Run Now.

## Open Coordination Items

- Decide whether Node-RED will store schedule state in memory, local context, filesystem, or a durable store.
- Decide whether `daily`/`weekly` expressions remain simple strings or become cron expressions.
- Decide allowed folder roots/mounts for production deployments.
- Decide max recursion depth, file size limits, and supported extensions.
- Decide whether scheduled run results should be pushed back to the UI in future, or remain visible only when UI polls backend status in a later version.

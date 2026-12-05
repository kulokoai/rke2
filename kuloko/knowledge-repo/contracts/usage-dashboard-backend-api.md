# Usage Dashboard Backend API Contract

## Purpose

This document defines backend endpoints required for the `/dashboard/usage` experience in the UI.
The frontend currently reads what it can from SQLite telemetry and uses deterministic mocks when backend data is unavailable.

## Authentication

- All endpoints are backend-to-backend integrations consumed by Next.js admin APIs.
- Frontend users never call these endpoints directly.
- Requests from Next.js should use service credentials or mutual network trust.

## Endpoint 1: System Utilization (Required)

- **Method:** `GET`
- **Path:** `/metrics/system/current`
- **Description:** Returns current host utilization metrics (no history required).

### Response

```json
{
  "cpuPercent": 38,
  "ramPercent": 62,
  "diskPercent": 44,
  "capturedAt": "2026-04-23T16:20:00.000Z"
}
```

### Notes

- Values must be percentages between `0` and `100`.
- Data should represent appliance-level current state.

## Endpoint 2: Indexing Sources (Required)

- **Method:** `GET`
- **Path:** `/metrics/indexing/sources`
- **Description:** Returns source-level indexing summaries.

### Response

```json
[
  {
    "sourceLabel": "Upload center",
    "sourceType": "direct_upload",
    "status": "healthy",
    "indexedDocuments": 4821,
    "lastIndexedAt": "2026-04-23T15:45:00.000Z"
  },
  {
    "sourceLabel": "\\\\server\\policy-library",
    "sourceType": "mapped_location",
    "status": "warning",
    "indexedDocuments": 312,
    "lastIndexedAt": "2026-04-23T12:10:00.000Z"
  }
]
```

### Notes

- `status` must be one of: `healthy`, `warning`, `error`.
- `sourceType` should align with frontend enum expectations:
  - `direct_upload`
  - `mapped_location`
  - `api_ingest`

## Endpoint 3: Query Execution Telemetry (Optional but Recommended)

- **Method:** `POST`
- **Path:** `/metrics/query-events`
- **Description:** Optional endpoint to enrich frontend query telemetry with backend execution details.

### Request

```json
{
  "requestId": "q_01hza...",
  "userId": "clx...",
  "startedAt": "2026-04-23T16:00:10.000Z",
  "completedAt": "2026-04-23T16:00:11.250Z",
  "durationMs": 1250,
  "model": "qwen2.5:7b",
  "sourceCount": 3,
  "status": "success",
  "errorMessage": null
}
```

### Notes

- This endpoint is optional because current UI telemetry already logs request/response shape.
- Recommended if precise backend durations and model/source metadata are required.

## Correlation Identifier Requirements

To correlate frontend and backend events, backend should echo and/or log a stable `requestId`:

- Next.js generates `requestId` for each `/api/query` proxy request.
- Backend includes same `requestId` in logs and response metadata.
- Frontend stores `requestId` in `QueryEvent` metadata for cross-system traceability.

## Error Handling Expectations

- Non-2xx responses should include a JSON body with:
  - `errorCode`
  - `message`
  - optional `details`
- Timeouts should be explicit and return `504` where possible.
- For partial source failures, use `status: warning` rather than failing the whole response.

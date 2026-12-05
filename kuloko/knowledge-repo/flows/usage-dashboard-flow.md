# Usage Dashboard Data Flow

## Overview

The usage dashboard combines three telemetry paths:

1. **Database telemetry (primary):** events written by Next.js route handlers and auth callbacks.
2. **Backend telemetry (optional):** appliance metrics and indexing summaries from backend services.
3. **Mock telemetry (fallback):** deterministic values used when backend telemetry is unavailable.

## Flow Steps

1. User performs actions in UI (login, query, upload, message creation).
2. Next.js APIs and auth callbacks write telemetry rows into SQLite:
   - `AuditEvent`
   - `QueryEvent`
   - `SessionFact`
   - `IngestionEvent`
3. Admin dashboard calls `/api/admin/usage/*`.
4. Usage service aggregates DB records for KPIs and trend charts.
5. Service attempts backend adapters for system/indexing metrics.
6. If backend adapters are unavailable, service uses deterministic mock providers.
7. API responses include source provenance for each metric set (`db`, `backend`, `mock`).

## Ownership Boundaries

- **Frontend/Next.js owner:** route instrumentation, SQLite schema, usage aggregation, fallback behavior.
- **Backend owner:** appliance metrics and indexing telemetry APIs, query correlation metadata.

## Failure Behavior

- Telemetry writes are best-effort and must never block request success paths.
- Backend fetch failures should degrade to mock data where defined.
- Dashboard must still render with partial data and explicit source labels.

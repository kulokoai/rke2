# Usage Dashboard QA Checklist

## Access and Security

- [ ] Unauthenticated user navigating to `/dashboard/usage` is redirected to login.
- [ ] Authenticated non-admin user navigating to `/dashboard/usage` is redirected to `/`.
- [ ] Admin user can load `/dashboard/usage`.
- [ ] `/api/admin/usage/*` returns `401` for unauthenticated and `403` for non-admin users.

## Data and UI Rendering

- [ ] KPI cards render totals for sessions, queries, indexed docs/sources.
- [ ] Query trend chart loads with both `daily` and `weekly` views.
- [ ] Changing range (`30d`, `12w`) reloads trend data and updates labels.
- [ ] Per-user activity table renders sorted users and last activity timestamps.
- [ ] Indexed sources table renders source type, status, docs, and last indexed.
- [ ] System utilization cards render CPU/RAM/Disk with progress bars.

## Provenance and Fallbacks

- [ ] Summary/trend/per-user metrics report `source=db`.
- [ ] System metrics show `source=mock` when backend metrics endpoint is not configured.
- [ ] Indexing metrics show `source=backend` only if backend adapter responds.
- [ ] If DB indexing data exists, indexing table reports `source=db`.

## Event Instrumentation

- [ ] Successful login writes `AuditEvent(login_success)` and creates/refreshes `SessionFact`.
- [ ] Failed login writes `AuditEvent(login_failure)`.
- [ ] Query request writes `QueryEvent` and corresponding query audit events.
- [ ] Upload request writes `AuditEvent(upload_*)` and `IngestionEvent`.
- [ ] Message creation writes `AuditEvent(message_created)`.

## Reliability

- [ ] Telemetry write failures do not break user-facing API responses.
- [ ] Refresh button reloads dashboard and updates `generatedAt` timestamps.
- [ ] Empty-state behavior remains valid when there are zero telemetry rows.

# Usage Dashboard Gap Register

## Metric Coverage Matrix

| Metric | Current Source | Status | Backend Needed |
|---|---|---|---|
| Total sessions | SQLite `SessionFact` | Implemented | No |
| Active sessions | SQLite `SessionFact` (`status=active`, recent heartbeat) | Implemented | No |
| Total queries | SQLite `QueryEvent` | Implemented | No |
| Query trends (daily/weekly) | SQLite `QueryEvent` | Implemented | No |
| Per-user query/session stats | SQLite `User` + `QueryEvent` + `SessionFact` | Implemented | No |
| Indexed documents | SQLite `IngestionEvent` sum(`indexedDocumentDelta`) | Implemented | Optional validation |
| Indexed sources | SQLite `IngestionEvent` distinct `sourceLabel` | Implemented | Optional validation |
| Source health/status table | SQLite `IngestionEvent` latest-by-source with fallback | Partial | Recommended |
| CPU utilization | Mock provider fallback | Missing real backend source | Yes |
| RAM utilization | Mock provider fallback | Missing real backend source | Yes |
| Disk utilization | Mock provider fallback | Missing real backend source | Yes |
| Backend query execution latency/model/source count | Frontend proxy-derived only | Partial fidelity | Recommended |

## Notes

- Any dashboard card/table backed by non-database data must expose its provenance as `source: mock | backend | db`.
- Until backend endpoints are available, the UI must continue rendering deterministic mock values for system utilization and source-level metrics when DB data is absent.
- Backend contracts are documented in `usage-dashboard-backend-api.md`.

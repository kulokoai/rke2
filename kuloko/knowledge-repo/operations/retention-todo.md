# Audit Log Retention — Deferred Task

The following tables grow unbounded today and will be the first scaling
problem at TB-scale corpus. Retention policy is **deferred** to a future task
but documented here so the size growth doesn't surprise us.

## Tables that need retention policy

| Table              | Growth driver                              | Suggested retention |
|--------------------|--------------------------------------------|---------------------|
| `AuditEvent`       | Every user action (login, query, upload)   | 90 days hot, archive after |
| `QueryEvent`       | Every chat query                           | 90 days hot, aggregates kept indefinitely |
| `IngestionEvent`   | Every upload + scan + sync                 | 180 days hot |
| `IngestionAttempt` | Every ingestion pass per Document          | Keep last 5 per Document, prune older |
| `IngestionSourceCheck` | Every folder-source check              | 90 days |
| `SessionFact`      | Every login session                        | 30 days after session ended |

## When to implement

When any of:
- Total row count across these tables > 10M
- `dev.db` size > 5 GB
- Visibly slow Documents page (>500ms p95)
- Operator complaint

## Implementation sketch

1. Add env var `AUDIT_LOG_RETENTION_DAYS` (default disabled / 0 = no pruning).
2. Add `scripts/prune-audit-logs.cjs` — Prisma deleteMany with createdAt cutoff,
   batched 1000 rows at a time to avoid long write locks.
3. Add a runbook entry for "running the prune".
4. Optionally wire to a cron / pg_cron / scheduled GitHub action.
5. For `IngestionAttempt`: keep last N per Document (window function on Postgres,
   subquery on SQLite).

## What NOT to do

- Don't prune `Document` rows. Those are the canonical catalog.
- Don't prune `IngestionAttempt` rows that belong to a `failed` Document
  (they're the only debugging trail).
- Don't prune `User`-owned data without explicit consent / GDPR workflow.

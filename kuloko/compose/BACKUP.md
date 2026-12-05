# Kuloko appliance — backup & restore (Phase 0, WP7)

Drill last executed and verified: **2026-07-05** on MUBAI (all commands below
were run for real; restore counts confirmed). Backups land in `~/kuloko/backups/`
(gitignored — dumps contain password hashes; treat them as secrets and move
them off-box).

## What to back up

| Data | Where | How |
|---|---|---|
| **Control-plane DB** (users, groups, permissions, audit log, conversations, ingestion events) | `kuloko-db` / volume `pgdata` | `pg_dump` (below) — THE critical backup |
| Control-plane roles | same instance | `pg_dumpall --globals-only` |
| **Mike's Postgres** (`rag`) | `kuloko-postgres` / `postgres_data` | `pg_dump` (below). NOTE: empty by design in the as-built stack (the old UI used SQLite); dump is ~800 bytes. Kept in the drill so the habit exists when Phase 1 starts using it. |
| **MinIO object store** (reports/exports/uploads/system) | volume `miniodata` | volume tar (below) |
| Documents + pipeline files | volume `shared` (rag-files/*) | same volume-tar pattern (large; schedule separately) |
| Qdrant vectors | volume `qdrant_data` | same pattern, or re-ingest from `shared` |
| Redis | `redisdata` | **not backed up** — sessions/rate-limit state only, safe to lose |
| Dormant legacy SQLite | `cxo_ui_data:/data/db.sqlite` | retired in WP6; the last writer (the flow's token-telemetry relay) was closed in WP7, so nothing opens it now. Archive once with the command below, then it may be deleted at the operator's discretion — never automatically. |

## Backup (run as-is)

```bash
cd ~/kuloko && mkdir -p backups && TS=$(date +%Y%m%d-%H%M%S)

# 1. Control plane: roles + full DB (custom format → selective restore works)
docker exec kuloko-db pg_dumpall -U kuloko_admin --globals-only > backups/kuloko-db-globals-$TS.sql
docker exec kuloko-db pg_dump -U kuloko_admin -Fc kuloko > backups/kuloko-db-$TS.dump

# 2. Mike's Postgres (rag)
docker exec kuloko-postgres pg_dump -U root -Fc rag > backups/rag-db-$TS.dump

# 3. MinIO volume snapshot (live-safe for the appliance's write rates)
docker run --rm -v kuloko_miniodata:/data:ro -v ~/kuloko/backups:/backup \
  alpine tar czf /backup/miniodata-$TS.tar.gz -C /data .

# 4. (once) archive the dormant legacy SQLite before deciding its fate
docker run --rm -v kuloko_cxo_ui_data:/data:ro -v ~/kuloko/backups:/backup \
  alpine tar czf /backup/legacy-ui-sqlite-$TS.tar.gz -C /data .
```

## Restore

**Control plane** (verified 2026-07-05: `users=9 permissions=21 audit_rows=431`
after restore into a scratch DB):

```bash
# Fresh box: bring up kuloko-db first (deploy.sh creates the role), then:
docker exec kuloko-db psql -U kuloko_admin -d kuloko -c "CREATE DATABASE kuloko_restore"
docker exec -i kuloko-db pg_restore -U kuloko_admin -d kuloko_restore --no-owner < backups/kuloko-db-<TS>.dump
# Verify before switching:
docker exec kuloko-db psql -U kuloko_admin -d kuloko_restore -c "SELECT count(*) FROM users"
# Then either repoint (rename DBs) or restore straight into 'kuloko' on an
# empty instance. Re-run grants if roles were recreated:
docker exec -i kuloko-db psql -U kuloko_admin -d postgres < backups/kuloko-db-globals-<TS>.sql
```

**Mike's rag**: same pattern against `kuloko-postgres` with `-U root`.

**MinIO volume** (verified: bucket dirs `exports/ reports/ system/ uploads/`
present after extraction):

```bash
docker compose -p kuloko stop minio
docker run --rm -v kuloko_miniodata:/data -v ~/kuloko/backups:/backup \
  alpine sh -c "rm -rf /data/* && tar xzf /backup/miniodata-<TS>.tar.gz -C /data"
docker compose -p kuloko start minio
```

## Cadence recommendation (production)

Nightly cron of the backup block + copy off-box (the appliance is the thing
being protected — a backup on the appliance is not a backup). Weekly restore
drill into a scratch DB with the verify queries above. Full-volume snapshots
(shared, qdrant_data) weekly or before any upgrade.

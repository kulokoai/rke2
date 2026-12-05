#!/usr/bin/env bash
# Prune unbounded SQLite event tables (AuditEvent, IngestionEvent) so the
# rag-ui DB stays small. Deletes rows older than RETENTION_DAYS in short
# batched transactions (the app stays responsive; busy_timeout handles
# concurrent rag-ui writes).
#
# Installed as a cron entry by auto/deploy.sh (see /etc/cron.d/rag-maintenance).
# Safe to run manually:
#   ./auto/retention.sh
#
# Env overrides:
#   RAG_DATA_ROOT     default /mnt/data
#   SQLITE_DB         default ${RAG_DATA_ROOT}/cxo-ui/db.sqlite
#   RETENTION_DAYS    default 90
#   RETENTION_TABLES  default "AuditEvent IngestionEvent"
set -euo pipefail

PATH="/usr/local/bin:/usr/bin:/bin:${PATH}"
RAG_DATA_ROOT="${RAG_DATA_ROOT:-/mnt/data}"
SQLITE_DB="${SQLITE_DB:-${RAG_DATA_ROOT}/cxo-ui/db.sqlite}"
RETENTION_DAYS="${RETENTION_DAYS:-90}"
RETENTION_TABLES="${RETENTION_TABLES:-AuditEvent IngestionEvent}"

if [[ ! -f "$SQLITE_DB" ]]; then
  echo "[retention] SQLite DB not found at ${SQLITE_DB} — nothing to do."
  exit 0
fi

python3 - "$SQLITE_DB" "$RETENTION_DAYS" $RETENTION_TABLES <<'PYEOF'
import sqlite3, sys, time

db_path = sys.argv[1]
days = int(sys.argv[2])
tables = sys.argv[3:]

conn = sqlite3.connect(db_path, timeout=60)
conn.execute("PRAGMA busy_timeout = 30000")

# Prisma may store DateTime as ISO-8601 text or unix-epoch milliseconds
# depending on version; handle both so the cutoff comparison is always valid.
cutoff_ms = int((time.time() - days * 86400) * 1000)
cutoff_txt = time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(time.time() - days * 86400))

for table in tables:
    row = conn.execute(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone()
    if not row or row[0] == 0:
        print(f"[retention] table {table} not found — skipping")
        continue
    total = 0
    while True:
        # Batched deletes keep each transaction short so rag-ui never blocks long.
        cur = conn.execute(
            f'DELETE FROM "{table}" WHERE id IN ('
            f'  SELECT id FROM "{table}" WHERE'
            f"    (typeof(createdAt) IN ('integer','real') AND createdAt < ?)"
            f"    OR (typeof(createdAt) = 'text' AND createdAt < ?)"
            f"  LIMIT 5000)",
            (cutoff_ms, cutoff_txt),
        )
        conn.commit()
        if cur.rowcount <= 0:
            break
        total += cur.rowcount
    print(f"[retention] {table}: deleted {total} rows older than {days}d")

# Fold the WAL back into the main file so the on-disk size reflects the prune.
conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
conn.close()
print("[retention] done")
PYEOF

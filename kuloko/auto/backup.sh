#!/usr/bin/env bash
# Nightly backup of the expensive-to-recreate state:
#   - Qdrant collection (rag-docs) via the snapshot API
#   - kuloko-db control plane (users, groups, permissions, audit log, sessions' source of
#     truth, document governance) via pg_dump
#   - legacy rag-ui SQLite DB, only if one still exists on disk (pre-kuloko-api installs)
#
# Source PDFs under shared/rag-files are NOT backed up here — they are inputs
# that already exist outside the appliance; re-ingest recreates Qdrant state.
#
# Installed as a cron entry by auto/deploy.sh (see /etc/cron.d/rag-maintenance).
# Safe to run manually at any time:
#   ./auto/backup.sh
#
# Env overrides:
#   RAG_DATA_ROOT      default /mnt/data
#   BACKUP_ROOT        default /mnt/backup
#   BACKUP_KEEP_DAYS   default 7  (older backup dirs are pruned)
#
# NOTE: default /mnt/backup should be a separate mount or disk from RAG_DATA_ROOT
# when possible. For real disaster protection, rsync ${BACKUP_ROOT} offsite periodically.
set -euo pipefail

PATH="/usr/local/bin:/var/lib/rancher/rke2/bin:/usr/bin:/bin:${PATH}"
if [[ -z "${KUBECONFIG:-}" ]]; then
  if [[ -r "${HOME}/.kube/config" ]]; then
    export KUBECONFIG="${HOME}/.kube/config"
  elif [[ -r /etc/rancher/rke2/rke2.yaml ]]; then
    export KUBECONFIG=/etc/rancher/rke2/rke2.yaml
  else
    export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
  fi
fi

RAG_DATA_ROOT="${RAG_DATA_ROOT:-/mnt/data}"
BACKUP_ROOT="${BACKUP_ROOT:-/mnt/backup}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"
SQLITE_DB="${SQLITE_DB:-${RAG_DATA_ROOT}/cxo-ui/db.sqlite}"
# Classified collections (rag-unclassified / rag-protected-a/b/c) are included when present.
COLLECTIONS=(rag-docs rag-unclassified rag-protected-a rag-protected-b rag-protected-c faces frdescription)

STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="${BACKUP_ROOT}/${STAMP}"
mkdir -p "$DEST"

echo "[backup] $(date -Is) start -> ${DEST}"

# ── 1. Qdrant collection snapshots (create → download → delete server copy) ──
QDRANT_IP="$(kubectl -n rag get svc qdrant -o jsonpath='{.spec.clusterIP}' 2>/dev/null || true)"
if [[ -z "$QDRANT_IP" ]]; then
  echo "[backup] WARNING: qdrant service not found — skipping vector snapshots."
else
  QDRANT="http://${QDRANT_IP}:6333"
  for c in "${COLLECTIONS[@]}"; do
    if ! curl -fsS --max-time 10 "${QDRANT}/collections/${c}" >/dev/null 2>&1; then
      echo "[backup] collection ${c} not present — skipping."
      continue
    fi
    echo "[backup] snapshotting ${c}..."
    SNAP_NAME="$(curl -fsS --max-time 1800 -X POST "${QDRANT}/collections/${c}/snapshots" \
      | python3 -c 'import sys,json; print(json.load(sys.stdin)["result"]["name"])')"
    if [[ -z "$SNAP_NAME" ]]; then
      echo "[backup] ERROR: snapshot create returned no name for ${c}"
      continue
    fi
    curl -fsS --max-time 3600 -o "${DEST}/${c}.snapshot" \
      "${QDRANT}/collections/${c}/snapshots/${SNAP_NAME}"
    # Remove the server-side copy so snapshots don't accumulate inside the pod.
    curl -fsS --max-time 60 -X DELETE \
      "${QDRANT}/collections/${c}/snapshots/${SNAP_NAME}" >/dev/null || true
    echo "[backup] ${c}: $(du -h "${DEST}/${c}.snapshot" | cut -f1)"
  done
fi

# ── 2. kuloko-db control-plane dump (users / groups / permissions / audit / governance) ──
if kubectl -n rag get deploy kuloko-db >/dev/null 2>&1; then
  echo "[backup] dumping control-plane database (kuloko-db / kuloko)..."
  KULOKO_DUMP="${DEST}/kuloko.pgdump"
  ok=0
  for attempt in 1 2 3; do
    # Local socket connection inside the pod (trust auth); --no-owner keeps the dump restorable
    # into a freshly migrated database.
    if kubectl -n rag exec deploy/kuloko-db -- \
         pg_dump -U kuloko_admin -d kuloko --no-owner --format=custom > "$KULOKO_DUMP"; then
      ok=1
      break
    fi
    echo "[backup] pg_dump attempt ${attempt}/3 failed; retrying in 10s..."
    sleep 10
  done
  if [[ "$ok" == "1" ]]; then
    echo "[backup] kuloko-db: $(du -h "$KULOKO_DUMP" | cut -f1)"
  else
    echo "[backup] ERROR: pg_dump of the control-plane database failed."
    rm -f "$KULOKO_DUMP"
  fi
else
  echo "[backup] WARNING: kuloko-db deployment not found — skipping control-plane dump."
fi

# ── 3. Legacy rag-ui SQLite (only on installs that predate kuloko-api) ──
if [[ -f "$SQLITE_DB" ]]; then
  python3 - "$SQLITE_DB" "${DEST}/db.sqlite" <<'PYEOF'
import sqlite3, sys
src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True, timeout=60)
dst = sqlite3.connect(dst_path)
with dst:
    src.backup(dst)
src.close(); dst.close()
print(f"[backup] legacy sqlite ok: {dst_path}")
PYEOF
fi

# ── 4. Prune old backups ──
find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime "+${BACKUP_KEEP_DAYS}" \
  -exec rm -rf {} + 2>/dev/null || true

echo "[backup] $(date -Is) done. Current backups:"
du -sh "${BACKUP_ROOT}"/*/ 2>/dev/null | tail -n 10 || true

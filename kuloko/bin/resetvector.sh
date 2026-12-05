#!/usr/bin/bash
set -euo pipefail

#Pause ingest
kubectl -n rag scale deployment/node-red --replicas=0
kubectl -n rag get pods -l app=node-red

# Empty and recreate Qdrant
kubectl -n rag run qdrant-reset --rm -i --restart=Never \
  --image=curlimages/curl:latest --command -- \
  sh -c 'curl -s -o /dev/null -w "DELETE rag-docs HTTP %{http_code}\n" -X DELETE http://qdrant:6333/collections/rag-docs'

cd ~/repos/gbox2   # or your clone path
kubectl -n rag delete job qdrant-init --ignore-not-found
kubectl apply -f auto/19-job-qdrant-init.yaml
kubectl -n rag wait --for=condition=complete job/qdrant-init --timeout=300s

# Clear general file queues (include processing + durable callback outbox)
RAG=/mnt/data/shared/rag-files
for d in landing pending processing processed failed meta callback-outbox; do
  echo "Clearing $RAG/$d ..."
  sudo find "$RAG/$d" -mindepth 1 -delete 2>/dev/null || rm -rf "$RAG/$d"/*
done

# Optional: extracted PDF images + Docling scratch
# rm -rf /mnt/data/shared/extracted-images/* /mnt/data/shared/docling-scratch/*

sudo find "$RAG/pending" -maxdepth 1 -type f 2>/dev/null | wc -l    # expect 0
sudo find "$RAG/processed" -maxdepth 1 -type f 2>/dev/null | wc -l  # expect 0

# Reset document metadata and ingestion metrics.
# Live Document/IngestionAttempt rows are in PostgreSQL (rag_documents).
# SQLite still holds legacy Document/Attempt tables plus ingestion events,
# source checks, and ingestion token telemetry — clear both stores.

echo "  Scaling rag-ui to 0 so SQLite/Postgres can be reset..."
kubectl -n rag scale deployment/rag-ui --replicas=0
kubectl -n rag wait --for=delete pod -l app=rag-ui --timeout=120s 2>/dev/null || true

echo "  Clearing Document/IngestionAttempt in PostgreSQL hot store (rag_documents)..."
if ! cat <<'SQL' | kubectl -n rag exec -i deploy/postgres -- sh -c 'psql -U "$POSTGRES_USER" -d rag_documents -v ON_ERROR_STOP=1'
TRUNCATE TABLE "IngestionAttempt", "Document" CASCADE;
SELECT 'Documents remaining:', COUNT(*) FROM "Document";
SELECT 'Ingestion attempts remaining:', COUNT(*) FROM "IngestionAttempt";
SQL
then
  echo "ERROR: PostgreSQL hot-store truncate failed."
  echo "  Ensure database rag_documents exists (deploy.sh step that provisions rag-ui-hot-db)."
  kubectl -n rag scale deployment/rag-ui --replicas=1 || true
  exit 1
fi

echo "  Clearing Document rows and ingestion telemetry in SQLite (pvc-cxo-ui)..."
if ! kubectl -n rag run sqlite-reset-docs --rm -i --restart=Never \
  --image=keinos/sqlite3:3.45.1 \
  --overrides="$(cat <<'EOF'
{
  "spec": {
    "containers": [{
      "name": "sqlite-reset-docs",
      "image": "keinos/sqlite3:3.45.1",
      "command": ["sh", "-c"],
      "args": ["sqlite3 /data/db.sqlite <<'SQL'\nPRAGMA foreign_keys = ON;\nBEGIN IMMEDIATE;\nDELETE FROM IngestionAttempt;\nDELETE FROM Document;\nDELETE FROM IngestionEvent;\nDELETE FROM IngestionSourceCheck;\nDELETE FROM TokenUsageEvent WHERE category IN ('ingestion','bm25_ingestion');\nUPDATE IngestionSource SET status='never_checked', lastMessage=NULL, lastCheckAt=NULL, lastSuccessAt=NULL, lastFailureAt=NULL;\nCOMMIT;\nVACUUM;\nSELECT 'Documents remaining:', COUNT(*) FROM Document;\nSELECT 'Ingestion events remaining:', COUNT(*) FROM IngestionEvent;\nSELECT 'Ingestion attempts remaining:', COUNT(*) FROM IngestionAttempt;\nSQL"],
      "volumeMounts": [{"name": "data", "mountPath": "/data"}]
    }],
    "volumes": [{"name": "data", "persistentVolumeClaim": {"claimName": "pvc-cxo-ui"}}]
  }
}
EOF
)"; then
  echo "ERROR: sqlite-reset-docs pod failed (see 'cannot commit' or mount errors above)."
  kubectl -n rag scale deployment/rag-ui --replicas=1 || true
  exit 1
fi

echo "  Scaling rag-ui back up..."
kubectl -n rag scale deployment/rag-ui --replicas=1
kubectl -n rag rollout status deployment/rag-ui --timeout=300s

# Resume Node-RED
kubectl -n rag scale deployment/node-red --replicas=1
kubectl -n rag rollout status deployment/node-red --timeout=600s
# Verify empty state
# Qdrant
kubectl -n rag run qdrant-check --rm -i --restart=Never \
  --image=curlimages/curl:latest --command -- \
  curl -s http://qdrant.rag.svc.cluster.local:6333/collections/rag-docs

# Files
find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | wc -l

# PostgreSQL hot store (live Document/Attempt — expect 0)
kubectl -n rag exec deploy/postgres -- sh -c \
  'psql -U "$POSTGRES_USER" -d rag_documents -tAc "SELECT COUNT(*) FROM \"Document\";"' \
  | tee /tmp/gbox2-pg-doc-count.txt
_pg_doc_remaining="$(grep -E '^[[:space:]]*[0-9]+[[:space:]]*$' /tmp/gbox2-pg-doc-count.txt | tail -n 1 | tr -d '[:space:]')"
if [[ -z "$_pg_doc_remaining" ]] || [[ "$_pg_doc_remaining" != "0" ]]; then
  echo "ERROR: resetvector expected 0 Document rows in PostgreSQL, got: ${_pg_doc_remaining:-unknown}"
  echo "  Upload dedup will skip re-imports until the hot-store Document table is cleared."
  exit 1
fi
echo "OK: PostgreSQL Document count is 0."

# SQLite (legacy/rollback Document table + telemetry — expect docs|0)
kubectl -n rag run sqlite-check-docs --rm -i --restart=Never \
  --image=keinos/sqlite3:3.45.1 \
  --overrides="$(cat <<'EOF'
{
  "spec": {
    "containers": [{
      "name": "sqlite-check-docs",
      "image": "keinos/sqlite3:3.45.1",
      "command": ["sh", "-c"],
      "args": ["sqlite3 /data/db.sqlite \"SELECT COUNT(*) FROM Document;\""],
      "volumeMounts": [{"name": "data", "mountPath": "/data"}]
    }],
    "volumes": [{"name": "data", "persistentVolumeClaim": {"claimName": "pvc-cxo-ui"}}]
  }
}
EOF
)" | tee /tmp/gbox2-sqlite-doc-count.txt

_doc_remaining="$(grep -E '^[[:space:]]*[0-9]+[[:space:]]*$' /tmp/gbox2-sqlite-doc-count.txt | tail -n 1 | tr -d '[:space:]')"
if [[ -z "$_doc_remaining" ]] || [[ "$_doc_remaining" != "0" ]]; then
  echo "ERROR: resetvector expected 0 Document rows in SQLite, got: ${_doc_remaining:-unknown}"
  echo "  Upload dedup will skip re-imports until Document table is cleared."
  exit 1
fi
echo "OK: SQLite Document count is 0."
echo "resetvector complete: Qdrant, disk queues, PostgreSQL hot store, and SQLite Document metadata cleared."

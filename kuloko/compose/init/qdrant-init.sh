#!/bin/sh
# Creates the rag-docs collection (768 Cosine + sparse IDF) and a text payload
# index in Qdrant. One-shot; idempotent (409 = already exists = OK).
#
# Ported 1:1 from auto/19-job-qdrant-init.yaml. The only change is POSIX `[ ]`
# tests instead of bash `[[ ]]` so it runs under the curl image's ash shell.
# The Qdrant calls, bodies and ordering are byte-for-byte identical — including
# whatever interaction currently leaves sparse points not landing on upsert
# (that lives in the Node-RED flow, not here, and is deliberately NOT fixed).
set -e
QDRANT="http://qdrant:6333"
COLL_BODY='{"vectors":{"size":768,"distance":"Cosine"},"sparse_vectors":{"sparse":{"modifier":"idf"}}}'
SPARSE_PATCH='{"sparse_vectors":{"sparse":{"modifier":"idf"}}}'

echo "Waiting for Qdrant..."
until curl -sf "$QDRANT/" >/dev/null 2>&1; do
  echo "  Qdrant not ready, retrying in 3s..."
  sleep 3
done
echo "Qdrant is ready."

for COLL in rag-docs; do
  echo "Creating ${COLL} collection (if not exists)..."
  code=$(curl -s -o /dev/null -w "%{http_code}" -X PUT "$QDRANT/collections/${COLL}" \
    -H "Content-Type: application/json" \
    -d "$COLL_BODY")
  if [ "$code" = "200" ]; then
    echo "  Collection created."
  elif [ "$code" = "409" ]; then
    echo "  Collection already exists — ensuring sparse_vectors.sparse..."
    patch_code=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH "$QDRANT/collections/${COLL}" \
      -H "Content-Type: application/json" \
      -d "$SPARSE_PATCH")
    if [ "$patch_code" = "200" ]; then
      echo "  sparse_vectors.sparse added."
    elif [ "$patch_code" = "409" ]; then
      echo "  sparse_vectors.sparse already present."
    else
      echo "  WARNING: PATCH sparse_vectors HTTP ${patch_code} (existing points keep dense-only until re-ingest)"
    fi
  else
    echo "  ERROR: Unexpected HTTP $code"
    exit 1
  fi

  echo "Creating text payload index on ${COLL}..."
  code=$(curl -s -o /dev/null -w "%{http_code}" -X PUT "$QDRANT/collections/${COLL}/index" \
    -H "Content-Type: application/json" \
    -d '{"field_name":"text","field_schema":"text"}')
  if [ "$code" = "200" ]; then
    echo "  Text index created."
  elif [ "$code" = "409" ]; then
    echo "  Text index already exists."
  else
    echo "  ERROR: Unexpected HTTP $code"
    exit 1
  fi

  # WP-AC1 (AC1-ε): keyword indexes for retrieval's exclusion filter
  # (document_name) and for lookups by source. Same as auto/19-job-qdrant-init.yaml.
  for FIELD in document_name source; do
    echo "Creating keyword payload index ${FIELD} on ${COLL}..."
    code=$(curl -s -o /dev/null -w "%{http_code}" -X PUT "$QDRANT/collections/${COLL}/index" \
      -H "Content-Type: application/json" \
      -d "{\"field_name\":\"${FIELD}\",\"field_schema\":\"keyword\"}")
    if [ "$code" = "200" ] || [ "$code" = "409" ]; then
      echo "  ${FIELD} index ready (HTTP ${code})."
    else
      echo "  ERROR: Unexpected HTTP $code"
      exit 1
    fi
  done
done

echo "Qdrant init complete (rag-docs, dense + sparse)."

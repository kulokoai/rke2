#!/bin/sh
# WP1a-1: creates the per-classification-level collections (768 Cosine dense +
# sparse IDF + text payload index) with the SAME vector params as rag-docs.
# One-shot; idempotent (409 = already exists = OK). rag-docs itself is NOT
# touched — it stays as-is, mapped to Unclassified (leave-and-map, decisions
# brief D5). Same shape as init/qdrant-init.sh, which stays untouched.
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

for COLL in rag-unclassified rag-protected-a rag-protected-b rag-protected-c; do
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
      echo "  WARNING: PATCH sparse_vectors HTTP ${patch_code}"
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
  # (document_name) and for lookups by source.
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

echo "Classified-collection init complete (rag-unclassified, rag-protected-a/b/c)."

#!/bin/sh
# Face collections. Idempotent when the vector size already matches.
#   faces         — SFace, 128-d cosine
#   frdescription — English face descriptions, 768-d cosine
# A collection that already exists at a different size is recreated. SFace
# vectors cannot be written into the old 512-d faces collection.
# Neither collection is a classification rung. Clearance and compartment
# are payload filters, applied on every search.
set -e
QDRANT="http://qdrant:6333"

echo "Waiting for Qdrant..."
until curl -sf "$QDRANT/" >/dev/null 2>&1; do
  echo "  Qdrant not ready, retrying in 3s..."
  sleep 3
done
echo "Qdrant is ready."

create_collection() {
  coll="$1"
  body="$2"
  echo "Creating ${coll} (if not exists)..."
  code=$(curl -s -o /dev/null -w "%{http_code}" -X PUT "$QDRANT/collections/${coll}" \
    -H "Content-Type: application/json" \
    -d "$body")
  if [ "$code" = "200" ]; then
    echo "  Collection created."
  elif [ "$code" = "409" ]; then
    echo "  Collection already exists."
  else
    echo "  ERROR: Unexpected HTTP $code"
    exit 1
  fi
}

create_index() {
  coll="$1"
  field="$2"
  schema="$3"
  echo "Indexing ${coll}.${field}..."
  code=$(curl -s -o /dev/null -w "%{http_code}" -X PUT "$QDRANT/collections/${coll}/index" \
    -H "Content-Type: application/json" \
    -d "{\"field_name\":\"${field}\",\"field_schema\":\"${schema}\"}")
  if [ "$code" = "200" ] || [ "$code" = "409" ]; then
    echo "  Index ready."
  else
    echo "  ERROR: Unexpected HTTP $code"
    exit 1
  fi
}

ensure_collection() {
  coll="$1"
  size="$2"
  body="$3"
  code=$(curl -s -o /tmp/qdrant-coll.json -w "%{http_code}" "$QDRANT/collections/${coll}")
  if [ "$code" = "200" ]; then
    got=$(sed -n 's/.*"vectors":{ *"size": *\([0-9][0-9]*\).*/\1/p' /tmp/qdrant-coll.json)
    if [ "$got" = "$size" ]; then
      echo "  ${coll} already exists (${size}-d)."
      return 0
    fi
    echo "  ${coll} exists at ${got:-unknown}-d; recreating at ${size}-d."
    del=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "$QDRANT/collections/${coll}?timeout=120")
    if [ "$del" != "200" ]; then
      echo "  ERROR: deleting ${coll} returned HTTP ${del}"
      exit 1
    fi
  elif [ "$code" != "404" ]; then
    echo "  ERROR: reading ${coll} returned HTTP ${code}"
    exit 1
  fi
  create_collection "$coll" "$body"
}

ensure_collection faces 128 '{"vectors":{"size":128,"distance":"Cosine"}}'
ensure_collection frdescription 768 '{"vectors":{"size":768,"distance":"Cosine"}}'

for coll in faces frdescription; do
  create_index "$coll" classification_rank integer
  create_index "$coll" compartment_id keyword
  create_index "$coll" image_id keyword
  create_index "$coll" embedding_model keyword
  # WP-AC1 (AC1-ε): face search excludes faces of hidden documents by source.
  create_index "$coll" source keyword
  # WP-AC3a: face search filters on the HELD set of level codes (Q-3), not
  # "rank at or below". Online; every face point already carries the code.
  create_index "$coll" classification_code keyword
done

echo "Face collections ready (faces, frdescription)."

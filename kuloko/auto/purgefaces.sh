#!/usr/bin/env bash
# Delete every face on this appliance.
#
#   - Qdrant faces and frdescription (dropped and recreated empty, 128-d and
#     768-d, with the same payload indexes as qdrant-faces-init). Renamed
#     collections from the interim SFace names are deleted and not recreated.
#   - photo files in ${RAG_DATA_ROOT}/shared/rag-files/faces
#   - the face-import queue in ${RAG_DATA_ROOT}/shared/rag-files/face-queue
#   - audit_log rows for face.ingest and face.search
#
# Document files, the document collections, and every other audit row stay.
# kuloko-api is stopped for the purge and started again afterwards, so a
# running import cannot write a face back while this is deleting them.
#
# Usage:
#   sudo ./auto/purgefaces.sh --yes
#
# Env overrides:
#   RAG_DATA_ROOT   default /mnt/data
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

if ! command -v kubectl >/dev/null 2>&1; then
  if [[ -x /var/lib/rancher/rke2/bin/kubectl ]]; then
    kubectl() { /var/lib/rancher/rke2/bin/kubectl "$@"; }
  elif command -v k3s >/dev/null 2>&1; then
    kubectl() { k3s kubectl "$@"; }
  else
    echo "ERROR: kubectl not found (looked for kubectl, RKE2 bin, and k3s)."
    exit 1
  fi
fi

RAG_DATA_ROOT="${RAG_DATA_ROOT:-/mnt/data}"
RAG_DATA_ROOT="${RAG_DATA_ROOT%/}"
NS="rag"
FACES_DIR="${RAG_DATA_ROOT}/shared/rag-files/faces"
QUEUE_DIR="${RAG_DATA_ROOT}/shared/rag-files/face-queue"
API_REPLICAS=1
RESTORE_API=0

usage() {
  echo "Usage: sudo ./auto/purgefaces.sh --yes"
  echo "Deletes face photos, the face queue, legacy and SFace face"
  echo "collections, and face.ingest / face.search audit rows."
}

if [[ "${1:-}" != "--yes" ]]; then
  usage
  exit 1
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "ERROR: run as root so the data directories and the k3s kubeconfig are readable."
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "ERROR: curl is required."
  exit 1
fi

case "$RAG_DATA_ROOT" in
  ""|/|/bin|/boot|/dev|/etc|/lib*|/proc|/root|/run|/sbin|/sys|/usr|/var)
    echo "ERROR: RAG_DATA_ROOT must be a dedicated data path (e.g. /mnt/data), not: ${RAG_DATA_ROOT}"
    exit 1
    ;;
esac

restore_api() {
  if [[ "$RESTORE_API" != "1" ]]; then
    return 0
  fi
  echo "Starting kuloko-api (${API_REPLICAS} replica(s))..."
  kubectl -n "$NS" scale deploy/kuloko-api --replicas="$API_REPLICAS"
  kubectl -n "$NS" rollout status deploy/kuloko-api --timeout=180s
}
trap restore_api EXIT

qdrant_code() {
  local method="$1" url="$2" body="${3:-}"
  if [[ -n "$body" ]]; then
    curl -s -o /dev/null -w "%{http_code}" --max-time 180 -X "$method" "$url" \
      -H "Content-Type: application/json" -d "$body"
  else
    curl -s -o /dev/null -w "%{http_code}" --max-time 180 -X "$method" "$url"
  fi
}

collection_points() {
  local body code
  body="$(mktemp)"
  code="$(curl -s -o "$body" -w "%{http_code}" --max-time 30 "${QDRANT}/collections/$1")"
  if [[ "$code" == "200" ]] && command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["result"]["points_count"])' "$body"
  elif [[ "$code" == "200" ]]; then
    echo "present"
  else
    echo "absent"
  fi
  rm -f "$body"
}

purge_tree() {
  local dir="$1" name="$2"
  if [[ "$(basename "$dir")" != "$name" || "$dir" != "${RAG_DATA_ROOT}/shared/rag-files/${name}" ]]; then
    echo "ERROR: refused to delete ${dir}"
    exit 1
  fi
  if [[ ! -d "$dir" ]]; then
    echo "  ${dir}: absent"
    return 0
  fi
  local count
  count="$(find "$dir" -mindepth 1 -xdev | wc -l | tr -d ' ')"
  find "$dir" -mindepth 1 -xdev -delete
  echo "  ${dir}: removed ${count} entries"
}

echo "Stopping kuloko-api so face indexing cannot write during the purge..."
if kubectl -n "$NS" get deploy kuloko-api >/dev/null 2>&1; then
  API_REPLICAS="$(kubectl -n "$NS" get deploy kuloko-api -o jsonpath='{.spec.replicas}')"
  API_REPLICAS="${API_REPLICAS:-1}"
  kubectl -n "$NS" scale deploy/kuloko-api --replicas=0
  RESTORE_API=1
  kubectl -n "$NS" rollout status deploy/kuloko-api --timeout=180s
else
  echo "  kuloko-api deployment not found; continuing."
fi

QDRANT_IP="$(kubectl -n "$NS" get svc qdrant -o jsonpath='{.spec.clusterIP}')"
if [[ -z "$QDRANT_IP" ]]; then
  echo "ERROR: qdrant service not found in namespace ${NS}."
  exit 1
fi
QDRANT="http://${QDRANT_IP}:6333"

echo "Before:"
echo "  faces points: $(collection_points faces)"
echo "  frdescription points: $(collection_points frdescription)"
echo "  faces_sface_v1 points: $(collection_points faces_sface_v1)"
echo "  frdescription_sface_v1 points: $(collection_points frdescription_sface_v1)"

for coll in faces frdescription faces_sface_v1 frdescription_sface_v1; do
  code="$(qdrant_code DELETE "${QDRANT}/collections/${coll}?timeout=120")"
  if [[ "$code" != "200" && "$code" != "404" ]]; then
    echo "ERROR: deleting collection ${coll} returned HTTP ${code}"
    exit 1
  fi
  echo "  deleted ${coll} (HTTP ${code})"
done

create_collection() {
  local coll="$1" body="$2" code
  code="$(qdrant_code PUT "${QDRANT}/collections/${coll}?timeout=120" "$body")"
  if [[ "$code" != "200" ]]; then
    echo "ERROR: creating collection ${coll} returned HTTP ${code}"
    exit 1
  fi
}

create_index() {
  local coll="$1" field="$2" schema="$3" code
  code="$(qdrant_code PUT "${QDRANT}/collections/${coll}/index?wait=true" \
    "{\"field_name\":\"${field}\",\"field_schema\":\"${schema}\"}")"
  if [[ "$code" != "200" ]]; then
    echo "ERROR: indexing ${coll}.${field} returned HTTP ${code}"
    exit 1
  fi
}

create_collection faces '{"vectors":{"size":128,"distance":"Cosine"}}'
create_collection frdescription '{"vectors":{"size":768,"distance":"Cosine"}}'
for coll in faces frdescription; do
  create_index "$coll" classification_rank integer
  create_index "$coll" compartment_id keyword
  create_index "$coll" image_id keyword
  create_index "$coll" embedding_model keyword
  create_index "$coll" source keyword
  # WP-AC3a: face search filters on classification_code (held levels).
  create_index "$coll" classification_code keyword
done
echo "Recreated empty faces (128-d) and frdescription (768-d)."

echo "Removing files..."
purge_tree "$FACES_DIR" faces
purge_tree "$QUEUE_DIR" face-queue

if kubectl -n "$NS" get deploy kuloko-db >/dev/null 2>&1; then
  echo "Removing face rows from audit_log..."
  removed="$(kubectl -n "$NS" exec deploy/kuloko-db -- \
    psql -U kuloko_admin -d kuloko -v ON_ERROR_STOP=1 -tA \
    -c "WITH deleted AS (DELETE FROM audit_log WHERE action IN ('face.ingest', 'face.search') OR target_type = 'face' RETURNING 1) SELECT count(*) FROM deleted;")"
  echo "  audit_log rows removed: ${removed}"
else
  echo "ERROR: kuloko-db deployment not found; face files are gone but audit rows were not."
  exit 1
fi

echo "After:"
echo "  faces points: $(collection_points faces)"
echo "  frdescription points: $(collection_points frdescription)"
echo "Face purge complete."

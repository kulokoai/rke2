#!/usr/bin/env bash
# Air-gapped deploy wrapper — sets env vars and runs auto/deploy.sh.
#
# Prerequisites on target (install while connected, or from your own apt mirror):
#   - k3s, kubectl, docker (or pre-imported images only), NVIDIA driver + container toolkit
#   - Node.js 20+ and npm on the host (for deploy.sh VS Code artifact step 2g)
#   - git checkout of this repo at the version you mirrored (must include integrations/)
#
# Usage:
#   export RAG_MIRROR_ROOT=/opt/gbox2-mirror   # path to copied mirror/
#   sudo ./offline/load-images.sh
#   sudo ./offline/seed-ollama-data.sh
#   sudo OFFLINE_DEPLOY=1 ./offline/deploy-offline.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

export OFFLINE_DEPLOY=1
export OLLAMA_SKIP_MODEL_PULL="${OLLAMA_SKIP_MODEL_PULL:-1}"
export RAG_MIRROR_ROOT="${RAG_MIRROR_ROOT:-$(offline_mirror_root)}"

if [[ ! -d "${RAG_MIRROR_ROOT}/docker" ]]; then
  echo "ERROR: mirror not found at ${RAG_MIRROR_ROOT}/docker"
  echo "  Copy mirror from populate-mirror.sh, then run load-images.sh"
  exit 1
fi

# Saved tars are a fallback. When docker is installed, deploy.sh builds the
# UI and kuloko-api from this checkout and does not import these tars over
# that build. An old kuloko-api tar is how face import kept waiting on the
# vision model after the queue was committed. Weight images (OpenCV face recognition,
# reranker, sparse-embed) may still use a tar when their build cannot
# download models.
_use_tar() {
  local var="$1"
  local file="$2"
  # Separate locals: one statement expands every value before any assignment,
  # so ${file} is still unset under set -u.
  local path="${RAG_MIRROR_ROOT}/docker/${file}"
  if [[ -z "${!var:-}" && -f "$path" ]]; then
    export "${var}=${path}"
  fi
}
_use_tar RAG_UI_PREBUILT_TAR ragtiny-ui_latest.tar
_use_tar KULOKO_API_PREBUILT_TAR kuloko-api_latest.tar
_use_tar RERANKER_PREBUILT_TAR reranker_latest.tar
_use_tar PRE_INGEST_PREBUILT_TAR pre-ingest_latest.tar
_use_tar SPARSE_EMBED_PREBUILT_TAR sparse-embed_latest.tar
_use_tar FACE_RECOGNITION_PREBUILT_TAR face-recognition_yunet-sface-v1.tar
unset -f _use_tar

echo "=== Offline deploy ==="
echo "  OFFLINE_DEPLOY=1"
echo "  OLLAMA_SKIP_MODEL_PULL=${OLLAMA_SKIP_MODEL_PULL}"
echo "  RAG_MIRROR_ROOT=${RAG_MIRROR_ROOT}  (alias: LOCAL_REPO)"
echo "  RAG_UI_PREBUILT_TAR=${RAG_UI_PREBUILT_TAR:-<missing>}"
echo "  KULOKO_API_PREBUILT_TAR=${KULOKO_API_PREBUILT_TAR:-<missing>}"
echo "  RERANKER_PREBUILT_TAR=${RERANKER_PREBUILT_TAR:-<missing>}"
echo "  PRE_INGEST_PREBUILT_TAR=${PRE_INGEST_PREBUILT_TAR:-<missing>}"
echo "  SPARSE_EMBED_PREBUILT_TAR=${SPARSE_EMBED_PREBUILT_TAR:-<missing>}"
echo "  FACE_RECOGNITION_PREBUILT_TAR=${FACE_RECOGNITION_PREBUILT_TAR:-<missing>}"
echo ""

exec bash "${REPO_ROOT}/auto/deploy.sh"

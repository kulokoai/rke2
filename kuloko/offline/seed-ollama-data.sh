#!/usr/bin/env bash
# Copy pre-pulled Ollama blobs from the mirror onto the host path used by pvc-ollama.
# Run before deploy (or before step [8/8]) so the pull Job can be skipped.
#
# Usage:
#   sudo ./offline/seed-ollama-data.sh
#   RAG_DATA_ROOT=/mnt/data RAG_MIRROR_ROOT=/opt/gbox2-mirror sudo -E ./offline/seed-ollama-data.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

RAG_DATA_ROOT="${RAG_DATA_ROOT:-/mnt/data}"
RAG_DATA_ROOT="${RAG_DATA_ROOT%/}"
MIRROR="$(offline_mirror_root)"
SRC="${MIRROR}/ollama"
DEST="${RAG_DATA_ROOT}/ollama"

if [[ -f "${MIRROR}/ollama-models.tar.gz" && ! -d "$SRC" ]]; then
  echo "Extracting ${MIRROR}/ollama-models.tar.gz ..."
  tar -C "$MIRROR" -xzf "${MIRROR}/ollama-models.tar.gz"
fi

if [[ ! -d "$SRC" ]]; then
  echo "ERROR: Ollama mirror not found at ${SRC}"
  echo "  Run populate-mirror.sh on a connected machine, or extract ollama-models.tar.gz"
  exit 1
fi

echo "=== Seed Ollama data ==="
echo "  From: ${SRC}"
echo "  To:   ${DEST}"
sudo mkdir -p "$DEST"
sudo rsync -a --delete "${SRC}/" "${DEST}/"
sudo chmod -R 777 "${DEST}" 2>/dev/null || true

echo ""
echo "Done. Set OLLAMA_SKIP_MODEL_PULL=1 when deploying to skip auto/21-job-ollama-pull.yaml."

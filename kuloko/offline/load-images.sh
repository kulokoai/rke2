#!/usr/bin/env bash
# Import all mirror/docker/*.tar into k3s containerd (run on air-gapped Ubuntu server).
#
# Usage:
#   sudo ./offline/load-images.sh
#   RAG_MIRROR_ROOT=/opt/gbox2-mirror sudo -E ./offline/load-images.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

MIRROR="$(offline_mirror_root)"
DOCKER_DIR="${MIRROR}/docker"

if [[ ! -d "$DOCKER_DIR" ]]; then
  echo "ERROR: ${DOCKER_DIR} not found. Run populate-mirror.sh on a connected machine first."
  exit 1
fi

_import() {
  local tar="$1"
  echo "  import: $(basename "$tar")"
  if command -v k3s &>/dev/null; then
    sudo k3s ctr images import "$tar"
  elif command -v docker &>/dev/null; then
    docker load -i "$tar"
  else
    echo "ERROR: need k3s or docker to import images"
    exit 1
  fi
}

echo "=== Load images into k3s from ${DOCKER_DIR} ==="

shopt -s nullglob
tars=("$DOCKER_DIR"/*.tar)
if [[ ${#tars[@]} -eq 0 ]]; then
  echo "ERROR: no .tar files in ${DOCKER_DIR}"
  exit 1
fi

for tar in "${tars[@]}"; do
  _import "$tar"
done

echo ""
echo "Imported ${#tars[@]} image archives."
echo "Verify: sudo k3s ctr images ls | head -30"

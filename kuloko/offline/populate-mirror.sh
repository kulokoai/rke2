#!/usr/bin/env bash
# Run once on an internet-connected Ubuntu machine (same arch as deploy target, ideally).
# Downloads container images, Ollama model blobs, the device-plugin manifest
# deploy applies, and optional UI / local images.
#
# Usage:
#   ./offline/populate-mirror.sh
#   RAG_MIRROR_ROOT=/big/mirror ./offline/populate-mirror.sh
#   SKIP_UI_BUILD=1 ./offline/populate-mirror.sh   # images + ollama only
#   SKIP_LOCAL_BUILDS=1 ./offline/populate-mirror.sh   # skip kuloko-api, face-recognition, ...
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

MIRROR="$(offline_mirror_root)"
DOCKER_DIR="${MIRROR}/docker"
OLLAMA_DIR="${MIRROR}/ollama"
MANIFEST_DIR="${MIRROR}/manifests"
UI_TAR="${MIRROR}/docker/ragtiny-ui_latest.tar"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

mkdir -p "$DOCKER_DIR" "$OLLAMA_DIR" "$MANIFEST_DIR"

echo "=== Populate offline mirror ==="
echo "  Mirror root: ${MIRROR}"
echo "  Repo:        ${REPO_ROOT}"
echo ""

if ! command -v docker &>/dev/null; then
  echo "ERROR: docker is required. Install Docker on this connected machine first."
  exit 1
fi

# Fail before any download if the mirror lists drift from what deploy runs.
_missing=0
_models="$(offline_read_ollama_models)"
_images="$(offline_read_image_list)"
while IFS= read -r _tag; do
  [[ -z "$_tag" ]] && continue
  if ! grep -qxF "$_tag" <<<"$_models"; then
    echo "ERROR: deploy model ${_tag} is not in offline/ollama-models.list"
    _missing=1
  fi
done < <(grep -E '^export (OLLAMA_CHAT_MODEL_|OLLAMA_EMBED_MODEL|IMAGE_VISION_MODEL)=' "$REPO_ROOT/auto/deploy.sh" \
  | sed -n 's/.*:-\([^}]*\)}.*/\1/p')
_local_tags="$(awk 'NF && $1 !~ /^#/ {print $2}' "${SCRIPT_DIR}/local-images.list")"$'\n'"ragtiny-ui:latest"
while IFS= read -r _img; do
  [[ -z "$_img" ]] && continue
  if grep -qxF "$_img" <<<"$_local_tags"; then
    continue
  fi
  if ! grep -qxF "$_img" <<<"$_images"; then
    echo "ERROR: image ${_img} is not in offline/images.list"
    _missing=1
  fi
done < <(grep -hE '^[[:space:]]*image:' "$REPO_ROOT"/auto/*.yaml | awk '{print $2}' | sort -u)
if [[ "$_missing" -ne 0 ]]; then
  exit 1
fi
unset _missing _models _images _tag _img _local_tags
echo "  Mirror lists cover the deploy models and images."

# ── 1. Container images ─────────────────────────────────────────────────────
echo "[1/5] Pulling and saving container images..."
while IFS= read -r img; do
  [[ -z "$img" ]] && continue
  safe="$(echo "$img" | tr '/:@' '____')"
  tar_path="${DOCKER_DIR}/${safe}.tar"
  if [[ -f "$tar_path" ]]; then
    echo "  skip (exists): $img"
    continue
  fi
  echo "  pull: $img"
  docker pull "$img"
  echo "  save: $tar_path"
  docker save -o "$tar_path" "$img"
done < <(offline_read_image_list)

# ── 2. Ollama models (blobs under mirror/ollama → /root/.ollama on host) ───
# `docker run IMAGE pull` replaces the server entrypoint, so the client
# exits with "could not connect to ollama server". Serve first, then exec pull.
echo "[2/5] Pulling Ollama models into ${OLLAMA_DIR}..."
chmod 777 "$OLLAMA_DIR" 2>/dev/null || true
OLLAMA_IMAGE="${OLLAMA_MIRROR_IMAGE:-ollama/ollama:0.30.7}"
OLLAMA_NAME="kuloko-offline-ollama"
docker rm -f "$OLLAMA_NAME" >/dev/null 2>&1 || true
docker run -d --name "$OLLAMA_NAME" \
  -v "${OLLAMA_DIR}:/root/.ollama" \
  "$OLLAMA_IMAGE" >/dev/null
_ollama_stop() { docker rm -f "$OLLAMA_NAME" >/dev/null 2>&1 || true; }
trap _ollama_stop EXIT
ready=0
for _ in $(seq 1 90); do
  if docker exec "$OLLAMA_NAME" ollama list >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  echo "ERROR: ${OLLAMA_IMAGE} did not become ready."
  docker logs "$OLLAMA_NAME" || true
  exit 1
fi
while IFS= read -r model; do
  [[ -z "$model" ]] && continue
  echo "  ollama pull: $model"
  docker exec "$OLLAMA_NAME" ollama pull "$model"
done < <(offline_read_ollama_models)
_ollama_stop
trap - EXIT
unset -f _ollama_stop

# Pack for rsync/USB (optional convenience)
if command -v tar &>/dev/null; then
  echo "  Packing ollama tree: ${MIRROR}/ollama-models.tar.gz"
  tar -C "$MIRROR" -czf "${MIRROR}/ollama-models.tar.gz" ollama
fi

# ── 3. Device plugin manifest deploy applies (image itself is in images.list) ─
echo "[3/5] Copying NVIDIA device plugin manifest..."
cp -f "${REPO_ROOT}/auto/06-nvidia-device-plugin.yaml" "$(offline_nvidia_plugin_manifest)"
rm -f "${MANIFEST_DIR}/nvidia-device-plugin-v0.17.0.yml"

# ── 4. CXO UI image (built from repo; no registry pull at deploy time) ──────
if [[ "${SKIP_UI_BUILD:-}" == "1" ]]; then
  echo "[4/5] Skipping UI build (SKIP_UI_BUILD=1)."
else
  echo "[4/5] Building and saving ragtiny-ui:latest..."
  UI_DIR="${REPO_ROOT}/ui"
  if [[ ! -f "${UI_DIR}/Dockerfile" ]]; then
    echo "ERROR: ${UI_DIR}/Dockerfile not found"
    exit 1
  fi
  _sha="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  _dirty=""
  git -C "$REPO_ROOT" diff --quiet 2>/dev/null || _dirty="-dirty"
  # --network=host: lab docker-bridge often ETIMEDOUT to registry.npmjs.org
  docker build --network=host --build-arg "RAG_UI_BUILD_ID=${_sha}${_dirty}" -t ragtiny-ui:latest "$UI_DIR"
  docker save -o "$UI_TAR" ragtiny-ui:latest
  unset _sha _dirty
fi

# ── 5. Locally built services (pip / apt / OpenCV face recognition weights happen here) ─────
if [[ "${SKIP_LOCAL_BUILDS:-}" == "1" ]]; then
  echo "[5/5] Skipping local image builds (SKIP_LOCAL_BUILDS=1)."
else
  echo "[5/5] Building and saving local images..."
  while read -r context tag; do
    [[ -z "${context:-}" || "$context" == \#* ]] && continue
    safe="$(echo "$tag" | tr '/:@' '____')"
    tar_path="${DOCKER_DIR}/${safe}.tar"
    # backend is the control plane. Reuse a tar and face import stays on the
    # old image: each photo waits for OpenCV face recognition and the vision model.
    if [[ -f "$tar_path" && "$context" != "backend" ]]; then
      echo "  skip (exists): $tag"
      continue
    fi
    if [[ -f "$tar_path" ]]; then
      echo "  rebuild: $tag (existing tar is not reused)"
    fi
    src="${REPO_ROOT}/${context}"
    if [[ ! -f "${src}/Dockerfile" ]]; then
      echo "ERROR: ${src}/Dockerfile not found (local-images.list: ${context} ${tag})"
      exit 1
    fi
    echo "  build: $tag (${context})"
    docker build -t "$tag" "$src"
    echo "  save: $tar_path"
    docker save -o "$tar_path" "$tag"
  done < "${SCRIPT_DIR}/local-images.list"
fi

# ── Manifest for humans / checksums ─────────────────────────────────────────
{
  echo "# Generated $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "mirror_root=${MIRROR}"
  echo ""
  echo "## docker tars"
  ls -la "$DOCKER_DIR"/*.tar 2>/dev/null || true
  echo ""
  echo "## ollama"
  du -sh "$OLLAMA_DIR" 2>/dev/null || true
} > "${MIRROR}/MANIFEST.txt"

echo ""
echo "=== Mirror ready ==="
echo "  Copy entire directory to air-gapped host:"
echo "    rsync -av ${MIRROR}/ user@target:/opt/gbox2-mirror/"
echo "  Or archive:"
echo "    tar -C \"$(dirname "$MIRROR")\" -czf gbox2-mirror.tgz \"$(basename "$MIRROR")\""
echo ""
echo "On target: RAG_MIRROR_ROOT=/opt/gbox2-mirror ./offline/load-images.sh"
echo "           RAG_MIRROR_ROOT=/opt/gbox2-mirror ./offline/seed-ollama-data.sh"
echo "           OFFLINE_DEPLOY=1 RAG_MIRROR_ROOT=/opt/gbox2-mirror ./offline/deploy-offline.sh"

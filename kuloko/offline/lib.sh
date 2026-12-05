#!/usr/bin/env bash
# Shared helpers for offline mirror populate/load and deploy.sh integration.
# Source from populate-mirror.sh, load-images.sh, or deploy-offline.sh — do not execute directly.

offline_lib_dir() {
  cd "$(dirname "${BASH_SOURCE[0]}")" && pwd
}

# Default mirror root: offline/mirror/ (gitignored artifacts).
# RAG_MIRROR_ROOT and LOCAL_REPO are equivalent (infra/localrepo.md).
offline_mirror_root() {
  if [[ -n "${RAG_MIRROR_ROOT:-}" ]]; then
    echo "$RAG_MIRROR_ROOT"
  elif [[ -n "${LOCAL_REPO:-}" ]]; then
    echo "$LOCAL_REPO"
  else
    echo "$(offline_lib_dir)/mirror"
  fi
}

offline_images_list() {
  echo "$(offline_lib_dir)/images.list"
}

offline_ollama_models_list() {
  echo "$(offline_lib_dir)/ollama-models.list"
}

offline_read_image_list() {
  local list="${1:-$(offline_images_list)}"
  grep -vE '^\s*#|^\s*$' "$list" | sed 's/#.*//' | awk '{$1=$1;print}'
}

offline_read_ollama_models() {
  local list="${1:-$(offline_ollama_models_list)}"
  grep -vE '^\s*#|^\s*$' "$list" | sed 's/#.*//' | awk '{$1=$1;print}' | sort -u
}

offline_nvidia_plugin_manifest() {
  echo "$(offline_mirror_root)/manifests/06-nvidia-device-plugin.yaml"
}

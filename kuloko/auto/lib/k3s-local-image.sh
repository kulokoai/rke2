#!/usr/bin/env bash
# Build local Docker images and import into cluster containerd (imagePullPolicy: Never).
# Works on RKE2 and k3s via cluster-runtime.sh (cluster_ctr*).
# Function names keep the historical k3s_* / build_import_k3s_* prefixes for callers.

k3s_local_image_exists() {
  local tag="$1"
  # Read the whole list before matching. grep -q in a pipe exits early, ctr
  # then dies with SIGPIPE, and deploy.sh's pipefail reports the image
  # missing even when the line is present.
  local listed
  listed="$(cluster_ctr_images_ls_q)"
  grep -qF -- "$tag" <<<"$listed"
}

# Load Dockerfile FROM images out of the offline mirror when docker does not
# already have them, so a build does not pull a base image.
ensure_docker_base_images() {
  local dockerfile="$1" line image safe tar
  [[ -f "$dockerfile" ]] || return 0
  command -v docker >/dev/null 2>&1 || return 0
  while IFS= read -r line; do
    image="$(printf '%s\n' "$line" | sed -E 's/^[[:space:]]*FROM[[:space:]]+(--platform=[^[:space:]]+[[:space:]]+)?([^[:space:]]+).*/\2/')"
    [[ -n "$image" && "$image" != "scratch" ]] || continue
    if sudo docker image inspect "$image" >/dev/null 2>&1; then
      continue
    fi
    safe="$(printf '%s' "$image" | tr '/:@' '____')"
    tar="${RAG_MIRROR_ROOT:-}/docker/${safe}.tar"
    if [[ -n "${RAG_MIRROR_ROOT:-}" && -f "$tar" ]]; then
      echo "  Loading base image ${image} from ${tar}"
      sudo docker load -i "$tar"
    fi
  done < <(grep -E '^[[:space:]]*FROM[[:space:]]' "$dockerfile" || true)
}

# build_import_k3s_image CONTEXT_DIR IMAGE_TAG [PREBUILT_TAR] [REQUIRED] [TAR_IF_BUILD_FAILS] [DOCKERFILE]
# REQUIRED=1 (default): return 1 when the image cannot be built or found.
# REQUIRED=0: warn and return 0 (optional sidecars like sparse-embed).
# TAR_IF_BUILD_FAILS=1: a saved tar may stand in when the build itself cannot
# run (weight downloads). Application images pass 0: a stale tar must not
# replace this checkout.
# DOCKERFILE (default CONTEXT_DIR/Dockerfile): for an image whose context is
# wider than its Dockerfile's folder (kuloko-video builds from the repo root).
build_import_k3s_image() {
  local context_dir="$1"
  local image_tag="$2"
  local prebuilt_tar="${3:-}"
  local required="${4:-1}"
  local tar_if_build_fails="${5:-0}"
  local dockerfile="${6:-$context_dir/Dockerfile}"
  local image_name="${image_tag%%:*}"
  local runtime_label
  runtime_label="$(cluster_runtime_kind)"

  if [[ -f "$dockerfile" && -x "$(command -v docker || true)" ]]; then
    ensure_docker_base_images "$dockerfile"
    echo "  Building ${image_tag} from ${context_dir}"
    # set -e is off when this function is called from `if`, so each step
    # must return 1 itself. Otherwise a failed build still reports success
    # and the deploy waits on a pod whose image was never imported.
    if ! sudo docker build -f "$dockerfile" -t "$image_tag" "$context_dir/"; then
      echo "  ERROR: docker build failed for $image_tag ($context_dir)."
      if [[ "$tar_if_build_fails" == "1" && -n "$prebuilt_tar" && -f "$prebuilt_tar" ]]; then
        echo "  WARNING: importing ${prebuilt_tar} because the build failed. It is not this checkout."
        cluster_ctr_images_import "$prebuilt_tar" "$image_tag"
        echo "  Image ready: $image_tag"
        return 0
      fi
      return 1
    fi
    echo "  Importing $image_name into ${runtime_label} containerd..."
    # Save to the RKE2/k3s agent/images drop dir when possible (avoids ctr gRPC
    # crashes on large images and a second copy on disk).
    local save_tar save_tmpdir safe
    safe="$(printf '%s' "$image_tag" | tr '/:@' '____')"
    if images_dir="$(_cluster_agent_images_dir 2>/dev/null)"; then
      sudo mkdir -p "$images_dir"
      save_tar="${images_dir}/kuloko-import-${safe}.tar"
      echo "  docker save → ${save_tar}"
      if ! sudo docker save -o "$save_tar" "$image_tag"; then
        echo "  ERROR: docker save failed for $image_tag."
        sudo rm -f "$save_tar" 2>/dev/null || true
        return 1
      fi
      sudo touch "$save_tar"
      # Import helper will see the file already in agent/images (same path) and wait.
      if ! cluster_ctr_images_import "$save_tar" "$image_tag"; then
        echo "  ERROR: failed to import $image_tag into ${runtime_label} containerd."
        echo "  Check: df -h /var/lib/rancher ; sudo journalctl -u rke2-server -n 80 --no-pager | grep -i import"
        return 1
      fi
    else
      if [[ -n "${RAG_DATA_ROOT:-}" && -d "${RAG_DATA_ROOT}" ]]; then
        save_tmpdir="${RAG_DATA_ROOT}/.ctr-import"
      elif [[ -d /data ]]; then
        save_tmpdir="/data/.ctr-import"
      else
        save_tmpdir="/var/tmp"
      fi
      sudo mkdir -p "$save_tmpdir"
      save_tar="$(sudo mktemp "${save_tmpdir}/docker-save.XXXXXX.tar")"
      if ! sudo docker save -o "$save_tar" "$image_tag"; then
        echo "  ERROR: docker save failed for $image_tag."
        sudo rm -f "$save_tar" 2>/dev/null || true
        return 1
      fi
      if ! cluster_ctr_images_import "$save_tar" "$image_tag"; then
        echo "  ERROR: failed to import $image_tag into ${runtime_label} containerd."
        sudo rm -f "$save_tar" 2>/dev/null || true
        return 1
      fi
      sudo rm -f "$save_tar" 2>/dev/null || true
    fi
    if ! k3s_local_image_exists "$image_tag"; then
      echo "  ERROR: $image_tag is not in ${runtime_label} containerd after import."
      cluster_ctr_images_ls_q | grep -F "$image_name" || true
      return 1
    fi
    echo "  Image ready: $image_tag"
    return 0
  fi

  if [[ -f "$dockerfile" ]]; then
    if [[ -n "$prebuilt_tar" && -f "$prebuilt_tar" ]]; then
      echo "  WARNING: docker is not installed. Importing ${prebuilt_tar} instead of building ${image_tag} from ${context_dir}."
      cluster_ctr_images_import "$prebuilt_tar" "$image_tag"
      echo "  Image ready: $image_tag"
      return 0
    fi
    if [[ "$required" == "1" ]]; then
      echo "  ERROR: docker not available — cannot build $image_tag."
      return 1
    fi
    echo "  WARNING: docker not available — skipping $image_tag build."
    return 0
  fi

  if [[ -n "$prebuilt_tar" && -f "$prebuilt_tar" ]]; then
    echo "  Dockerfile missing; using pre-built image: $prebuilt_tar"
    cluster_ctr_images_import "$prebuilt_tar" "$image_tag"
    echo "  Image ready: $image_tag"
    return 0
  fi

  if k3s_local_image_exists "$image_tag"; then
    echo "  WARNING: $dockerfile missing — reusing existing $image_tag in ${runtime_label}."
    return 0
  fi

  if [[ "$required" == "1" ]]; then
    echo "  ERROR: $dockerfile missing — cannot build $image_tag."
    if [[ -d "${REPO_ROOT:-}/.git" ]]; then
      echo "  Repo HEAD: $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
      echo "  Run: git -C \"$REPO_ROOT\" pull"
    fi
    echo "  Or import a saved image tar (PRE_INGEST_PREBUILT_TAR / SPARSE_EMBED_PREBUILT_TAR)."
    return 1
  fi

  echo "  WARNING: $dockerfile missing — $image_tag not in ${runtime_label}; skipping."
  return 0
}

# Fail before long docker builds when required image sources are absent.
preflight_k3s_image_sources() {
  local failed=0

  if [[ "${PRE_INGEST_ENABLED:-1}" != "0" ]]; then
    local pre_dir="${REPO_ROOT}/pre-ingest"
    local pre_manifest="${REPO_ROOT}/auto/17b-pre-ingest.yaml"
    if [[ ! -f "$pre_manifest" ]]; then
      echo "ERROR: pre-ingest manifest missing at $pre_manifest"
      echo "  PRE_INGEST_ENABLED=1 requires auto/17b-pre-ingest.yaml in the repo checkout."
      if [[ -d "${REPO_ROOT}/.git" ]]; then
        echo "  Repo HEAD: $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
        echo "  Run: git -C \"$REPO_ROOT\" pull"
      fi
      failed=1
    elif [[ ! -f "$pre_dir/Dockerfile" ]] \
      && [[ -z "${PRE_INGEST_PREBUILT_TAR:-}" || ! -f "${PRE_INGEST_PREBUILT_TAR}" ]] \
      && ! k3s_local_image_exists "pre-ingest:latest"; then
      echo "ERROR: pre-ingest source missing at $pre_dir/Dockerfile"
      echo "  PRE_INGEST_ENABLED=1 requires pre-ingest/ in the repo checkout."
      if [[ -d "${REPO_ROOT}/.git" ]]; then
        echo "  Repo HEAD: $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
        echo "  Run: git -C \"$REPO_ROOT\" pull"
      fi
      failed=1
    fi
  fi

  return "$failed"
}

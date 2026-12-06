#!/usr/bin/env bash
# Build/import ragtiny-ui:latest for deploy.sh — offline-first, idempotent.
#
# npm packages live on the data disk (${RAG_DATA_ROOT}/pnpm-ui-store), keyed by
# pnpm-lock.yaml hash. After the store is filled once, every later deploy builds
# the UI with `pnpm install --offline` and does not need registry.npmjs.org.
#
# Rebuild triggers (any one):
#   - CLUSTER_FORCE_IMAGE_IMPORT=1
#   - image missing from containerd
#   - UI source fingerprint changed since last successful import
#
# Optional: RAG_UI_PREBUILT_TAR / offline mirror tar if the store cannot be
# fetched and no image exists yet.

rag_ui_source_fingerprint() {
  local ui_dir="$1"
  # Stable content id for when a rebuild is required (not git dirty noise alone).
  (
    cd "$ui_dir" || exit 1
    find . -type f \
      ! -path './.pnpm-fetch-store/*' \
      ! -path './node_modules/*' \
      ! -path './.next/*' \
      ! -path './coverage/*' \
      ! -path './dist/*' \
      -print0 2>/dev/null \
      | sort -z \
      | xargs -0 sha256sum 2>/dev/null \
      | sha256sum \
      | awk '{print $1}'
  )
}

rag_ui_lockfile_hash() {
  local lock="$1/pnpm-lock.yaml"
  sha256sum "$lock" 2>/dev/null | awk '{print $1}'
}

rag_ui_store_ready() {
  local store_dir="$1" lock_hash="$2"
  [[ -n "$lock_hash" ]] || return 1
  [[ -f "${store_dir}/.lockfile-sha" ]] || return 1
  [[ "$(cat "${store_dir}/.lockfile-sha" 2>/dev/null)" == "$lock_hash" ]] || return 1
  # Real package blobs (ignore marker files).
  find "$store_dir" -type f ! -name '.lockfile-sha' ! -name '.gitkeep' 2>/dev/null | head -1 | grep -q .
}

rag_ui_pick_registry() {
  local cand probe registries=()
  [[ -n "${NPM_CONFIG_REGISTRY:-}" ]] && registries+=("${NPM_CONFIG_REGISTRY}")
  registries+=(
    "https://registry.yarnpkg.com"
    "https://registry.npmmirror.com"
    "https://registry.npmjs.org"
  )
  for cand in "${registries[@]}"; do
    probe="${cand%/}/clsx/-/clsx-2.1.1.tgz"
    if curl -4 -fsS --max-time 30 -o /dev/null "$probe"; then
      printf '%s\n' "$cand"
      return 0
    fi
    echo "  npm registry unreachable: ${cand}" >&2
  done
  return 1
}

rag_ui_prefetch_store() {
  local ui_dir="$1" store_dir="$2" registry="$3"
  local attempt
  # Host curl can fetch yarnpkg tarballs; Alpine/musl inside docker often
  # ETIMEDOUT on the same URLs (IPv6 happy-eyeballs). Prefetch on the Ubuntu
  # host (glibc) — same network stack as the working curl -4 test.
  echo "  Prefetching UI packages into ${store_dir} via ${registry} (host pnpm)..."
  sudo mkdir -p "$store_dir"
  sudo chmod 777 "$store_dir" 2>/dev/null || true

  if ! ensure_host_nodejs; then
    echo "  ERROR: host Node.js required to prefetch UI packages."
    return 1
  fi
  # Match ui/Dockerfile pnpm pin. corepack often needs root to write the shim;
  # fall back to npm -g (same registry the host curl test already reached).
  local pnpm_bin=""
  if command -v pnpm >/dev/null 2>&1; then
    pnpm_bin="$(command -v pnpm)"
  else
    sudo corepack enable >/dev/null 2>&1 || true
    if sudo corepack prepare pnpm@10.33.4 --activate 2>/dev/null \
        && command -v pnpm >/dev/null 2>&1; then
      pnpm_bin="$(command -v pnpm)"
    elif sudo npm install -g pnpm@10.33.4; then
      pnpm_bin="$(command -v pnpm)"
    else
      echo "  ERROR: could not install pnpm@10.33.4 (corepack and npm -g both failed)."
      return 1
    fi
  fi
  echo "  using ${pnpm_bin} ($("$pnpm_bin" -v))"

  export NODE_OPTIONS="${NODE_OPTIONS:-} --dns-result-order=ipv4first"
  export npm_config_registry="$registry"
  export npm_config_fetch_retries=5
  export npm_config_fetch_retry_mintimeout=15000
  export npm_config_fetch_retry_maxtimeout=120000
  export npm_config_fetch_timeout=300000
  export npm_config_maxsockets=1

  for attempt in 1 2 3 4 5; do
    if (
      cd "$ui_dir" || exit 1
      "$pnpm_bin" fetch --store-dir "$store_dir"
    ); then
      return 0
    fi
    echo "  WARNING: host pnpm fetch failed (attempt ${attempt}/5); retrying..."
    sleep $((attempt * 10))
  done
  return 1
}

rag_ui_resolve_prebuilt_tar() {
  if [[ -n "${RAG_UI_PREBUILT_TAR:-}" && -f "${RAG_UI_PREBUILT_TAR}" ]]; then
    printf '%s\n' "$RAG_UI_PREBUILT_TAR"
    return 0
  fi
  local candidates=(
    "${REPO_ROOT}/offline/mirror/docker/ragtiny-ui_latest.tar"
    "${REPO_ROOT}/../offline/mirror/docker/ragtiny-ui_latest.tar"
  )
  local p
  for p in "${candidates[@]}"; do
    if [[ -f "$p" ]]; then
      printf '%s\n' "$p"
      return 0
    fi
  done
  return 1
}

# ensure_rag_ui_image
# Uses globals: REPO_ROOT, RAG_DATA_ROOT, CLUSTER_KIND, CLUSTER_FORCE_IMAGE_IMPORT,
# and chat-history build-args from deploy.sh.
ensure_rag_ui_image() {
  local ui_dir="${REPO_ROOT}/ui"
  local store_dir="${RAG_DATA_ROOT}/pnpm-ui-store"
  local stamp_dir="${RAG_DATA_ROOT}/.rag-ui-build"
  local stamp_file="${stamp_dir}/source.sha"
  local lock_hash src_hash last_hash registry prebuilt attempt build_id

  if [[ ! -f "${ui_dir}/Dockerfile" ]]; then
    echo "ERROR: ui/Dockerfile not found at ${ui_dir}/Dockerfile"
    return 1
  fi

  if ! command -v docker &>/dev/null; then
    if prebuilt="$(rag_ui_resolve_prebuilt_tar)"; then
      echo "  Docker not installed — importing prebuilt UI: ${prebuilt}"
      cluster_ctr_images_import "$prebuilt" "ragtiny-ui:latest"
      echo "  Image ready: ragtiny-ui:latest"
      return 0
    fi
    echo "ERROR: docker is required to build ragtiny-ui (or provide RAG_UI_PREBUILT_TAR)."
    return 1
  fi

  src_hash="$(rag_ui_source_fingerprint "$ui_dir")"
  last_hash="$(cat "$stamp_file" 2>/dev/null || true)"
  sudo mkdir -p "$stamp_dir"
  # Idempotent skip (same as historical k3s behaviour): image already present and
  # either fingerprint matches, or no stamp yet (adopt the running image).
  if [[ "${CLUSTER_FORCE_IMAGE_IMPORT:-0}" != "1" ]] && k3s_local_image_exists "ragtiny-ui:latest"; then
    if [[ -z "$last_hash" ]]; then
      echo "  ragtiny-ui:latest already in ${CLUSTER_KIND} containerd — recording fingerprint, skip rebuild"
      sudo tee "$stamp_file" >/dev/null <<<"$src_hash"
      return 0
    fi
    if [[ -n "$src_hash" && "$src_hash" == "$last_hash" ]]; then
      echo "  ragtiny-ui:latest up to date — skip"
      return 0
    fi
    echo "  UI sources changed since last build — rebuilding"
  fi

  lock_hash="$(rag_ui_lockfile_hash "$ui_dir")"
  sudo mkdir -p "$store_dir" "$stamp_dir"

  if rag_ui_store_ready "$store_dir" "$lock_hash"; then
    echo "  pnpm store ready for lockfile ${lock_hash:0:12}… at ${store_dir}"
  else
    echo "  pnpm store missing/outdated for this lockfile — one-time fetch required"
    if ! registry="$(rag_ui_pick_registry)"; then
      if prebuilt="$(rag_ui_resolve_prebuilt_tar)"; then
        echo "  No registry reachable — importing prebuilt UI tar: ${prebuilt}"
        cluster_ctr_images_import "$prebuilt" "ragtiny-ui:latest"
        sudo tee "$stamp_file" >/dev/null <<<"$src_hash"
        echo "  Image ready: ragtiny-ui:latest"
        return 0
      fi
      echo "ERROR: UI deps store empty and no npm registry reachable."
      echo "  Store path: ${store_dir}"
      echo "  Populate once when HTTPS works (re-run deploy), or place ragtiny-ui_latest.tar for import."
      return 1
    fi
    echo "  Using registry: ${registry}"
    if ! rag_ui_prefetch_store "$ui_dir" "$store_dir" "$registry"; then
      if prebuilt="$(rag_ui_resolve_prebuilt_tar)"; then
        echo "  Prefetch failed — importing prebuilt UI tar: ${prebuilt}"
        cluster_ctr_images_import "$prebuilt" "ragtiny-ui:latest"
        sudo tee "$stamp_file" >/dev/null <<<"$src_hash"
        echo "  Image ready: ragtiny-ui:latest"
        return 0
      fi
      echo "ERROR: pnpm fetch failed; cannot build UI offline."
      return 1
    fi
    printf '%s\n' "$lock_hash" | sudo tee "${store_dir}/.lockfile-sha" >/dev/null
    echo "  pnpm store saved at ${store_dir} (survives git pull/reset)"
  fi

  # Stage store into build context for COPY (bind via symlink into ui/).
  rm -rf "${ui_dir}/.pnpm-fetch-store"
  mkdir -p "${ui_dir}/.pnpm-fetch-store"
  # Copy store into context (docker build context cannot follow abs symlinks outside context reliably).
  sudo rsync -a --delete "${store_dir}/" "${ui_dir}/.pnpm-fetch-store/" 2>/dev/null \
    || sudo cp -a "${store_dir}/." "${ui_dir}/.pnpm-fetch-store/"

  build_id="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  if ! git -C "$REPO_ROOT" diff --quiet 2>/dev/null; then
    build_id="${build_id}-dirty"
  fi
  echo "  UI build id: ${build_id}"
  ensure_docker_base_images "${ui_dir}/Dockerfile"

  for attempt in 1 2 3; do
    echo "  docker build ragtiny-ui:latest (attempt ${attempt}/3, offline store)..."
    if sudo docker build \
        --network=host \
        --build-arg "RAG_UI_BUILD_ID=${build_id}" \
        --build-arg "NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES=${NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES}" \
        --build-arg "NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS}" \
        --build-arg "NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS}" \
        --build-arg "NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS}" \
        -t ragtiny-ui:latest "$ui_dir/"; then
      echo "  Importing image into ${CLUSTER_KIND} containerd..."
      sudo docker save ragtiny-ui:latest | cluster_ctr_images_import - "ragtiny-ui:latest"
      sudo tee "$stamp_file" >/dev/null <<<"$src_hash"
      echo "  Image ready: ragtiny-ui:latest"
      echo "  Pruning docker build cache + dangling images..."
      sudo docker builder prune -f >/dev/null || true
      sudo docker image prune -f >/dev/null || true
      return 0
    fi
    sleep $((attempt * 15))
  done
  echo "ERROR: UI docker build failed (offline install from ${store_dir})."
  return 1
}

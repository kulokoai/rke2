#!/usr/bin/env bash
set -euo pipefail

# Non-interactive Ubuntu deploy (npm/vsce must not prompt).
export CI=true
export npm_config_update_notifier=false
export NPM_CONFIG_FUND=false
export NPM_CONFIG_AUDIT=false
export DEBIAN_FRONTEND=noninteractive

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/custom-conf.sh
source "$SCRIPT_DIR/lib/custom-conf.sh"
# shellcheck source=lib/verify-ingest-stack.sh
source "$SCRIPT_DIR/lib/verify-ingest-stack.sh"
# shellcheck source=lib/verify-ingest-callbacks.sh
source "$SCRIPT_DIR/lib/verify-ingest-callbacks.sh"
# shellcheck source=lib/ensure-pre-ingest.sh
source "$SCRIPT_DIR/lib/ensure-pre-ingest.sh"
# shellcheck source=lib/ensure-docling.sh
source "$SCRIPT_DIR/lib/ensure-docling.sh"
# shellcheck source=lib/cluster-runtime.sh
source "$SCRIPT_DIR/lib/cluster-runtime.sh"
# shellcheck source=lib/ingress-vip.sh
source "$SCRIPT_DIR/lib/ingress-vip.sh"
# shellcheck source=lib/nvidia-gpu.sh
source "$SCRIPT_DIR/lib/nvidia-gpu.sh"
# shellcheck source=lib/ollama-models.sh
source "$SCRIPT_DIR/lib/ollama-models.sh"
# shellcheck source=lib/node-red-flows-cm.sh
source "$SCRIPT_DIR/lib/node-red-flows-cm.sh"
# shellcheck source=lib/k3s-local-image.sh
source "$SCRIPT_DIR/lib/k3s-local-image.sh"
# shellcheck source=lib/kuloko-control-plane.sh
source "$SCRIPT_DIR/lib/kuloko-control-plane.sh"
# Optional per-server overrides. NOTE: auto/custom.conf is TRACKED in git, not
# gitignored as previously documented — keep secrets out of it.
#
# Precedence, highest first (rag_load_custom_conf only sets keys that are still
# unset, so whoever sets a key first wins):
#   1. command-line env    OLLAMA_NUM_PARALLEL=4 ./auto/deploy.sh
#   2. auto/custom.conf    per-SITE settings, same on every box at this site
#   3. RAG_PROFILE file    per-HARDWARE-CLASS settings (auto/profiles/*.conf)
#   4. deploy.sh defaults  the 24 GB reference box
CUSTOM_CONF="${CUSTOM_CONF:-$SCRIPT_DIR/custom.conf}"
rag_load_custom_conf "$CUSTOM_CONF"
# RAG_PROFILE=gpu-12gb ./auto/deploy.sh  ->  loads auto/profiles/gpu-12gb.conf
# RAG_PROFILE=gpu-16gb ./auto/deploy.sh  ->  loads auto/profiles/gpu-16gb.conf
# Unset = current behaviour exactly (deploy.sh defaults = 24 GB reference).
if [[ -n "${RAG_PROFILE:-}" ]]; then
  RAG_PROFILE_CONF="$SCRIPT_DIR/profiles/${RAG_PROFILE}.conf"
  if [[ ! -f "$RAG_PROFILE_CONF" ]]; then
    echo "ERROR: RAG_PROFILE=${RAG_PROFILE} but ${RAG_PROFILE_CONF} does not exist."
    echo "  Available: $(ls -1 "$SCRIPT_DIR/profiles"/*.conf 2>/dev/null | xargs -n1 basename 2>/dev/null | sed 's/\.conf$//' | tr '\n' ' ')"
    exit 1
  fi
  rag_load_custom_conf "$RAG_PROFILE_CONF"
fi
OFFLINE_LIB="${REPO_ROOT}/offline/lib.sh"
# shellcheck source=lib/vscode-artifacts.sh
source "$SCRIPT_DIR/lib/vscode-artifacts.sh"
# shellcheck source=lib/prep-runtime-check.sh
source "$SCRIPT_DIR/lib/prep-runtime-check.sh"
if [[ -f "$OFFLINE_LIB" ]]; then
  # shellcheck source=../offline/lib.sh
  source "$OFFLINE_LIB"
fi
# OFFLINE=1 is an alias for OFFLINE_DEPLOY=1 (see infra/localrepo.md).
[[ "${OFFLINE:-}" == "1" ]] && export OFFLINE_DEPLOY=1
CLUSTER_KIND="$(cluster_runtime_kind)"
export CLUSTER_RUNTIME_KIND="$CLUSTER_KIND"
if [[ "${OFFLINE_DEPLOY:-}" == "1" ]]; then
  echo "=== RAG Stack — ${CLUSTER_KIND} deploy (OFFLINE) ==="
  echo "  Mirror: ${RAG_MIRROR_ROOT:-$(offline_mirror_root 2>/dev/null || echo "<unset>")}"
else
  echo "=== RAG Stack — ${CLUSTER_KIND} deploy ==="
fi

export PATH="${PATH}:/var/lib/rancher/rke2/bin:/usr/local/bin"
if ! ensure_cluster_kubeconfig; then
  exit 1
fi
echo "  runtime=${CLUSTER_KIND}  KUBECONFIG=${KUBECONFIG}"
# Refuse to proceed while rke2-server is still activating / API refused.
if ! cluster_wait_api 600; then
  exit 1
fi
# Pin imagePullPolicy:Never workloads to this node (peer sync is off by default).
_builder="$(hostname -s 2>/dev/null || hostname)"
kubectl label node "$_builder" kuloko.io/local-images=true --overwrite 2>/dev/null \
  || echo "  WARNING: could not label ${_builder} kuloko.io/local-images=true"
unset _builder
ensure_rag_data_root_link

###############################################
# Preflight: disk space for containerd/images
# This VM's root disk is often small on Azure.
# Ollama and other images can be large; fail early
# with an actionable error if /var is too small.
###############################################

CLUSTER_CONTAINERD_DIR="$(cluster_containerd_dir)"
MIN_FREE_GB="${MIN_FREE_GB:-15}"
if [[ -d "$CLUSTER_CONTAINERD_DIR" ]]; then
  FREE_KB="$(df -Pk "$CLUSTER_CONTAINERD_DIR" | awk 'NR==2 {print $4}')"
  FREE_GB="$((FREE_KB / 1024 / 1024))"
  if (( FREE_GB < MIN_FREE_GB )); then
    echo "ERROR: Not enough free disk space for container images."
    echo "  Path:        $CLUSTER_CONTAINERD_DIR"
    echo "  Free:        ${FREE_GB}GiB"
    echo "  Required:    >= ${MIN_FREE_GB}GiB (set MIN_FREE_GB env var to override)"
    echo ""
    echo "Fix (production): increase the VM OS disk or move rancher/containerd data to a larger disk."
    echo "This host often has extra space under /mnt or /data. Recommended approach:"
    echo "  - Stop rke2-server / rke2-agent (or k3s)"
    echo "  - Move /var/lib/rancher to a large disk (e.g. /data/rancher)"
    echo "  - Bind-mount it back to /var/lib/rancher via /etc/fstab"
    echo ""
    if [[ "$CLUSTER_KIND" == "rke2" ]]; then
      echo "Temporary cleanup: sudo /var/lib/rancher/rke2/bin/crictl -r unix:///run/k3s/containerd/containerd.sock rmi --prune"
    else
      echo "Temporary cleanup: sudo k3s crictl rmi --prune"
    fi
    exit 1
  fi
fi

# ── 1. Prepare host directories (must match auto/01-storage.yaml hostPath values) ──
# Never use RAG_DATA_ROOT=/ — a mistaken chmod there would hit the real root filesystem.
RAG_DATA_ROOT="${RAG_DATA_ROOT:-/mnt/data}"
RAG_DATA_ROOT="${RAG_DATA_ROOT%/}"
case "$RAG_DATA_ROOT" in
  ""|/|/bin|/boot|/dev|/etc|/lib*|/proc|/root|/run|/sbin|/sys|/usr|/var)
    echo "ERROR: RAG_DATA_ROOT must be a dedicated data path (e.g. /mnt/data), not: ${RAG_DATA_ROOT:-<empty>}"
    exit 1 ;;
esac
if [[ "${#RAG_DATA_ROOT}" -lt 2 ]] || [[ "$RAG_DATA_ROOT" != /* ]]; then
  echo "ERROR: RAG_DATA_ROOT must be an absolute path with length >= 2 (got: ${RAG_DATA_ROOT})"
  exit 1
fi

echo "[1/8] Creating host directories under ${RAG_DATA_ROOT}..."
if ! sudo mkdir -p "${RAG_DATA_ROOT}/.rag-write-test" 2>/dev/null; then
  echo "ERROR: Cannot write under ${RAG_DATA_ROOT} (e.g. Operation not permitted)."
  echo "  Check:  sudo mount | grep -E ' /mnt|/mnt/data' ; ls -ld /mnt /mnt/data 2>/dev/null"
  echo "  Or mount your partition at ${RAG_DATA_ROOT} (see appliance/ubuntu)."
  exit 1
fi
sudo rmdir "${RAG_DATA_ROOT}/.rag-write-test" 2>/dev/null || true

# Directories are created one at a time so we know which are new. A blanket
# `chmod -R 777` over the whole data root walks every model blob, Qdrant segment and
# ingested file on every deploy, which gets slower as data grows. Only directories
# created by this run are chmod'ed recursively (they are empty); existing ones get a
# non-recursive chmod. Set RAG_CHMOD_RECURSIVE=1 to restore the old full-tree behaviour
# (e.g. after restoring data from a backup with wrong permissions).
_rag_new_dirs=()
_rag_existing_dirs=()
_rag_mkdir() {
  local d="$1"
  if sudo test -d "$d"; then
    _rag_existing_dirs+=("$d")
  else
    sudo mkdir -p "$d"
    _rag_new_dirs+=("$d")
  fi
}

# Includes cxo-ui, kuloko-db + redis (control plane), prometheus + grafana (monitoring stack).
_rag_top=(postgres ollama qdrant docling shared node-red cxo-ui kuloko-db redis prometheus grafana)
for _d in "${_rag_top[@]}"; do
  _rag_mkdir "${RAG_DATA_ROOT}/${_d}"
done
_rag_shared=(rag-files extracted-images docling-scratch)
for _d in "${_rag_shared[@]}"; do
  _rag_mkdir "${RAG_DATA_ROOT}/shared/${_d}"
done
_rag_files=(pending pending-code processed landing failed meta)
for _d in "${_rag_files[@]}"; do
  _rag_mkdir "${RAG_DATA_ROOT}/shared/rag-files/${_d}"
done

if [[ "${RAG_CHMOD_RECURSIVE:-0}" == "1" ]]; then
  echo "  RAG_CHMOD_RECURSIVE=1 — chmod -R 777 ${RAG_DATA_ROOT} (slow on large data)..."
  sudo chmod -R 777 "${RAG_DATA_ROOT}"
else
  sudo chmod 777 "${RAG_DATA_ROOT}" "${_rag_existing_dirs[@]}"
  if (( ${#_rag_new_dirs[@]} > 0 )); then
    sudo chmod -R 777 "${_rag_new_dirs[@]}"
  fi
fi
unset _rag_new_dirs _rag_existing_dirs

# ── 1b. Traefik (required by Ingress manifests; installed on RKE2 if missing) ──
echo "[1b/8] Ensuring Traefik IngressClass + CRDs..."
if ! ensure_traefik_ingress "$SCRIPT_DIR"; then
  exit 1
fi

# ── 1c. Ingress VIP (keepalived DaemonSet) so *.rag.local fails over ──
echo "[1c/8] Ensuring ingress VIP (keepalived) for *.rag.local..."
if ! ensure_ingress_vip; then
  exit 1
fi

# ── 2. Foundation: namespace, storage, secrets, configmaps ──
echo "[2/8] Applying namespace, storage, secrets, configmaps..."
kubectl apply -f "$SCRIPT_DIR/00-namespace.yaml"
echo "  Ensuring appliance TLS and exporting auto/tls.crt..."
ensure_appliance_tls "$REPO_ROOT"

# Static PVs use Retain + local-storage; deleting namespace rag removes PVCs but leaves PVs
# Released with a stale claimRef, so new PVCs stay Pending. Delete only Released PVs so
# 01-storage.yaml can recreate them (Bound PVs on a live stack are untouched).
echo "  Checking static PVs (remove Released only)..."
# pv-cxo-ui is created by 15-rag-ui-deploy.yaml; pv-prometheus / pv-grafana by 40-monitoring.yaml.
STATIC_PVS=(pv-postgres pv-docling pv-node-red pv-ollama pv-qdrant pv-shared pv-cxo-ui pv-kuloko-db pv-redis pv-prometheus pv-grafana)
for pv in "${STATIC_PVS[@]}"; do
  phase="$(kubectl get pv "$pv" -o jsonpath='{.status.phase}' 2>/dev/null || true)"
  if [[ "$phase" == "Released" ]]; then
    echo "  Deleting Released PV $pv (will be recreated from 01-storage.yaml)..."
    kubectl delete pv "$pv" --wait=true
  fi
done

kubectl apply -f "$SCRIPT_DIR/01-storage.yaml"
rag_ensure_postgres_secret "$SCRIPT_DIR/02-secrets.yaml" || exit 1
kubectl apply -f "$SCRIPT_DIR/03-configmaps.yaml"

# Traefik Middleware (cors) + ServersTransport (query-long-timeout) MUST exist
# before Services that annotate them (rag-ui, node-red, kuloko-api). Applying
# those Services first leaves Traefik with "middleware does not exist" /
# "servers transport not found" and the UI returns "no available server".
# Re-applied again in step 6 after workloads are up (idempotent).
echo "  Applying Traefik Middleware/ServersTransport/Ingress early (before annotated Services)..."
kubectl apply -f "$SCRIPT_DIR/30-ingress.yaml"

# ── Site tuning defaults (override via auto/custom.conf or env on CLI) ───────
# Storage / preflight
export RAG_DATA_ROOT="${RAG_DATA_ROOT:-/mnt/data}"
export MIN_FREE_GB="${MIN_FREE_GB:-15}"

# Ollama pod (auto/12-ollama.yaml; applied via kubectl set env)
export OLLAMA_NUM_PARALLEL="${OLLAMA_NUM_PARALLEL:-6}"
export OLLAMA_MAX_QUEUE="${OLLAMA_MAX_QUEUE:-1024}"
export OLLAMA_KEEP_ALIVE="${OLLAMA_KEEP_ALIVE:-30m}"

# Query / generation (read by the checked-in Node-RED flow)
export OLLAMA_NUM_CTX="${OLLAMA_NUM_CTX:-8192}"
export QUERY_NUM_PREDICT="${QUERY_NUM_PREDICT:-200}"
export QUERY_NUM_PREDICT_CODE="${QUERY_NUM_PREDICT_CODE:-1024}"
export QUERY_MAX_CTX_CHARS="${QUERY_MAX_CTX_CHARS:-16000}"
export QUERY_MAX_PER_SOURCE="${QUERY_MAX_PER_SOURCE:-4}"
export QUERY_TEMPERATURE="${QUERY_TEMPERATURE:-0.1}"
export QUERY_TEMPERATURE_CODE="${QUERY_TEMPERATURE_CODE:-0.2}"
export QDRANT_TOP_K="${QDRANT_TOP_K:-60}"
export QUERY_MIN_VECTOR_SCORE="${QUERY_MIN_VECTOR_SCORE:-0.35}"
export QUERY_KEYWORD_MIN_MATCHES="${QUERY_KEYWORD_MIN_MATCHES:-2}"

# Hybrid dense (Ollama) + sparse BM25 (CPU sparse-embed sidecar) via Qdrant fusion
export HYBRID_SPARSE_ENABLED="${HYBRID_SPARSE_ENABLED:-1}"
export SPARSE_EMBED_URL="${SPARSE_EMBED_URL:-http://sparse-embed.rag.svc.cluster.local:8080}"
export SPARSE_EMBED_MODEL="${SPARSE_EMBED_MODEL:-Qdrant/bm25}"

# Chat history — Node-RED re-sanitizes; UI limits baked at docker build
export CHAT_HISTORY_MAX_MESSAGES="${CHAT_HISTORY_MAX_MESSAGES:-6}"
export CHAT_HISTORY_MAX_CHARS_PER_MSG="${CHAT_HISTORY_MAX_CHARS_PER_MSG:-800}"
export CHAT_HISTORY_TOTAL_CHARS="${CHAT_HISTORY_TOTAL_CHARS:-2400}"
export NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES="${NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES:-${CHAT_HISTORY_MAX_MESSAGES}}"
export NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS="${NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS:-500}"
export NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS="${NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS:-700}"
export NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS="${NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS:-${CHAT_HISTORY_TOTAL_CHARS}}"

# Node-RED heap + pod resources (auto/16-node-red.yaml; applied via kubectl set
# env / set resources, same pattern as rag-ui). The heap MUST stay below the pod
# memory limit. Both scale with INGEST_MAX_INFLIGHT, so the GPU profiles set
# them together — see auto/profiles/*.conf.
export NODE_RED_HEAP_MB="${NODE_RED_HEAP_MB:-11264}"
export NODE_RED_MEMORY_LIMIT="${NODE_RED_MEMORY_LIMIT:-14Gi}"
export NODE_RED_MEMORY_REQUEST="${NODE_RED_MEMORY_REQUEST:-6Gi}"
export NODE_RED_CPU_LIMIT="${NODE_RED_CPU_LIMIT:-4}"
export NODE_RED_CPU_REQUEST="${NODE_RED_CPU_REQUEST:-200m}"

# Ingest throughput — read by the checked-in Node-RED flow.
export GENERAL_INGEST_POLL_SEC="${GENERAL_INGEST_POLL_SEC:-1}"
export GENERAL_INGEST_FILES_PER_SEC="${GENERAL_INGEST_FILES_PER_SEC:-400}"
export GENERAL_INGEST_CHUNKS_PER_SEC="${GENERAL_INGEST_CHUNKS_PER_SEC:-400}"
export CODE_INGEST_POLL_SEC="${CODE_INGEST_POLL_SEC:-5}"
export CODE_INGEST_FILES_PER_SEC="${CODE_INGEST_FILES_PER_SEC:-10}"
export CODE_INGEST_CHUNKS_PER_SEC="${CODE_INGEST_CHUNKS_PER_SEC:-40}"
# Single-stack cxolab2 uses general pending/ only; keep 0 so deploy does not re-enable code001inject poll.
export CODE_INGEST_ENABLED="${CODE_INGEST_ENABLED:-0}"
export DOCLING_POLL_SEC="${DOCLING_POLL_SEC:-0.5}"
# 160/96 = tuningingest.md steps 5+7 (verified stable at 128/64 with 14Gi pod).
# Roll back with INGEST_MAX_INFLIGHT=160 INGEST_EMBED_BATCH=96 ./auto/deploy.sh
export INGEST_MAX_INFLIGHT="${INGEST_MAX_INFLIGHT:-192}"
export INGEST_MAX_FILES_PER_POLL="${INGEST_MAX_FILES_PER_POLL:-400}"
export INGEST_DEDUPE_TTL_SEC="${INGEST_DEDUPE_TTL_SEC:-300}"
export INGEST_INFLIGHT_MAX_SEC="${INGEST_INFLIGHT_MAX_SEC:-900}"
export INGEST_STALE_PROCESSING_SEC="${INGEST_STALE_PROCESSING_SEC:-300}"
export INGEST_STALE_PENDING_SEC="${INGEST_STALE_PENDING_SEC:-600}"
export DOCLING_MAX_WAIT_SEC="${DOCLING_MAX_WAIT_SEC:-600}"
export INGEST_EMBED_BATCH="${INGEST_EMBED_BATCH:-128}"
export INGEST_EMBED_BATCH_INTERVAL_SEC="${INGEST_EMBED_BATCH_INTERVAL_SEC:-0.25}"
export INGEST_EMBED_MAX_RETRIES="${INGEST_EMBED_MAX_RETRIES:-5}"
export INGEST_EMBED_MAX_SPLITS="${INGEST_EMBED_MAX_SPLITS:-4}"
export INGEST_AUTO_REQUEUE_FAILED="${INGEST_AUTO_REQUEUE_FAILED:-1}"
export INGEST_FAILED_REQUEUE_PER_POLL="${INGEST_FAILED_REQUEUE_PER_POLL:-80}"
export INGEST_FAILED_MAX_RETRIES="${INGEST_FAILED_MAX_RETRIES:-12}"
export OLLAMA_EMBED_TIMEOUT_MS="${OLLAMA_EMBED_TIMEOUT_MS:-300000}"
export DOCLING_NUM_WORKERS="${DOCLING_NUM_WORKERS:-8}"
# Docling CPU replica (auto/13b-docling-cpu.yaml): percent of FAST-PASS
# conversions routed to it. OCR passes always run on the GPU pod. 0 = everything
# on the GPU pod.
export DOCLING_CPU_SHARE="${DOCLING_CPU_SHARE:-0}"
export DOCLING_CPU_NUM_WORKERS="${DOCLING_CPU_NUM_WORKERS:-8}"
export DOCLING_TWO_PASS_OCR="${DOCLING_TWO_PASS_OCR:-1}"
export DOCLING_OCR_RETRY_MIN_CHARS="${DOCLING_OCR_RETRY_MIN_CHARS:-80}"
export DOCLING_OCR_RETRY_MIN_CHARS_PER_PAGE="${DOCLING_OCR_RETRY_MIN_CHARS_PER_PAGE:-400}"
# Pre-ingest PDF profiler (pre-ingest/; auto/17b-pre-ingest.yaml).
export PRE_INGEST_ENABLED="${PRE_INGEST_ENABLED:-1}"
export PRE_INGEST_URL="${PRE_INGEST_URL:-http://pre-ingest:8090}"
export PRE_INGEST_TIMEOUT_MS="${PRE_INGEST_TIMEOUT_MS:-8000}"
export PRE_INGEST_FASTPATH_MIN_CHARS="${PRE_INGEST_FASTPATH_MIN_CHARS:-200}"
export PRE_INGEST_FASTPATH_MAX_IMG_COVERAGE="${PRE_INGEST_FASTPATH_MAX_IMG_COVERAGE:-0.15}"
export PRE_INGEST_FASTPATH_MIN_CHARS_PER_PAGE="${PRE_INGEST_FASTPATH_MIN_CHARS_PER_PAGE:-400}"
export IMAGE_INGEST_ENABLED="${IMAGE_INGEST_ENABLED:-1}"
export IMAGE_VISION_MODEL="${IMAGE_VISION_MODEL:-qwen3-vl:4b-instruct}"
# Video uploads. Off unless a deploy sets it. QA turns it on for the end-to-end
# test; the default stays off so a box that has not opted in still refuses video.
export KULOKO_VIDEO_INGEST_ENABLED="${KULOKO_VIDEO_INGEST_ENABLED:-false}"
# WP-V5: faces seen in videos indexed into the face store. Per agency (after its
# own privacy impact assessment); off by default.
export KULOKO_VIDEO_FACE_INDEX="${KULOKO_VIDEO_FACE_INDEX:-false}"
# Prep video Docling JSON size cap (bytes). Over → appliance prepares the video.
# Default 2 GiB (was 128 MiB).
export KULOKO_VIDEO_MAX_EXTRACTION_BYTES="${KULOKO_VIDEO_MAX_EXTRACTION_BYTES:-2147483648}"
export KULOKO_STRUCTURED_DB_ENABLED="${KULOKO_STRUCTURED_DB_ENABLED:-false}"
# A trailing space in custom.conf is not a boolean and crash-loops kuloko-api.
KULOKO_VIDEO_INGEST_ENABLED="${KULOKO_VIDEO_INGEST_ENABLED//[[:space:]]/}"
KULOKO_VIDEO_FACE_INDEX="${KULOKO_VIDEO_FACE_INDEX//[[:space:]]/}"
KULOKO_STRUCTURED_DB_ENABLED="${KULOKO_STRUCTURED_DB_ENABLED//[[:space:]]/}"
KULOKO_VIDEO_MAX_EXTRACTION_BYTES="${KULOKO_VIDEO_MAX_EXTRACTION_BYTES//[[:space:]]/}"

# PDF upload routing
export PDF_PAGE_SPLIT="${PDF_PAGE_SPLIT:-conditional}"
export PDF_SPLIT_MIN_PAGES="${PDF_SPLIT_MIN_PAGES:-80}"
export PDF_SPLIT_MAX_MB="${PDF_SPLIT_MAX_MB:-0}"

# Nightly maintenance (auto/backup.sh, auto/retention.sh)
export BACKUP_ROOT="${BACKUP_ROOT:-/mnt/backup}"
export BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"
export RETENTION_DAYS="${RETENTION_DAYS:-90}"

# Optional stack features
export ENABLE_MONITORING="${ENABLE_MONITORING:-true}"
export ENABLE_GITOPS="${ENABLE_GITOPS:-false}"

# Ollama model tags (flows, rag-ui, ollama-pull job)
export OLLAMA_EMBED_MODEL="${OLLAMA_EMBED_MODEL:-nomic-embed-text:137m-v1.5-fp16}"
export OLLAMA_CHAT_MODEL_GENERAL="${OLLAMA_CHAT_MODEL_GENERAL:-qwen2.5:14b-instruct-q4_K_M}"
export OLLAMA_CHAT_MODEL_PHI4="${OLLAMA_CHAT_MODEL_PHI4:-phi4:14b-q4_K_M}"
export OLLAMA_CHAT_MODEL_CODE="${OLLAMA_CHAT_MODEL_CODE:-qwen2.5-coder:14b-instruct-q5_K_M}"

# Document chunking (Docling markdown path)
export INGEST_CHUNK_MAX_CHARS="${INGEST_CHUNK_MAX_CHARS:-2400}"
export INGEST_CHUNK_OVERLAP_CHARS="${INGEST_CHUNK_OVERLAP_CHARS:-200}"
export INGEST_CHUNK_DUAL_MAX_CHARS="${INGEST_CHUNK_DUAL_MAX_CHARS:-8000}"

# Code file chunking
export INGEST_CODE_CHUNK_MAX_CHARS="${INGEST_CODE_CHUNK_MAX_CHARS:-3000}"
export INGEST_CODE_CHUNK_OVERLAP_CHARS="${INGEST_CODE_CHUNK_OVERLAP_CHARS:-400}"
export INGEST_CODE_CHUNK_DUAL_MAX_CHARS="${INGEST_CODE_CHUNK_DUAL_MAX_CHARS:-12000}"

# Max characters sent to Ollama embed API per chunk (ingest + query paths)
export INGEST_EMBED_MAX_CHARS="${INGEST_EMBED_MAX_CHARS:-6000}"

# /query HTTP node timeouts in milliseconds
export QUERY_TIMEOUT_EMBED_MS="${QUERY_TIMEOUT_EMBED_MS:-180000}"
export QUERY_TIMEOUT_QDRANT_MS="${QUERY_TIMEOUT_QDRANT_MS:-60000}"
export QUERY_TIMEOUT_GENERATE_MS="${QUERY_TIMEOUT_GENERATE_MS:-600000}"

# CXO UI pod (auto/15-rag-ui-deploy.yaml; applied via kubectl set resources/env)
export RAG_UI_MEMORY_LIMIT="${RAG_UI_MEMORY_LIMIT:-2Gi}"
export RAG_UI_MEMORY_REQUEST="${RAG_UI_MEMORY_REQUEST:-512Mi}"
export RAG_UI_CPU_LIMIT="${RAG_UI_CPU_LIMIT:-1}"
export RAG_UI_CPU_REQUEST="${RAG_UI_CPU_REQUEST:-250m}"
export RAG_UI_HEAP_MB="${RAG_UI_HEAP_MB:-1536}"
export UPLOAD_FORWARD_TIMEOUT_MS="${UPLOAD_FORWARD_TIMEOUT_MS:-600000}"
export UPLOAD_FORWARD_CONCURRENCY="${UPLOAD_FORWARD_CONCURRENCY:-2}"
export UPLOAD_CLIENT_CONCURRENCY="${UPLOAD_CLIENT_CONCURRENCY:-2}"
export UPLOAD_CLIENT_MAX_RETRIES="${UPLOAD_CLIENT_MAX_RETRIES:-10}"
# First administrator (kuloko-api bootstrap; see auto/lib/kuloko-control-plane.sh).
# KULOKO_ADMIN_USERNAME (default admin) / KULOKO_ADMIN_PASSWORD (optional, min 12 chars)
# are read from auto/custom.conf or the environment; unset password => random, shown once.

# Grafana (auto/40-monitoring.yaml; applied when ENABLE_MONITORING=true)
export GRAFANA_ADMIN_PASSWORD="${GRAFANA_ADMIN_PASSWORD:-admin}"

echo "[preflight] Image build sources..."
if ! preflight_k3s_image_sources; then
  exit 1
fi

RAG_DATA_ROOT="${RAG_DATA_ROOT%/}"
echo "[2b/8] Seeding Node-RED flows: ragtiny.json..."
echo "  Ingest tuning: poll=${GENERAL_INGEST_POLL_SEC}s general=${GENERAL_INGEST_FILES_PER_SEC}/s inflight=${INGEST_MAX_INFLIGHT} docling_poll=${DOCLING_POLL_SEC}s workers=${DOCLING_NUM_WORKERS}"
RAGTINY_PATH="$SCRIPT_DIR/../appliance/ragtiny.json"
APPLY_FLOW_CUSTOM_CONF="$SCRIPT_DIR/../scripts/apply-flow-custom-conf.cjs"
if [[ ! -f "$RAGTINY_PATH" ]]; then
  echo "ERROR: Could not find ragtiny.json at: $RAGTINY_PATH"
  exit 1
fi
FLOW_RENDERED="$(mktemp)"
if [[ -f "$APPLY_FLOW_CUSTOM_CONF" ]]; then
  echo "  Applying custom.conf flow overrides (query timeouts, ingest poll/rates)..."
  ensure_host_nodejs
  node "$APPLY_FLOW_CUSTOM_CONF" "$RAGTINY_PATH" "$FLOW_RENDERED"
  # WP-V5: a waiting video is not a failure, its wait backs off, and a failure
  # is final (scripts/patch-flows-video-wait-backoff.cjs). appliance/ragtiny.json
  # already carries it, so this is a no-op unless the flow lost it.
  node "$SCRIPT_DIR/../scripts/patch-flows-video-wait-backoff.cjs" "$FLOW_RENDERED" || {
    echo "ERROR: patch-flows-video-wait-backoff.cjs could not patch the Node-RED flow."
    exit 1
  }
  rm -f "$FLOW_RENDERED".bak-video-wait-backoff-*
  # WP-AC1: every document chunk carries document_name, its governing document
  # (scripts/patch-flows-document-name-payload.cjs). appliance/ragtiny.json
  # already carries it, so this is a no-op unless the flow lost it.
  node "$SCRIPT_DIR/../scripts/patch-flows-document-name-payload.cjs" "$FLOW_RENDERED" || {
    echo "ERROR: patch-flows-document-name-payload.cjs could not patch the Node-RED flow."
    exit 1
  }
  rm -f "$FLOW_RENDERED".bak-document-name-*
else
  cp "$RAGTINY_PATH" "$FLOW_RENDERED"
fi

apply_node_red_flows_configmap "$FLOW_RENDERED"
rm -f "$FLOW_RENDERED"

# ── 2c. Build CXO UI Docker image (ragtiny-ui:latest) ──
# Builds on this Ubuntu host via docker (required for single-node deploy).
# registry.npmjs.org ETIMEDOUT is common on the lab uplink — host networking,
# pnpm retries in ui/Dockerfile, and up to 3 outer build attempts handle it.
# Skip rebuild when the image is already in containerd unless forced
# (CLUSTER_FORCE_IMAGE_IMPORT=1), same as other local images.
echo "[2c/8] Building CXO UI image (ragtiny-ui:latest)..."
UI_DIR="$REPO_ROOT/ui"
if [[ ! -f "$UI_DIR/Dockerfile" ]]; then
  echo "ERROR: ui/Dockerfile not found at $UI_DIR/Dockerfile"
  exit 1
fi
_UI_BUILD=0
if command -v docker &>/dev/null; then
  _UI_BUILD=1
elif [[ -n "${RAG_UI_PREBUILT_TAR:-}" && -f "${RAG_UI_PREBUILT_TAR}" ]]; then
  echo "  WARNING: docker is not installed. Importing ${RAG_UI_PREBUILT_TAR}."
  echo "  That tar is not built from this checkout."
  cluster_ctr_images_import "${RAG_UI_PREBUILT_TAR}" "ragtiny-ui:latest"
  echo "  Image ready: ragtiny-ui:latest"
elif [[ "${OFFLINE_DEPLOY:-}" == "1" ]]; then
  echo "ERROR: docker is required to build ragtiny-ui from this checkout, and no UI tar is available."
  exit 1
else
  echo "  Docker not found — installing..."
  if ! curl -fsSL https://get.docker.com | sudo sh; then
    echo "  get.docker.com failed — repairing dpkg and installing docker-ce via apt..."
    sudo dpkg --configure -a || true
    sudo apt-get -f install -y || true
    sudo apt-get update -y
    if ! sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
        docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin; then
      echo "ERROR: Docker install failed. Fix apt/dpkg, then re-run ./auto/deploy.sh"
      echo "  sudo dpkg --configure -a && sudo apt-get -f install -y"
      echo "  curl -fsSL https://get.docker.com | sudo sh"
      exit 1
    fi
  fi
  sudo systemctl enable --now docker
  if ! command -v docker &>/dev/null; then
    echo "ERROR: docker still not on PATH after install."
    exit 1
  fi
  _UI_BUILD=1
fi
if [[ "$_UI_BUILD" == "1" ]]; then
  if [[ "${CLUSTER_FORCE_IMAGE_IMPORT:-0}" != "1" ]] && k3s_local_image_exists "ragtiny-ui:latest"; then
    echo "  Image already in ${CLUSTER_KIND} containerd: ragtiny-ui:latest (skip build/import)"
    echo "  Set CLUSTER_FORCE_IMAGE_IMPORT=1 to rebuild after UI source changes."
  else
    _UI_GIT_SHA="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
    _UI_GIT_DIRTY=""
    if ! git -C "$REPO_ROOT" diff --quiet 2>/dev/null; then
      _UI_GIT_DIRTY="-dirty"
    fi
    RAG_UI_BUILD_ID="${_UI_GIT_SHA}${_UI_GIT_DIRTY}"
    echo "  UI build id: ${RAG_UI_BUILD_ID} (commit + dirty flag)"
    ensure_docker_base_images "$UI_DIR/Dockerfile"
    # Prefetch lockfile packages into ui/.pnpm-fetch-store with host networking
    # + IPv4-first. registry.npmjs.org often ETIMEDOUT on this lab uplink — try
    # alternate registries (override with NPM_CONFIG_REGISTRY=...). Dockerfile
    # then prefers an offline install from the store.
    mkdir -p "$UI_DIR/.pnpm-fetch-store"
    _UI_REGISTRIES=()
    [[ -n "${NPM_CONFIG_REGISTRY:-}" ]] && _UI_REGISTRIES+=("${NPM_CONFIG_REGISTRY}")
    _UI_REGISTRIES+=(
      "https://registry.yarnpkg.com"
      "https://registry.npmmirror.com"
      "https://registry.npmjs.org"
    )
    _UI_REGISTRY=""
    echo "  Probing npm registries (IPv4 tarball fetch)..."
    for _UI_CAND in "${_UI_REGISTRIES[@]}"; do
      _UI_PROBE_URL="${_UI_CAND%/}/clsx/-/clsx-2.1.1.tgz"
      if curl -4 -fsS --max-time 30 -o /dev/null "$_UI_PROBE_URL"; then
        _UI_REGISTRY="$_UI_CAND"
        echo "  Using registry: ${_UI_REGISTRY}"
        break
      fi
      echo "  Unreachable: ${_UI_CAND}"
    done
    if [[ -z "$_UI_REGISTRY" ]]; then
      echo "ERROR: no npm registry reachable (tried yarnpkg, npmmirror, npmjs)."
      echo "  Fix outbound HTTPS, or set NPM_CONFIG_REGISTRY=https://your-mirror/ and re-run."
      echo "  Probe: curl -4 -I --max-time 20 https://registry.yarnpkg.com/"
      unset _UI_GIT_SHA _UI_GIT_DIRTY RAG_UI_BUILD_ID _UI_BUILD _UI_REGISTRIES _UI_CAND _UI_PROBE_URL _UI_REGISTRY
      exit 1
    fi
    echo "  Prefetching UI npm packages via ${_UI_REGISTRY}..."
    _UI_FETCH_OK=0
    for _UI_FETCH_ATTEMPT in 1 2 3 4 5 6; do
      if sudo docker run --rm --network=host \
          -e NODE_OPTIONS=--dns-result-order=ipv4first \
          -e npm_config_registry="${_UI_REGISTRY}" \
          -e npm_config_fetch_retries=5 \
          -e npm_config_fetch_retry_mintimeout=15000 \
          -e npm_config_fetch_retry_maxtimeout=120000 \
          -e npm_config_fetch_timeout=300000 \
          -e npm_config_maxsockets=1 \
          -v "$UI_DIR:/app" \
          -v "$UI_DIR/.pnpm-fetch-store:/pnpm/store" \
          -w /app \
          node:22-alpine \
          sh -c 'corepack enable && corepack prepare pnpm@10.33.4 --activate && pnpm config set store-dir /pnpm/store && pnpm fetch'; then
        _UI_FETCH_OK=1
        echo "  pnpm fetch OK (attempt ${_UI_FETCH_ATTEMPT}/6)."
        break
      fi
      echo "  WARNING: pnpm fetch failed (attempt ${_UI_FETCH_ATTEMPT}/6); retrying..."
      sleep $((_UI_FETCH_ATTEMPT * 15))
    done
    if [[ "$_UI_FETCH_OK" != "1" ]]; then
      echo "ERROR: pnpm fetch failed against ${_UI_REGISTRY}."
      echo "  Set NPM_CONFIG_REGISTRY to a reachable mirror, then: CLUSTER_FORCE_IMAGE_IMPORT=1 ./auto/deploy.sh"
      unset _UI_GIT_SHA _UI_GIT_DIRTY RAG_UI_BUILD_ID _UI_BUILD _UI_REGISTRIES _UI_CAND _UI_PROBE_URL _UI_REGISTRY _UI_FETCH_OK _UI_FETCH_ATTEMPT
      exit 1
    fi
    # --network=host + prefetched store → offline install inside the image.
    _UI_OK=0
    for _UI_ATTEMPT in 1 2 3; do
      echo "  docker build ragtiny-ui:latest (attempt ${_UI_ATTEMPT}/3, --network=host)..."
      if sudo docker build \
          --network=host \
          --build-arg "RAG_UI_BUILD_ID=${RAG_UI_BUILD_ID}" \
          --build-arg "NPM_CONFIG_REGISTRY=${_UI_REGISTRY}" \
          --build-arg "NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES=${NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES}" \
          --build-arg "NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS}" \
          --build-arg "NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS}" \
          --build-arg "NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS}" \
          -t ragtiny-ui:latest "$UI_DIR/"; then
        _UI_OK=1
        break
      fi
      echo "  WARNING: UI docker build failed (attempt ${_UI_ATTEMPT}/3)."
      sleep $((_UI_ATTEMPT * 20))
    done
    if [[ "$_UI_OK" != "1" ]]; then
      echo "ERROR: UI docker build failed after 3 attempts."
      echo "  Prefetch registry was ${_UI_REGISTRY}. Re-run: CLUSTER_FORCE_IMAGE_IMPORT=1 ./auto/deploy.sh"
      unset _UI_GIT_SHA _UI_GIT_DIRTY RAG_UI_BUILD_ID _UI_BUILD _UI_OK _UI_ATTEMPT _UI_FETCH_OK _UI_FETCH_ATTEMPT _UI_REGISTRIES _UI_CAND _UI_PROBE_URL _UI_REGISTRY
      exit 1
    fi
    unset _UI_GIT_SHA _UI_GIT_DIRTY RAG_UI_BUILD_ID _UI_OK _UI_ATTEMPT _UI_FETCH_OK _UI_FETCH_ATTEMPT _UI_REGISTRIES _UI_CAND _UI_PROBE_URL _UI_REGISTRY
    echo "  Importing image into ${CLUSTER_KIND} containerd..."
    sudo docker save ragtiny-ui:latest | cluster_ctr_images_import - "ragtiny-ui:latest"
    echo "  Image ready: ragtiny-ui:latest"
    # Build cache grows by hundreds of MB per rebuild; unchecked it fills the
    # root disk until kubelet image GC evicts ragtiny-ui:latest (which cannot
    # be re-pulled — imagePullPolicy: Never) and rag-ui goes ErrImageNeverPull.
    echo "  Pruning docker build cache + dangling images..."
    sudo docker builder prune -f >/dev/null || true
    sudo docker image prune -f >/dev/null || true
  fi
fi
unset _UI_BUILD

# ── 2c-b. Sparse BM25 embed sidecar (CPU; hybrid search with Qdrant) ──
echo "[2c-b/8] Building sparse-embed image (sparse-embed:latest)..."
SPARSE_DIR="$REPO_ROOT/sparse-embed"
if [[ "${HYBRID_SPARSE_ENABLED:-1}" != "0" ]]; then
  build_import_k3s_image "$SPARSE_DIR" "sparse-embed:latest" "${SPARSE_EMBED_PREBUILT_TAR:-}" 0 1 || true
else
  echo "  HYBRID_SPARSE_ENABLED=0 — skipping sparse-embed image build."
fi

# ── 2c-c. Pre-ingest PDF profiler (CPU; routes born-digital vs OCR/table docs) ──
echo "[2c-c/8] Building pre-ingest image (pre-ingest:latest)..."
PRE_INGEST_DIR="$REPO_ROOT/pre-ingest"
if [[ "${PRE_INGEST_ENABLED}" == "0" ]]; then
  echo "  PRE_INGEST_ENABLED=0 — skipping pre-ingest image build."
elif ! build_import_k3s_image "$PRE_INGEST_DIR" "pre-ingest:latest" "${PRE_INGEST_PREBUILT_TAR:-}" 1 1; then
  exit 1
fi

# ── 2c-e. YuNet + OpenCV SFace (CUDA 12.8, Ampere sm_86 + Blackwell sm_120) ──
echo "[2c-e/8] Building OpenCV face recognition image (face-recognition:yunet-sface-v1)..."
if ! build_import_k3s_image "$REPO_ROOT/face-recognition" "face-recognition:yunet-sface-v1" "${FACE_RECOGNITION_PREBUILT_TAR:-}" 1 1; then
  exit 1
fi

# ── 2c-f. Docling 2.127 (v1.33.0) with the cu126 torch pin ──
echo "[2c-f/8] Building Docling image (kuloko-docling:v1.33.0)..."
if ! build_import_k3s_image "$REPO_ROOT/docling" "kuloko-docling:v1.33.0" "${DOCLING_PREBUILT_TAR:-}" 1 1; then
  exit 1
fi

# ── 2c-g. kuloko-video: the video fallback (WP-V5; CPU; only with video ingest on) ──
# Context is the repo root: the image copies the desktop's own video code from
# windows-client/sidecar. Whisper, YuNet and the OCR models are baked in at build.
if [[ "${KULOKO_VIDEO_INGEST_ENABLED}" == "true" ]]; then
  echo "[2c-g/8] Building video fallback image (kuloko-video:latest)..."
  if ! build_import_k3s_image "$REPO_ROOT" "kuloko-video:latest" "${KULOKO_VIDEO_PREBUILT_TAR:-}" 1 1 \
       "$REPO_ROOT/video-worker/Dockerfile"; then
    exit 1
  fi
else
  echo "[2c-g/8] KULOKO_VIDEO_INGEST_ENABLED=${KULOKO_VIDEO_INGEST_ENABLED} — skipping kuloko-video image build."
fi

# ── 2c-d. Control-plane images (kuloko-api from backend/, reranker) ──
kuloko_build_images || exit 1

# Large docker save / agent/images imports often bounce containerd + rke2-server.
# Wait for the API before any further kubectl (secrets, etc.).
echo "[2d/8] Ensuring Kubernetes API is reachable after image builds..."
if ! cluster_wait_api 300; then
  exit 1
fi

# ── 2d. CXO UI secrets (idempotent) ──
# The UI no longer seeds users: sign-in is handled by kuloko-api and the first admin is
# created by kuloko_bootstrap_admin below. `admin-seed-password` is a legacy value that
# nothing reads; it is kept only because 15-rag-ui-deploy.yaml still references the key.
echo "[2d/8] CXO UI secrets..."
if ! kubectl -n rag get secret cxo-ui-secrets &>/dev/null; then
  kubectl -n rag create secret generic cxo-ui-secrets \
    --from-literal=nextauth-secret="$(openssl rand -base64 32)" \
    --from-literal=admin-seed-password="$(openssl rand -hex 16)"
  echo "  Created cxo-ui-secrets."
else
  echo "  cxo-ui-secrets already exists — skipping."
fi

# ── 2e. Ingestion-callback shared secret (generated once; idempotent on re-deploy) ──
echo "[2e/8] Ingestion-callback secret..."
if ! kubectl -n rag get secret ingestion-callback &>/dev/null; then
  _ingestion_secret="$(openssl rand -base64 48)"
  kubectl -n rag create secret generic ingestion-callback \
    --from-literal=secret="$_ingestion_secret"
  echo "  Created ingestion-callback secret."
  unset _ingestion_secret
else
  echo "  ingestion-callback secret already exists — skipping."
fi

# ── 2e-b. Control-plane secrets (kuloko-api: DB / Redis / TOTP key; never rotated) ──
kuloko_ensure_secrets

# ── 2g. Developer API key (VS Code → /api/v1/rag/code/*) ──
echo "[2g/8] Developer API secret (VS Code)..."
if ! kubectl -n rag get secret developer-api &>/dev/null; then
  _dev_key="gbox2_$(openssl rand -hex 24)"
  kubectl -n rag create secret generic developer-api \
    --from-literal=bootstrap-api-key="$_dev_key"
  echo "  Created developer-api secret."
  echo "  *** VS Code / Developer API key (save now): ${_dev_key} ***"
  echo "  Later: kubectl -n rag get secret developer-api -o jsonpath='{.data.bootstrap-api-key}' | base64 -d ; echo"
  unset _dev_key
else
  echo "  developer-api secret already exists — skipping."
fi

# ── 2g-b. Ollama edge key (https://ollama.rag.local only; not the developer key) ──
echo "[2g-b/8] Ollama edge API secret..."
if ! kubectl -n rag get secret ollama-edge &>/dev/null; then
  _ollama_edge_key="$(openssl rand -hex 32)"
  kubectl -n rag create secret generic ollama-edge \
    --from-literal=api-key="$_ollama_edge_key"
  unset _ollama_edge_key
  echo "  Created ollama-edge secret."
  echo "  Retrieve: kubectl -n rag get secret ollama-edge -o jsonpath='{.data.api-key}' | base64 -d ; echo"
else
  echo "  ollama-edge secret already exists — skipping."
fi

# ── 2h. VS Code artifacts (Ubuntu host → release/vscode/; required for deploy) ──
echo "[2h/8] VS Code integration (MCP + VSIX → release/vscode/)..."
if [[ "${SKIP_VSCODE_ARTIFACTS:-}" == "1" ]]; then
  echo "  SKIP_VSCODE_ARTIFACTS=1 — skipping (not recommended)."
else
  build_vscode_artifacts "$REPO_ROOT"
  package_windows_install_kit "$REPO_ROOT"
fi

# ── 3. NVIDIA GPU support ──
# Driver + toolkit + containerd nvidia runtime are host setup (docs/rke2install.md).
# deploy.sh only verifies that and applies RuntimeClass / device-plugin manifests.
echo "[3/8] Verifying NVIDIA host setup and applying device plugin..."
if ! cluster_wait_api 300; then
  exit 1
fi
if ! configure_nvidia_for_k3s "$SCRIPT_DIR"; then
  echo "ERROR: NVIDIA not ready — complete docs/rke2install.md § Nvidia support, then re-run."
  exit 1
fi

# ── 4. Database ──
echo "[4/8] Deploying PostgreSQL..."
if ! cluster_wait_api 300; then
  exit 1
fi
kubectl apply -f "$SCRIPT_DIR/10-postgres.yaml"
echo "  Waiting for postgres to become ready..."
kubectl -n rag rollout status deployment/postgres --timeout=600s

# ── 4b. Control-plane data layer: kuloko-db + redis + role sync + Alembic migrations ──
# (The old Prisma "hot store" role/database rag_documents is gone: nothing reads it since the
# UI moved to kuloko-api. An existing rag_documents database is left untouched.)
# The migrate Job applies backend/alembic through head, including 0040
# (view document_tags: governance tags and access labels, keyed by document_name).
kuloko_deploy_data || exit 1

# ── 5. Core services ──
echo "[5/8] Deploying Qdrant, Ollama (GPU), Docling, Static-files, RAG UI (Next.js), Node-RED..."
kubectl apply -f "$SCRIPT_DIR/11-qdrant.yaml"
kubectl -n rag rollout status deployment/qdrant --timeout=120s
kubectl -n rag delete job qdrant-init --ignore-not-found
kubectl apply -f "$SCRIPT_DIR/19-job-qdrant-init.yaml"
echo "  Waiting for Qdrant init (collection + text index)..."
kubectl -n rag wait --for=condition=complete job/qdrant-init --timeout=300s
kubectl apply -f "$SCRIPT_DIR/17-sparse-embed.yaml"
kubectl -n rag rollout status deployment/sparse-embed --timeout=300s 2>/dev/null || \
  echo "  WARNING: sparse-embed not ready yet — hybrid sparse queries may fail until pod is up."
kubectl apply -f "$SCRIPT_DIR/17b-pre-ingest.yaml"
kubectl -n rag set env deployment/pre-ingest \
  IMAGE_INGEST_ENABLED="${IMAGE_INGEST_ENABLED}" \
  IMAGE_VISION_MODEL="${IMAGE_VISION_MODEL}" \
  --containers=pre-ingest
# :latest + Never does not change the pod template after a source rebuild.
# Explicitly restart so the freshly imported image supplies /v1/describe-image.
kubectl -n rag rollout restart deployment/pre-ingest
echo "  Waiting for pre-ingest to become ready..."
kubectl -n rag rollout status deployment/pre-ingest --timeout=300s
if ! ensure_pre_ingest_ready rag 300; then
  echo "  ERROR: pre-ingest not ready — PDF profiling will fail (ENOTFOUND or timeout)."
  exit 1
fi
kubectl apply -f "$SCRIPT_DIR/12-ollama.yaml"
kubectl -n rag set env deployment/ollama \
  OLLAMA_NUM_PARALLEL="${OLLAMA_NUM_PARALLEL}" \
  OLLAMA_MAX_QUEUE="${OLLAMA_MAX_QUEUE}" \
  OLLAMA_KEEP_ALIVE="${OLLAMA_KEEP_ALIVE}" \
  --containers=ollama
kubectl apply -f "$SCRIPT_DIR/13-docling.yaml"
kubectl -n rag set env deployment/docling DOCLING_NUM_WORKERS="${DOCLING_NUM_WORKERS}" --containers=docling
# CPU-only Docling replica: extra conversion throughput on idle cores (own
# Service docling-cpu; Node-RED routes DOCLING_CPU_SHARE% of files to it).
kubectl apply -f "$SCRIPT_DIR/13b-docling-cpu.yaml"
kubectl -n rag set env deployment/docling-cpu DOCLING_NUM_WORKERS="${DOCLING_CPU_NUM_WORKERS}" --containers=docling-cpu
# Bring GPU pods up one at a time. Parallel Recreate of ollama+docling on a
# cold node often leaves Docling Pending / flapping until the deadline.
echo "  Starting Ollama (GPU) before Docling..."
kubectl -n rag rollout restart deployment/ollama
if ! ensure_ollama_gpu_ready; then
  echo "ERROR: Ollama GPU not ready — refusing to continue (Docling would also fail)."
  exit 1
fi
echo "  Starting Docling (GPU)..."
kubectl -n rag rollout restart deployment/docling
if ! ensure_docling_ready; then
  echo "ERROR: Docling did not become Ready with GPU. Fix the cause above, then re-run ./auto/deploy.sh"
  exit 1
fi
_docling_eps="$(kubectl -n rag get endpoints docling -o jsonpath='{.subsets[*].addresses[*].ip}' 2>/dev/null || true)"
if [[ -z "$_docling_eps" ]]; then
  echo "ERROR: Service docling has no ready endpoints after ensure_docling_ready."
  exit 1
fi
echo "  OK: docling endpoints: ${_docling_eps}"
unset _docling_eps
echo "  Starting Docling CPU replica..."
kubectl -n rag rollout restart deployment/docling-cpu
echo "  Waiting for Docling CPU replica (non-fatal; first start downloads models)..."
if ! kubectl -n rag rollout status deployment/docling-cpu --timeout=1800s; then
  echo "  WARNING: docling-cpu not ready — GPU Docling still handles all conversions"
  echo "  (routing falls back per-file after convert ECONNREFUSED retries; set DOCLING_CPU_SHARE=0 to disable)."
fi
echo "  Pulling Ollama embed/chat models before ingest..."
if ! pull_ollama_models_and_wait "$SCRIPT_DIR"; then
  echo "ERROR: Ollama model pull failed — deploy will not continue."
  exit 1
fi
unload_ollama_chat_for_ingest
verify_image_description_ready || exit 1
kubectl apply -f "$SCRIPT_DIR/14-static-files.yaml"
kubectl apply -f "$SCRIPT_DIR/15-rag-ui-deploy.yaml"
kubectl -n rag set resources deployment/rag-ui \
  -c=cxo-ui \
  --limits=memory="${RAG_UI_MEMORY_LIMIT}",cpu="${RAG_UI_CPU_LIMIT}" \
  --requests=memory="${RAG_UI_MEMORY_REQUEST}",cpu="${RAG_UI_CPU_REQUEST}"
kubectl -n rag set env deployment/rag-ui \
  NODE_OPTIONS="--max-old-space-size=${RAG_UI_HEAP_MB}" \
  OLLAMA_EMBED_MODEL="${OLLAMA_EMBED_MODEL}" \
  OLLAMA_CHAT_MODEL_GENERAL="${OLLAMA_CHAT_MODEL_GENERAL}" \
  OLLAMA_CHAT_MODEL_PHI4="${OLLAMA_CHAT_MODEL_PHI4}" \
  UPLOAD_FORWARD_CONCURRENCY="${UPLOAD_FORWARD_CONCURRENCY}" \
  UPLOAD_FORWARD_TIMEOUT_MS="${UPLOAD_FORWARD_TIMEOUT_MS}" \
  UPLOAD_CLIENT_CONCURRENCY="${UPLOAD_CLIENT_CONCURRENCY}" \
  UPLOAD_CLIENT_MAX_RETRIES="${UPLOAD_CLIENT_MAX_RETRIES}" \
  --containers=cxo-ui
# Node-RED memory + ingest throughput: auto/16-node-red.yaml (see auto/DEPLOY.md).
kubectl apply -f "$SCRIPT_DIR/16-node-red.yaml"
# Pod memory tracks INGEST_MAX_INFLIGHT, which is GPU-profile dependent, so it is
# overridable rather than a manifest constant (the manifest keeps the safe 24 GB
# reference values for a bare `kubectl apply -f`).
kubectl -n rag set resources deployment/node-red \
  -c=node-red \
  --limits=memory="${NODE_RED_MEMORY_LIMIT}",cpu="${NODE_RED_CPU_LIMIT}" \
  --requests=memory="${NODE_RED_MEMORY_REQUEST}",cpu="${NODE_RED_CPU_REQUEST}"
kubectl -n rag set env deployment/node-red \
  INGEST_EMBED_BATCH="${INGEST_EMBED_BATCH}" \
  INGEST_EMBED_BATCH_INTERVAL_SEC="${INGEST_EMBED_BATCH_INTERVAL_SEC}" \
  INGEST_EMBED_MAX_RETRIES="${INGEST_EMBED_MAX_RETRIES}" \
  INGEST_EMBED_MAX_SPLITS="${INGEST_EMBED_MAX_SPLITS}" \
  INGEST_AUTO_REQUEUE_FAILED="${INGEST_AUTO_REQUEUE_FAILED}" \
  INGEST_FAILED_REQUEUE_PER_POLL="${INGEST_FAILED_REQUEUE_PER_POLL}" \
  INGEST_FAILED_MAX_RETRIES="${INGEST_FAILED_MAX_RETRIES}" \
  INGEST_MAX_INFLIGHT="${INGEST_MAX_INFLIGHT}" \
  INGEST_MAX_FILES_PER_POLL="${INGEST_MAX_FILES_PER_POLL}" \
  INGEST_DEDUPE_TTL_SEC="${INGEST_DEDUPE_TTL_SEC}" \
  INGEST_INFLIGHT_MAX_SEC="${INGEST_INFLIGHT_MAX_SEC}" \
  INGEST_STALE_PROCESSING_SEC="${INGEST_STALE_PROCESSING_SEC}" \
  INGEST_STALE_PENDING_SEC="${INGEST_STALE_PENDING_SEC}" \
  DOCLING_MAX_WAIT_SEC="${DOCLING_MAX_WAIT_SEC}" \
  DOCLING_CPU_BASE_URL="http://docling-cpu.rag.svc.cluster.local:5001" \
  DOCLING_CPU_SHARE="${DOCLING_CPU_SHARE}" \
  DOCLING_TWO_PASS_OCR="${DOCLING_TWO_PASS_OCR}" \
  DOCLING_OCR_RETRY_MIN_CHARS="${DOCLING_OCR_RETRY_MIN_CHARS}" \
  DOCLING_OCR_RETRY_MIN_CHARS_PER_PAGE="${DOCLING_OCR_RETRY_MIN_CHARS_PER_PAGE}" \
  PRE_INGEST_ENABLED="${PRE_INGEST_ENABLED}" \
  IMAGE_INGEST_ENABLED="${IMAGE_INGEST_ENABLED}" \
  PRE_INGEST_URL="${PRE_INGEST_URL}" \
  PRE_INGEST_TIMEOUT_MS="${PRE_INGEST_TIMEOUT_MS}" \
  PRE_INGEST_FASTPATH_MIN_CHARS="${PRE_INGEST_FASTPATH_MIN_CHARS}" \
  PRE_INGEST_FASTPATH_MAX_IMG_COVERAGE="${PRE_INGEST_FASTPATH_MAX_IMG_COVERAGE}" \
  PRE_INGEST_FASTPATH_MIN_CHARS_PER_PAGE="${PRE_INGEST_FASTPATH_MIN_CHARS_PER_PAGE}" \
  OLLAMA_EMBED_TIMEOUT_MS="${OLLAMA_EMBED_TIMEOUT_MS}" \
  PDF_PAGE_SPLIT="${PDF_PAGE_SPLIT}" \
  PDF_SPLIT_MIN_PAGES="${PDF_SPLIT_MIN_PAGES}" \
  PDF_SPLIT_MAX_MB="${PDF_SPLIT_MAX_MB}" \
  QDRANT_TOP_K="${QDRANT_TOP_K}" \
  QUERY_MIN_VECTOR_SCORE="${QUERY_MIN_VECTOR_SCORE}" \
  QUERY_KEYWORD_MIN_MATCHES="${QUERY_KEYWORD_MIN_MATCHES}" \
  HYBRID_SPARSE_ENABLED="${HYBRID_SPARSE_ENABLED}" \
  SPARSE_EMBED_URL="${SPARSE_EMBED_URL}" \
  OLLAMA_NUM_CTX="${OLLAMA_NUM_CTX}" \
  QUERY_NUM_PREDICT="${QUERY_NUM_PREDICT}" \
  QUERY_NUM_PREDICT_CODE="${QUERY_NUM_PREDICT_CODE}" \
  QUERY_MAX_CTX_CHARS="${QUERY_MAX_CTX_CHARS}" \
  QUERY_MAX_PER_SOURCE="${QUERY_MAX_PER_SOURCE}" \
  QUERY_TEMPERATURE="${QUERY_TEMPERATURE}" \
  QUERY_TEMPERATURE_CODE="${QUERY_TEMPERATURE_CODE}" \
  CHAT_HISTORY_MAX_MESSAGES="${CHAT_HISTORY_MAX_MESSAGES}" \
  CHAT_HISTORY_MAX_CHARS_PER_MSG="${CHAT_HISTORY_MAX_CHARS_PER_MSG}" \
  CHAT_HISTORY_TOTAL_CHARS="${CHAT_HISTORY_TOTAL_CHARS}" \
  OLLAMA_EMBED_MODEL="${OLLAMA_EMBED_MODEL}" \
  OLLAMA_CHAT_MODEL_GENERAL="${OLLAMA_CHAT_MODEL_GENERAL}" \
  OLLAMA_CHAT_MODEL_PHI4="${OLLAMA_CHAT_MODEL_PHI4}" \
  OLLAMA_CHAT_MODEL_CODE="${OLLAMA_CHAT_MODEL_CODE}" \
  INGEST_CHUNK_MAX_CHARS="${INGEST_CHUNK_MAX_CHARS}" \
  INGEST_CHUNK_OVERLAP_CHARS="${INGEST_CHUNK_OVERLAP_CHARS}" \
  INGEST_CHUNK_DUAL_MAX_CHARS="${INGEST_CHUNK_DUAL_MAX_CHARS}" \
  INGEST_CODE_CHUNK_MAX_CHARS="${INGEST_CODE_CHUNK_MAX_CHARS}" \
  INGEST_CODE_CHUNK_OVERLAP_CHARS="${INGEST_CODE_CHUNK_OVERLAP_CHARS}" \
  INGEST_CODE_CHUNK_DUAL_MAX_CHARS="${INGEST_CODE_CHUNK_DUAL_MAX_CHARS}" \
  INGEST_EMBED_MAX_CHARS="${INGEST_EMBED_MAX_CHARS}" \
  NODE_OPTIONS="--max-old-space-size=${NODE_RED_HEAP_MB}" \
  --containers=node-red

# Node-RED must be listening before rag-ui accepts uploads (avoids ECONNREFUSED right after deploy).
echo "  Restarting Node-RED and waiting for :1880 before rag-ui rollout..."
kubectl -n rag rollout restart deploy/node-red || true
if ! kubectl -n rag rollout status deployment/node-red --timeout=600s; then
  echo "ERROR: node-red rollout timed out — fix node-red before uploading."
  exit 1
fi

# Restart rag-ui so it picks up the freshly built ragtiny-ui:latest image (imagePullPolicy: Never).
RAG_UI_ROLLOUT_TIMEOUT="${RAG_UI_ROLLOUT_TIMEOUT:-600s}"
kubectl -n rag rollout restart deployment/rag-ui
if ! kubectl -n rag rollout status deployment/rag-ui --timeout="${RAG_UI_ROLLOUT_TIMEOUT}"; then
  echo "ERROR: rag-ui rollout timed out after ${RAG_UI_ROLLOUT_TIMEOUT}."
  echo "  Pod status:"
  kubectl -n rag get pods -l app=rag-ui -o wide 2>/dev/null || true
  echo "  Recent events:"
  kubectl -n rag describe pod -l app=rag-ui 2>/dev/null | tail -40 || true
  echo "  Container logs (current):"
  kubectl -n rag logs deploy/rag-ui --tail=80 2>/dev/null || true
  echo "  Container logs (previous crash):"
  kubectl -n rag logs deploy/rag-ui --previous --tail=80 2>/dev/null || true
  echo "  Common fixes:"
  echo "    ErrImageNeverPull → UI docker build/import failed; re-run deploy from [2c/8] or: sudo docker save ragtiny-ui:latest | (cluster ctr images import -)"
  echo "    CrashLoopBackOff → check logs above (startup error, OOM)"
  echo "    Pending → PVC/hostPath issue on /mnt/data/cxo-ui"
  exit 1
fi

# ── 5a. kuloko-video (WP-V5): prepares a video no workstation prepared ──
# Only with video ingest on. CPU only, reads pending/ read-only, ClusterIP only;
# kuloko-api calls http://kuloko-video:8095. Up before kuloko-api starts its worker.
if [[ "${KULOKO_VIDEO_INGEST_ENABLED}" == "true" ]]; then
  echo "  Deploying the video fallback (kuloko-video)..."
  kubectl apply -f "$SCRIPT_DIR/18d-kuloko-video.yaml"
  # :latest + Never: restart so the freshly imported image is the one running.
  kubectl -n rag rollout restart deployment/kuloko-video
  if ! kubectl -n rag rollout status deployment/kuloko-video --timeout=600s; then
    echo "  ERROR: kuloko-video not ready — a video no workstation prepared would fail."
    kubectl -n rag get pods -l app=kuloko-video -o wide 2>/dev/null || true
    kubectl -n rag describe pods -l app=kuloko-video 2>/dev/null | tail -n 40 || true
    kubectl -n rag logs deploy/kuloko-video --tail=80 2>/dev/null || true
    exit 1
  fi
elif kubectl -n rag get deployment kuloko-video &>/dev/null; then
  echo "  NOTE: video ingest is off; the kuloko-video deployment from an earlier deploy is left in place."
  echo "    Remove it with: kubectl -n rag delete deployment/kuloko-video service/kuloko-video"
fi

# ── 5b. Control plane: classified Qdrant collections, reranker, kuloko-api, first admin ──
# The UI authenticates against kuloko-api (POST /api/auth/login); this is what makes login work.
kuloko_deploy_api || exit 1
kuloko_bootstrap_admin || exit 1
kuloko_backfill_document_name

echo "  Verifying rag-ui health + Node-RED reachability from inside the pod..."
_rag_ui_st="$(kubectl -n rag get svc rag-ui -o jsonpath='{.metadata.annotations.traefik\.ingress\.kubernetes\.io/service\.serverstransport}' 2>/dev/null || true)"
if [[ "${_rag_ui_st}" == *"query-long-timeout"* ]]; then
  echo "  OK: rag-ui Traefik long timeout active (avoids 504 on slow /api/* during ingest)."
else
  echo "  WARNING: rag-ui missing query-long-timeout ServersTransport — apply auto/15-rag-ui-deploy.yaml."
fi
# /api/health/upload was removed with the UI refactor; /api/health (static ok:true) is
# the only health route, so probe Node-RED directly from the rag-ui pod as well.
if kubectl -n rag exec deploy/rag-ui -- node -e \
  "Promise.all([fetch('http://127.0.0.1:3000/api/health').then(r=>r.json()),fetch((process.env.NODE_RED_INTERNAL_URL||'http://node-red:1880')+'/').then(r=>r.status)]).then(([h,s])=>{console.log(JSON.stringify({uiOk:h.ok,nodeRedHttpStatus:s}));if(!h.ok)process.exit(1);}).catch(e=>{console.error(e.message);process.exit(1)})"; then
  echo "  OK: rag-ui /api/health responds; Node-RED reachable from rag-ui."
else
  echo "  ERROR: rag-ui health or Node-RED reachability check failed."
  echo "  Check: kubectl -n rag get pods -l app=rag-ui && kubectl -n rag logs deploy/rag-ui --tail=80"
  echo "  If Node-RED is unreachable: kubectl -n rag get pods -l app=node-red && kubectl -n rag logs deploy/node-red --tail=80"
  exit 1
fi

QDRANT_CLUSTER_IP="$(kubectl -n rag get svc qdrant -o jsonpath='{.spec.clusterIP}' 2>/dev/null || true)"

# Flow verification (node-red already restarted and ready above).
NODE_RED_FLOWS="/mnt/data/node-red/flows.json"
_pi_env="$(kubectl -n rag get deploy node-red -o jsonpath='{.spec.template.spec.containers[?(@.name=="node-red")].env[?(@.name=="PRE_INGEST_ENABLED")].value}' 2>/dev/null || true)"
_pi_url="$(kubectl -n rag get deploy node-red -o jsonpath='{.spec.template.spec.containers[?(@.name=="node-red")].env[?(@.name=="PRE_INGEST_URL")].value}' 2>/dev/null || true)"
if [[ "$_pi_env" == "0" ]]; then
  echo "  ERROR: PRE_INGEST_ENABLED=0 but pre-ingest sidecar is deployed — PDF profiling is disabled."
  exit 1
fi
if ! ensure_pre_ingest_ready rag 180; then
  echo "  ERROR: pre-ingest Service has no ready endpoints (recovery failed)."
  exit 1
fi
_pi_eps="$(kubectl -n rag get endpoints pre-ingest -o jsonpath='{.subsets[*].addresses[*].ip}' 2>/dev/null || true)"
echo "  OK: PRE_INGEST_ENABLED=${_pi_env:-1} PRE_INGEST_URL=${_pi_url:-http://pre-ingest:8090} endpoints=${_pi_eps}"
unset _pi_env _pi_url _pi_eps
# appliance/ragtiny.json is the Node-RED contract kuloko-api calls (POST /query-classified,
# POST /upload with classification_collection + document_id, prep-bypass sidecars, native
# finalize). Read the deployed flow once and check markers against it.
_FLOWS_TXT="$(kubectl -n rag exec deploy/node-red -- cat "$NODE_RED_FLOWS" 2>/dev/null || true)"
if [[ -z "$_FLOWS_TXT" ]]; then
  echo "  ERROR: could not read $NODE_RED_FLOWS from the node-red pod."
  exit 1
fi
_flow_has() { grep -qF -- "$1" <<<"$_FLOWS_TXT"; }
# _flow_require MARKER DESCRIPTION — hard failure (kuloko-api cannot work without it)
_flow_require() {
  if _flow_has "$1"; then
    echo "  OK: $2"
  else
    echo "  ERROR: $2 — marker '$1' missing in $NODE_RED_FLOWS; check appliance/ragtiny.json and the node-red-flows ConfigMap."
    exit 1
  fi
}
# _flow_warn MARKER DESCRIPTION — degraded behaviour only
_flow_warn() {
  if _flow_has "$1"; then
    echo "  OK: $2"
  else
    echo "  WARNING: $2 — marker '$1' missing in $NODE_RED_FLOWS."
  fi
}
_flow_require 'clsq001httpin' "Node-RED exposes POST /query-classified (kuloko-api generation handoff)"
_flow_require 'wp1a1-classify:qparam' "upload honours classification_collection / document_id (classified ingest)"
_flow_require 'nf001buildreport' "native finalize report is wired (kuloko-api finalizes pending/ -> processed/)"
_flow_require 'document-tracking' "ingestion state callbacks present (document-tracking)"
_flow_warn 'prep001bypasscheck' "Kuloko Prep verify-then-bypass is wired"
# WP-V5: with video on, a video must wait for its prepared text and never reach Docling.
if [[ "${KULOKO_VIDEO_INGEST_ENABLED:-false}" == "true" ]]; then
  _flow_require '[video-wait]' "videos wait for their prepared text and never go to Docling (WP-V5)"
  _flow_require '[video-wait-backoff]' "a waiting video is not a failure; its wait backs off and a failure is final (WP-V5)"
fi
_flow_warn 'grounding-v2' "grounded-answer prompt is applied"
_flow_warn 'ux3-hollow' "hollow-document terminal state is applied"
_flow_warn 'clear-url-before-generate' "Ollama generate will not POST to Qdrant (clear-url-before-generate)"
_flow_warn 'buildprompt-separator' "build prompt separator is syntax-safe"
_flow_warn 'attempt !== \"ocr\"' "Docling OCR routing pins OCR passes to the GPU pod"
_flow_warn 'msg._doclingBase' "Docling status/result use msg._doclingBase (pod-local task polling)"
_pi_split="$(kubectl -n rag get deploy node-red -o jsonpath='{.spec.template.spec.containers[?(@.name=="node-red")].env[?(@.name=="PDF_SPLIT_MIN_PAGES")].value}' 2>/dev/null || true)"
if [[ "${_pi_split}" == "80" ]]; then
  echo "  OK: PDF_SPLIT_MIN_PAGES=${_pi_split} (typical PDFs queue whole; very large PDFs split)."
else
  echo "  WARNING: PDF_SPLIT_MIN_PAGES=${_pi_split:-unset} (expected 80) — redeploy after git pull."
fi
unset _pi_split
_code_repeat="$(kubectl -n rag exec deploy/node-red -- node -e "const f=require('${NODE_RED_FLOWS}');const n=f.find(x=>x.id==='code001inject');process.stdout.write(n&&n.repeat!=null?String(n.repeat):'')" 2>/dev/null || true)"
if [[ "${CODE_INGEST_ENABLED:-0}" == "0" ]]; then
  if [[ -n "$_code_repeat" ]]; then
    echo "  ERROR: code001inject repeat=${_code_repeat} but CODE_INGEST_ENABLED=0 — apply-flow-custom-conf re-enabled code poll."
    exit 1
  fi
  echo "  OK: code ingest poll disabled (single-stack; pending-code/ not scanned)."
fi
unset _code_repeat

_bff_cb_url="$(kubectl -n rag get deploy node-red -o jsonpath='{.spec.template.spec.containers[?(@.name=="node-red")].env[?(@.name=="BFF_CALLBACK_URL")].value}' 2>/dev/null || true)"
if [[ "$_bff_cb_url" == *":3000"* ]]; then
  echo "  ERROR: BFF_CALLBACK_URL=${_bff_cb_url} uses port 3000 — rag-ui Service listens on port 80."
  exit 1
fi
echo "  OK: BFF_CALLBACK_URL=${_bff_cb_url:-http://rag-ui.rag.svc.cluster.local} (Service port 80)."
unset _bff_cb_url

run_verify_ingest_stack
verify_ingest_callback_from_nodered || exit 1

echo "[post-deploy] Verifying Ollama /api/embed from node-red..."
if ! kubectl -n rag exec deploy/node-red -- node -e "
  const model = process.env.OLLAMA_EMBED_MODEL || '${OLLAMA_EMBED_MODEL}';
  const timeoutMs = parseInt(process.env.OLLAMA_EMBED_TIMEOUT_MS || '300000', 10);
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), Math.min(timeoutMs, 120000));
  fetch('http://ollama:11434/api/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: ['deploy smoke test'] }),
    signal: ac.signal
  }).then(async (r) => {
    clearTimeout(t);
    if (!r.ok) { console.error('HTTP ' + r.status); process.exit(2); }
    const j = await r.json();
    if (!j.embeddings || !j.embeddings[0]) { console.error('no embedding vector'); process.exit(3); }
    console.log('embed dim=' + j.embeddings[0].length + ' model=' + model);
  }).catch((e) => { clearTimeout(t); console.error(e); process.exit(1); });
" 2>/dev/null; then
  echo "  ERROR: Ollama /api/embed smoke test failed — ingest will fail at embed stage."
  exit 1
fi
echo "  OK: Ollama embed model responds from node-red."

# ── 6. Ingress + GitOps ──
echo "[6/8] Re-applying Traefik Ingress (idempotent) and GitOps CronJob..."
kubectl apply -f "$SCRIPT_DIR/30-ingress.yaml"
kubectl apply -f "$SCRIPT_DIR/30b-ollama-edge-auth.yaml"
# Prove UI + /api through Traefik (fails deploy if middleware/transport/backends are wrong).
kuloko_smoke_test || exit 1
# Remove legacy document-reconcile CronJob (state sync belongs in ingest callbacks, not deploy).
kubectl -n rag delete cronjob document-reconcile --ignore-not-found
if [[ "${ENABLE_GITOPS:-false}" == "true" ]]; then
  kubectl apply -f "$SCRIPT_DIR/31-gitops.yaml"
else
  echo "  Skipping GitOps (ENABLE_GITOPS!=true)."
  # If GitOps was already created from a previous deploy, remove it so it cannot keep running.
  kubectl -n rag delete cronjob gitops-apply --ignore-not-found
fi

# ── 7. Monitoring (Prometheus + Grafana) ──
# Self-contained: no cert-manager needed. Grafana is exposed via the existing
# self-signed query.rag.local ingress under /grafana (see 30-ingress.yaml).
# Skip with ENABLE_MONITORING=false.
if [[ "${ENABLE_MONITORING:-true}" == "true" ]]; then
  echo "[7/8] Deploying Prometheus, node-exporter, dcgm-exporter, blackbox-exporter, Grafana..."
  _dcgm_image="$(grep -E '^\s+image: nvcr\.io/nvidia/k8s/dcgm-exporter:' "$SCRIPT_DIR/40-monitoring.yaml" | head -1 | awk '{print $2}')"
  if [[ -z "$_dcgm_image" ]]; then
    echo "ERROR: Could not read dcgm-exporter image from auto/40-monitoring.yaml"
    exit 1
  fi
  if [[ "${OFFLINE_DEPLOY:-}" != "1" ]]; then
    echo "  Verifying dcgm-exporter image exists (${_dcgm_image})..."
    if command -v docker &>/dev/null; then
      if ! docker manifest inspect "${_dcgm_image}" &>/dev/null; then
        echo "ERROR: dcgm-exporter image not found in registry: ${_dcgm_image}"
        echo "  Tag format is <exporter-version>-<dcgm-version>-<os> (e.g. 3.3.5-3.4.0-ubuntu22.04)."
        echo "  See auto/GPU-TROUBLESHOOTING.md (dcgm-exporter image tag)."
        exit 1
      fi
    else
      echo "  WARNING: docker not available — skipping dcgm-exporter manifest preflight."
    fi
  else
    echo "  Skipping dcgm-exporter registry preflight (OFFLINE_DEPLOY=1)."
  fi
  kubectl apply -f "$SCRIPT_DIR/40-monitoring.yaml"
  kubectl -n rag set env deployment/grafana \
    GF_SECURITY_ADMIN_PASSWORD="${GRAFANA_ADMIN_PASSWORD}" \
    --containers=grafana
  echo "  Reloading Prometheus to pick up scrape config changes..."
  kubectl -n monitoring rollout restart deployment/prometheus
  echo "  Waiting for Prometheus to become ready..."
  kubectl -n monitoring rollout status deployment/prometheus --timeout=300s || true

  # Race fix: on a fresh cluster the Grafana pod can come up before the cross-namespace
  # `prometheus.monitoring.svc.cluster.local` Service is resolvable from `rag`, leaving
  # Grafana with a stale "bad address" datasource state and the dashboards stuck on
  # "No data" until something restarts it. Wait for endpoints, then bounce Grafana so it
  # always starts AFTER Prometheus DNS is live.
  echo "  Waiting for Prometheus Service endpoints to register..."
  for _i in $(seq 1 30); do
    if [[ -n "$(kubectl -n monitoring get endpoints prometheus -o jsonpath='{.subsets[0].addresses[0].ip}' 2>/dev/null || true)" ]]; then
      break
    fi
    sleep 2
  done
  echo "  Restarting Grafana so it picks up live Prometheus DNS..."
  kubectl -n rag rollout restart deployment/grafana
  kubectl -n rag rollout status deployment/grafana --timeout=300s || true

  echo "  Waiting for dcgm-exporter (GPU metrics + time-slicing pod labels)..."
  kubectl -n monitoring rollout status daemonset/dcgm-exporter --timeout=300s || true
  _dcgm_pod="$(kubectl -n monitoring get pod -l app=dcgm-exporter -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
  if [[ -n "$_dcgm_pod" ]]; then
    for _i in $(seq 1 24); do
      _dcgm_raw="$(kubectl -n monitoring exec "$_dcgm_pod" -- wget -qO- http://127.0.0.1:9400/metrics 2>/dev/null || true)"
      _dcgm_ollama="$(printf '%s' "$_dcgm_raw" | grep -c 'pod="ollama-' || true)"
      _dcgm_docling="$(printf '%s' "$_dcgm_raw" | grep -c 'pod="docling-' || true)"
      if [[ "$_dcgm_ollama" -gt 0 && "$_dcgm_docling" -gt 0 ]]; then
        echo "  OK: dcgm-exporter labels both Ollama and Docling pods."
        break
      fi
      if [[ "$_i" -eq 24 ]]; then
        echo "  WARNING: dcgm metrics missing pod labels for Ollama (${_dcgm_ollama}) or Docling (${_dcgm_docling})."
        echo "  Grafana per-pod GPU panels may show only one workload until both pods are Running with GPU allocated."
        echo "  Diagnose: auto/GPU-TROUBLESHOOTING.md (dcgm section)."
      fi
      sleep 5
    done
  fi
  unset _dcgm_pod _dcgm_raw _dcgm_ollama _dcgm_docling _i

  echo "  Waiting for blackbox-exporter (Docling/Ollama HTTP probes)..."
  kubectl -n monitoring rollout status deployment/blackbox-exporter --timeout=180s || true
  unset _dcgm_image
else
  echo "[7/8] Skipping monitoring (ENABLE_MONITORING=false)."
fi

# ── 7b. Nightly maintenance cron: backups + SQLite event retention ──
# Backups (Qdrant snapshots + rag-ui SQLite) -> ${BACKUP_ROOT}
# Retention: prune AuditEvent/IngestionEvent rows older than 90 days.
# Idempotent: the cron file is rewritten on every deploy with current paths.
echo "[7b/8] Installing nightly maintenance cron (/etc/cron.d/rag-maintenance)..."
sudo mkdir -p "${BACKUP_ROOT}"
_cron_user="$(id -un)"
sudo tee /etc/cron.d/rag-maintenance >/dev/null <<CRON_EOF
# Installed by ${REPO_ROOT}/auto/deploy.sh — do not edit; rerun deploy.sh instead.
SHELL=/bin/bash
PATH=/usr/local/bin:/usr/bin:/bin
# Nightly backup: Qdrant snapshots + rag-ui SQLite -> ${BACKUP_ROOT}
15 3 * * * ${_cron_user} RAG_DATA_ROOT=${RAG_DATA_ROOT} BACKUP_ROOT=${BACKUP_ROOT} BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS} bash ${REPO_ROOT}/auto/backup.sh >> ${BACKUP_ROOT}/backup.log 2>&1
# Nightly retention: prune AuditEvent/IngestionEvent older than ${RETENTION_DAYS} days
45 3 * * * ${_cron_user} RAG_DATA_ROOT=${RAG_DATA_ROOT} RETENTION_DAYS=${RETENTION_DAYS} bash ${REPO_ROOT}/auto/retention.sh >> ${BACKUP_ROOT}/retention.log 2>&1
CRON_EOF
sudo chmod 644 /etc/cron.d/rag-maintenance
unset _cron_user
echo "  Backup target: ${BACKUP_ROOT} (run manually: BACKUP_ROOT=${BACKUP_ROOT} ./auto/backup.sh)"

# ── 8. Ollama models (pulled earlier before ingest; confirm Job state) ──
if [[ "${OLLAMA_SKIP_MODEL_PULL:-}" == "1" ]]; then
  echo "[8/8] Ollama model pull skipped earlier (OLLAMA_SKIP_MODEL_PULL=1)."
elif kubectl -n rag get job ollama-pull-models -o jsonpath='{.status.succeeded}' 2>/dev/null | grep -q '1'; then
  echo "[8/8] Ollama models already pulled (ollama-pull-models succeeded)."
else
  echo "[8/8] Re-running Ollama model pull (prior Job missing or incomplete)..."
  if ! pull_ollama_models_and_wait "$SCRIPT_DIR"; then
    exit 1
  fi
fi
unload_ollama_chat_for_ingest

SERVER_IP=$(hostname -I | awk '{print $1}')
# Floating keepalived VIP for *.rag.local (see docs/rke2install.md). Falls back to this node.
INGRESS_HOST_IP="${INGRESS_VIP:-$SERVER_IP}"

# Public URLs: explicit RAG_PUBLIC_DOMAIN=shairag.net, or infer from Ingress rag-external (auto/32-external-ingress.yaml).
RAG_PUBLIC_DOMAIN="${RAG_PUBLIC_DOMAIN:-}"
if [[ -z "$RAG_PUBLIC_DOMAIN" ]] && kubectl -n rag get ingress rag-external &>/dev/null; then
  _ext_host="$(kubectl -n rag get ingress rag-external -o jsonpath='{.spec.tls[0].hosts[0]}' 2>/dev/null || true)"
  [[ -z "$_ext_host" ]] && _ext_host="$(kubectl -n rag get ingress rag-external -o jsonpath='{.spec.rules[0].host}' 2>/dev/null || true)"
  if [[ -n "$_ext_host" && "$_ext_host" == query.* ]]; then
    RAG_PUBLIC_DOMAIN="${_ext_host#query.}"
  fi
  unset _ext_host
fi

# Warns only: a stale or missing workstation runtime is not a reason to fail
# a deploy, but it must not go unnoticed (lib/prep-runtime-check.sh).
check_workstation_runtime "$REPO_ROOT" || true

echo ""
echo "=== Deployment complete ==="
echo ""
if [[ -n "$RAG_PUBLIC_DOMAIN" ]]; then
  echo "Public HTTPS (${RAG_PUBLIC_DOMAIN} — use DNS; no /etc/hosts for these):"
  echo "  RAG UI (sign-in via kuloko-api): https://query.${RAG_PUBLIC_DOMAIN}/"
  echo "  Grafana (subpath):       https://query.${RAG_PUBLIC_DOMAIN}/grafana  (admin/admin)"
  echo "  Node-RED:                https://nodered.${RAG_PUBLIC_DOMAIN}/"
  echo "  File share:              https://files.${RAG_PUBLIC_DOMAIN}/"
  echo ""
  echo "Internal-only (30-ingress *.rag.local — optional /etc/hosts for Qdrant, Docling, etc. Ollama requires the ollama-edge key):"
  echo "  ${INGRESS_HOST_IP}  query.rag.local files.rag.local nodered.rag.local qdrant.rag.local ollama.rag.local docling.rag.local"
  echo ""
else
  echo "Traefik Ingress (local dev — add to /etc/hosts on each client):"
  echo "  RAG Query UI: https://query.rag.local   (sign in as '${KULOKO_ADMIN_USERNAME:-admin}'; first login forces a password change)"
  echo "  Grafana:      https://query.rag.local/grafana  (admin/admin)"
  echo "  File share:   https://files.rag.local"
  echo "  Node-RED:     https://nodered.rag.local"
  echo "  Qdrant:       https://qdrant.rag.local"
  echo "  Ollama:       https://ollama.rag.local  (requires the ollama-edge API key)"
  echo "  Docling:      https://docling.rag.local"
  echo ""
  echo "  ${INGRESS_HOST_IP}  query.rag.local files.rag.local nodered.rag.local qdrant.rag.local ollama.rag.local docling.rag.local"
  if [[ -n "${INGRESS_VIP:-}" ]]; then
    echo "  (INGRESS_VIP=${INGRESS_VIP} — keepalived floating front door; not a node IP)"
  fi
  echo ""
  echo "Internet deploy: apply auto/32-external-ingress.yaml (and TLS issuer), or set RAG_PUBLIC_DOMAIN=your.domain at deploy time."
  echo ""
fi
echo "Monitor with:   kubectl -n rag get pods -w"
echo "Model pull log: kubectl -n rag logs -f job/ollama-pull-models"
echo "GPU checks:     see auto/GPU-TROUBLESHOOTING.md"
echo "Node-RED ingest: see auto/nodedeploy.md"
echo "VS Code (LAN):  see vscxo.md"
echo "  API key:  kubectl -n rag get secret developer-api -o jsonpath='{.data.bootstrap-api-key}' | base64 -d ; echo"
echo "  Ollama edge key:  kubectl -n rag get secret ollama-edge -o jsonpath='{.data.api-key}' | base64 -d ; echo"
if [[ -f "$REPO_ROOT/release/vscode/gbox2-vscode.vsix" ]]; then
  echo "  VSIX:     $REPO_ROOT/release/vscode/gbox2-vscode.vsix"
else
  echo "  VSIX:     (missing — deploy step 2h failed or SKIP_VSCODE_ARTIFACTS=1)"
fi
if [[ "${SKIP_VSCODE_ARTIFACTS:-}" != "1" ]]; then
  echo "  Windows kit: $REPO_ROOT/release/vscode/ (copy contents to C:\\gbox2\\)"
fi

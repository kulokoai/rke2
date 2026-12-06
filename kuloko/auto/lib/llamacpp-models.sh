#!/usr/bin/env bash
# Pull GGUF models for llama.cpp and wait for the Job — must complete before ingest embeds.
#
# IMPORTANT: deploy.sh calls these under `if ! …` (and bash then disables `set -e`
# inside the function). Every failure path must `return 1` explicitly.

# Clear a stale ProgressDeadlineExceeded so `kubectl rollout status` actually waits.
_reset_deployment_progress_deadline() {
  local ns="$1" deploy="$2"
  local reason
  reason="$(kubectl -n "$ns" get deployment "$deploy" \
    -o jsonpath='{.status.conditions[?(@.type=="Progressing")].reason}' \
    2>/dev/null || true)"
  if [[ "$reason" == "ProgressDeadlineExceeded" ]]; then
    echo "  ${deploy} has ProgressDeadlineExceeded — restarting to reset the deadline..."
    kubectl -n "$ns" rollout restart "deployment/${deploy}"
  fi
}

# Host driver + in-pod /dev/nvidia0 for llama.cpp. Retries once via device-plugin
# restart. Returns 0 only when the llamacpp pod is Ready and has a GPU device.
ensure_llamacpp_gpu_ready() {
  local timeout_sec="${LLAMACPP_ROLLOUT_TIMEOUT_SEC:-${OLLAMA_ROLLOUT_TIMEOUT_SEC:-1200}}"
  local attempt

  if ! command -v nvidia-smi >/dev/null 2>&1; then
    echo "  ERROR: nvidia-smi not on PATH — install the host NVIDIA driver before deploy."
    echo "  See auto/GPU-TROUBLESHOOTING.md."
    return 1
  fi
  if ! nvidia-smi >/dev/null 2>&1; then
    echo "  ERROR: nvidia-smi failed on the host — fix the driver before deploy."
    nvidia-smi || true
    return 1
  fi

  for attempt in 1 2; do
    if declare -F _nvidia_prune_admission_errors >/dev/null 2>&1; then
      _nvidia_prune_admission_errors llamacpp
      _nvidia_prune_admission_errors ollama
    else
      kubectl -n rag get pods -l app=llamacpp --no-headers 2>/dev/null \
        | awk '$3=="UnexpectedAdmissionError"{print $1}' \
        | xargs -r kubectl -n rag delete pod --wait=false --force --grace-period=0
    fi
    _reset_deployment_progress_deadline rag llamacpp

    echo "  Waiting for llama.cpp rollout (attempt ${attempt}; timeout ${timeout_sec}s)..."
    if ! kubectl -n rag rollout status deployment/llamacpp --timeout="${timeout_sec}s"; then
      echo "  ERROR: deployment/llamacpp did not become Ready."
      kubectl -n rag get pods -l app=llamacpp -o wide 2>/dev/null || true
      kubectl -n rag describe pod -l app=llamacpp 2>/dev/null | tail -n 50 || true
      if [[ "$attempt" -eq 1 ]]; then
        echo "  Restarting NVIDIA device plugin + llamacpp and retrying once..."
        kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset 2>/dev/null || true
        kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s 2>/dev/null || true
        kubectl -n rag rollout restart deployment/llamacpp
        continue
      fi
      return 1
    fi

    echo "  Verifying GPU device nodes inside llama.cpp pod..."
    local _pod
    _pod="$(kubectl -n rag get pod -l app=llamacpp -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
    if [[ -z "$_pod" ]]; then
      echo "  ERROR: no llamacpp pod found after rollout."
      return 1
    fi
    if kubectl -n rag exec "$_pod" -c llamacpp -- test -e /dev/nvidia0 2>/dev/null; then
      echo "  OK: /dev/nvidia0 present in llamacpp (${_pod})"
      unset _pod
      return 0
    fi

    echo "  ERROR: /dev/nvidia0 not found in llamacpp (${_pod}) — GPU inference will not work."
    kubectl -n rag get pod "$_pod" -o custom-columns=NAME:.metadata.name,RUNTIME:.spec.runtimeClassName,GPU:.spec.containers[*].resources.limits.nvidia\\.com/gpu 2>/dev/null || true
    unset _pod

    if [[ "$attempt" -eq 1 ]]; then
      echo "  Restarting NVIDIA device plugin + llamacpp and retrying once..."
      kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset 2>/dev/null || true
      kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s 2>/dev/null || true
      kubectl -n rag rollout restart deployment/llamacpp
      continue
    fi
    return 1
  done
  return 1
}

# Backward-compatible alias used by older call sites / docs.
ensure_ollama_gpu_ready() {
  ensure_llamacpp_gpu_ready
}

seed_llamacpp_compat_configmap() {
  local repo_root="$1"
  local script="${repo_root}/llamacpp-compat/server.py"
  if [[ ! -f "$script" ]]; then
    echo "  ERROR: missing ${script}"
    return 1
  fi
  kubectl -n rag create configmap llamacpp-compat \
    --from-file=server.py="$script" \
    -o yaml --dry-run=client | kubectl apply -f -
}

seed_llamacpp_pull_scripts_configmap() {
  local repo_root="$1"
  local script="${repo_root}/llamacpp-compat/pull_models.py"
  if [[ ! -f "$script" ]]; then
    echo "  ERROR: missing ${script}"
    return 1
  fi
  kubectl -n rag create configmap llamacpp-pull-scripts \
    --from-file=pull_models.py="$script" \
    -o yaml --dry-run=client | kubectl apply -f -
}

pull_llamacpp_models_and_wait() {
  local script_dir="$1"
  local repo_root="${script_dir}/.."
  local timeout_sec="${LLAMACPP_PULL_TIMEOUT_SEC:-${OLLAMA_PULL_TIMEOUT_SEC:-3600}}"

  if ! ensure_llamacpp_gpu_ready; then
    return 1
  fi

  if [[ "${LLAMACPP_SKIP_MODEL_PULL:-${OLLAMA_SKIP_MODEL_PULL:-}}" == "1" ]]; then
    echo "  Skipping llama.cpp model pull Job (LLAMACPP_SKIP_MODEL_PULL/OLLAMA_SKIP_MODEL_PULL=1; using pre-seeded GGUFs)."
    return 0
  fi

  if ! seed_llamacpp_pull_scripts_configmap "$repo_root"; then
    return 1
  fi

  echo "  Pulling GGUF models into pvc-llamacpp (see 21-job-llamacpp-pull.yaml)..."
  kubectl -n rag delete job llamacpp-pull-models --ignore-not-found
  # Also clear the old Ollama pull job name if present.
  kubectl -n rag delete job ollama-pull-models --ignore-not-found

  local _job
  _job="$(mktemp)"
  sed \
    -e "s|__LLAMA_EMBED_GGUF__|${LLAMA_EMBED_GGUF}|g" \
    -e "s|__LLAMA_EMBED_GGUF_URL__|${LLAMA_EMBED_GGUF_URL}|g" \
    -e "s|__LLAMA_EMBED_GGUF_MIN_BYTES__|${LLAMA_EMBED_GGUF_MIN_BYTES}|g" \
    -e "s|__LLAMA_CHAT_GGUF__|${LLAMA_CHAT_GGUF}|g" \
    -e "s|__LLAMA_CHAT_GGUF_URL__|${LLAMA_CHAT_GGUF_URL}|g" \
    -e "s|__LLAMA_CHAT_GGUF_MIN_BYTES__|${LLAMA_CHAT_GGUF_MIN_BYTES}|g" \
    -e "s|__IMAGE_INGEST_ENABLED__|${IMAGE_INGEST_ENABLED:-1}|g" \
    -e "s|__IMAGE_VISION_GGUF__|${IMAGE_VISION_GGUF:-}|g" \
    -e "s|__IMAGE_VISION_GGUF_URL__|${IMAGE_VISION_GGUF_URL:-}|g" \
    -e "s|__IMAGE_VISION_MMPROJ_URL__|${IMAGE_VISION_MMPROJ_URL:-}|g" \
    "${script_dir}/21-job-llamacpp-pull.yaml" > "$_job"
  kubectl apply -f "$_job"
  rm -f "$_job"

  echo "  Waiting for llamacpp-pull-models Job (timeout ${timeout_sec}s)..."
  if ! kubectl -n rag wait --for=condition=complete job/llamacpp-pull-models --timeout="${timeout_sec}s"; then
    echo "  ERROR: llamacpp-pull-models Job did not complete — embed will fail."
    kubectl -n rag logs job/llamacpp-pull-models --tail=80 2>/dev/null || true
    return 1
  fi
  echo "  OK: GGUF models pulled (${LLAMA_EMBED_GGUF}, ${LLAMA_CHAT_GGUF})."
  # Restart so router rescans /models after new files land.
  kubectl -n rag rollout restart deployment/llamacpp
  if ! kubectl -n rag rollout status deployment/llamacpp --timeout=600s; then
    echo "  ERROR: llamacpp did not become Ready after model pull restart."
    return 1
  fi
  return 0
}

# Backward-compatible name used by deploy.sh during the transition.
pull_ollama_models_and_wait() {
  pull_llamacpp_models_and_wait "$@"
}

verify_image_description_ready() {
  if [[ "${IMAGE_INGEST_ENABLED:-1}" == "0" ]]; then
    echo "  Image descriptions disabled (IMAGE_INGEST_ENABLED=0)."
    return 0
  fi
  if [[ -z "${IMAGE_VISION_GGUF_URL:-}" && -z "${IMAGE_VISION_MODEL:-}" ]]; then
    echo "  WARNING: no vision GGUF configured — image captions will stay unavailable until seeded."
    return 0
  fi
  echo "  Verifying JPEG description through pre-ingest and local llama.cpp..."
  if ! kubectl -n rag exec deploy/pre-ingest -- python3 -c '
import os
import fitz
import httpx

expected = os.environ.get("IMAGE_VISION_MODEL") or os.environ.get("IMAGE_VISION_GGUF") or ""
with httpx.Client(timeout=150, trust_env=False) as client:
    health = client.get("http://127.0.0.1:8090/health")
    health.raise_for_status()
    settings = health.json().get("image_ingestion", {})
    if not settings.get("enabled"):
        raise SystemExit("Image description endpoint disabled")
    if expected and settings.get("model") != expected:
        raise SystemExit("Image description model mismatch: got %r want %r" % (settings.get("model"), expected))
    pix = fitz.Pixmap(fitz.csRGB, (0, 0, 64, 64), False)
    pix.clear_with(255)
    response = client.post("http://127.0.0.1:8090/v1/describe-image",
                           content=pix.tobytes("jpeg"),
                           headers={"Content-Type": "image/jpeg"})
    response.raise_for_status()
    result = response.json()
    if (result.get("ok") is not True
            or not isinstance(result.get("description"), str)
            or not result["description"].strip()):
        raise SystemExit("Image description failed: " + str(result.get("reason", "invalid_response")))
    print("OK: JPEG description generated with " + (result.get("model") or expected))
'; then
    echo "  ERROR: Image descriptions are not operational; textless JPG/PNG uploads will not be searchable."
    echo "  Check: kubectl -n rag logs deploy/pre-ingest --tail=80"
    echo "         kubectl -n rag logs deploy/llamacpp -c llamacpp --tail=80"
    echo "  Seed a multimodal GGUF (IMAGE_VISION_GGUF*) or set IMAGE_INGEST_ENABLED=0."
    return 1
  fi
  return 0
}

# With --models-max, chat and embed share VRAM via LRU. No explicit ollama stop.
unload_ollama_chat_for_ingest() {
  if [[ "${INGEST_UNLOAD_CHAT_ON_DEPLOY:-1}" == "0" ]]; then
    return 0
  fi
  if ! kubectl -n rag get deploy llamacpp &>/dev/null; then
    return 0
  fi
  echo "  llama.cpp router will LRU-evict chat when embed loads (models-max=${LLAMA_MODELS_MAX:-2})."
}

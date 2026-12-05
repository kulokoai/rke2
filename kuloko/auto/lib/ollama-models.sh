#!/usr/bin/env bash
# Pull Ollama models and wait for the Job — must complete before ingest runs embed batches.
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

# Host driver + in-pod /dev/nvidia0 for Ollama. Retries once via device-plugin
# restart. Returns 0 only when the Ollama pod is Ready and has a GPU device.
ensure_ollama_gpu_ready() {
  local timeout_sec="${OLLAMA_ROLLOUT_TIMEOUT_SEC:-1200}"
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
    # Same storm as Docling when the device plugin marks GPUs unhealthy.
    if declare -F _nvidia_prune_admission_errors >/dev/null 2>&1; then
      _nvidia_prune_admission_errors ollama
    else
      kubectl -n rag get pods -l app=ollama --no-headers 2>/dev/null \
        | awk '$3=="UnexpectedAdmissionError"{print $1}' \
        | xargs -r kubectl -n rag delete pod --wait=false --force --grace-period=0
    fi
    _reset_deployment_progress_deadline rag ollama

    echo "  Waiting for Ollama rollout (attempt ${attempt}; timeout ${timeout_sec}s)..."
    if ! kubectl -n rag rollout status deployment/ollama --timeout="${timeout_sec}s"; then
      echo "  ERROR: deployment/ollama did not become Ready."
      kubectl -n rag get pods -l app=ollama -o wide 2>/dev/null || true
      kubectl -n rag describe pod -l app=ollama 2>/dev/null | tail -n 50 || true
      if [[ "$attempt" -eq 1 ]]; then
        echo "  Restarting NVIDIA device plugin + Ollama and retrying once..."
        kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset 2>/dev/null || true
        kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s 2>/dev/null || true
        kubectl -n rag rollout restart deployment/ollama
        continue
      fi
      return 1
    fi

    echo "  Verifying GPU device nodes inside Ollama pod..."
    local _ollama_pod
    _ollama_pod="$(kubectl -n rag get pod -l app=ollama -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
    if [[ -z "$_ollama_pod" ]]; then
      echo "  ERROR: no Ollama pod found after rollout."
      return 1
    fi
    if kubectl -n rag exec "$_ollama_pod" -- test -e /dev/nvidia0 2>/dev/null; then
      echo "  OK: /dev/nvidia0 present in Ollama (${_ollama_pod})"
      unset _ollama_pod
      return 0
    fi

    echo "  ERROR: /dev/nvidia0 not found in Ollama (${_ollama_pod}) — GPU inference will not work."
    echo "  runtimeClassName + nvidia.com/gpu must mount the device (see auto/GPU-TROUBLESHOOTING.md)."
    kubectl -n rag get pod "$_ollama_pod" -o custom-columns=NAME:.metadata.name,RUNTIME:.spec.runtimeClassName,GPU:.spec.containers[*].resources.limits.nvidia\\.com/gpu 2>/dev/null || true
    kubectl -n kube-system get pods -l name=nvidia-device-plugin-ds -o wide 2>/dev/null || true
    unset _ollama_pod

    if [[ "$attempt" -eq 1 ]]; then
      echo "  Restarting NVIDIA device plugin + Ollama and retrying once..."
      kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset 2>/dev/null || true
      kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s 2>/dev/null || true
      kubectl -n rag rollout restart deployment/ollama
      continue
    fi
    return 1
  done
  return 1
}

pull_ollama_models_and_wait() {
  local script_dir="$1"
  local timeout_sec="${OLLAMA_PULL_TIMEOUT_SEC:-3600}"

  if ! ensure_ollama_gpu_ready; then
    return 1
  fi

  if [[ "${OLLAMA_SKIP_MODEL_PULL:-}" == "1" ]]; then
    echo "  Skipping Ollama model pull Job (OLLAMA_SKIP_MODEL_PULL=1; using pre-seeded models)."
    return 0
  fi

  echo "  Pulling Ollama models (see 21-job-ollama-pull.yaml; required before ingest embed)..."
  kubectl -n rag delete job ollama-pull-models --ignore-not-found
  local _ollama_pull_job
  _ollama_pull_job="$(mktemp)"
  sed \
    -e "s|__OLLAMA_CHAT_MODEL_GENERAL__|${OLLAMA_CHAT_MODEL_GENERAL}|g" \
    -e "s|__OLLAMA_CHAT_MODEL_PHI4__|${OLLAMA_CHAT_MODEL_PHI4}|g" \
    -e "s|__OLLAMA_CHAT_MODEL_CODE__|${OLLAMA_CHAT_MODEL_CODE}|g" \
    -e "s|__OLLAMA_EMBED_MODEL__|${OLLAMA_EMBED_MODEL}|g" \
    -e "s|__IMAGE_INGEST_ENABLED__|${IMAGE_INGEST_ENABLED:-1}|g" \
    -e "s|__IMAGE_VISION_MODEL__|${IMAGE_VISION_MODEL:-qwen3-vl:4b-instruct}|g" \
    "${script_dir}/21-job-ollama-pull.yaml" > "$_ollama_pull_job"
  kubectl apply -f "$_ollama_pull_job"
  rm -f "$_ollama_pull_job"

  echo "  Waiting for ollama-pull-models Job (timeout ${timeout_sec}s)..."
  if ! kubectl -n rag wait --for=condition=complete job/ollama-pull-models --timeout="${timeout_sec}s"; then
    echo "  ERROR: ollama-pull-models Job did not complete — embed will fail with 'no response from server'."
    kubectl -n rag logs job/ollama-pull-models --tail=80 2>/dev/null || true
    return 1
  fi
  echo "  OK: Ollama models pulled (${OLLAMA_EMBED_MODEL}, chat models)."
  return 0
}

# Exercise the actual endpoint and model, not merely /health or a model listing.
# This also detects old pre-ingest images and missing offline/pre-seeded models.
verify_image_description_ready() {
  if [[ "${IMAGE_INGEST_ENABLED:-1}" == "0" ]]; then
    echo "  Image descriptions disabled (IMAGE_INGEST_ENABLED=0)."
    return 0
  fi
  echo "  Verifying JPEG description through pre-ingest and local Ollama..."
  if ! kubectl -n rag exec deploy/pre-ingest -- python3 -c '
import os
import fitz
import httpx

expected = os.environ.get("IMAGE_VISION_MODEL", "qwen3-vl:4b-instruct")
with httpx.Client(timeout=150, trust_env=False) as client:
    health = client.get("http://127.0.0.1:8090/health")
    health.raise_for_status()
    settings = health.json().get("image_ingestion", {})
    if not settings.get("enabled") or settings.get("model") != expected:
        raise SystemExit("Image description endpoint disabled or stale image/configuration")
    pix = fitz.Pixmap(fitz.csRGB, (0, 0, 64, 64), False)
    pix.clear_with(255)
    response = client.post("http://127.0.0.1:8090/v1/describe-image",
                           content=pix.tobytes("jpeg"),
                           headers={"Content-Type": "image/jpeg"})
    response.raise_for_status()
    result = response.json()
    if (result.get("ok") is not True or result.get("model") != expected
            or not isinstance(result.get("description"), str)
            or not result["description"].strip()):
        raise SystemExit("Image description failed: " + str(result.get("reason", "invalid_response")))
    print("OK: JPEG description generated with " + expected)
'; then
    echo "  ERROR: Image descriptions are not operational; textless JPG/PNG uploads will not be searchable."
    echo "  Check: kubectl -n rag logs deploy/pre-ingest --tail=80"
    echo "         kubectl -n rag exec deploy/ollama -- ollama list"
    echo "  Offline deployments must pre-seed ${IMAGE_VISION_MODEL:-qwen3-vl:4b-instruct}."
    return 1
  fi
  return 0
}

# Unload chat weights from GPU VRAM during bulk ingest (16 GB cards OOM on embed otherwise).
unload_ollama_chat_for_ingest() {
  if [[ "${INGEST_UNLOAD_CHAT_ON_DEPLOY:-1}" == "0" ]]; then
    return 0
  fi
  if ! kubectl -n rag get deploy ollama &>/dev/null; then
    return 0
  fi
  echo "  Freeing GPU VRAM: unloading Ollama chat models (keep ${OLLAMA_EMBED_MODEL} for ingest)..."
  kubectl -n rag exec deploy/ollama -- sh -c "
    ollama stop '${OLLAMA_CHAT_MODEL_GENERAL}' 2>/dev/null || true
    ollama stop '${OLLAMA_CHAT_MODEL_PHI4}' 2>/dev/null || true
    ollama stop '${OLLAMA_CHAT_MODEL_CODE}' 2>/dev/null || true
    ollama ps 2>/dev/null || true
  " 2>/dev/null || echo "  WARNING: could not unload Ollama chat models (is ollama pod ready?)"
}

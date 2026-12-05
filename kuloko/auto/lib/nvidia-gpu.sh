#!/usr/bin/env bash
# NVIDIA checks for deploy.sh — does NOT install drivers or the container toolkit.
# Host GPU setup is appliance/ubuntu.md ("Nvidia support"). This only:
#   - verifies nvidia-smi + nvidia-container-runtime already exist
#   - applies RuntimeClass + device plugin manifests
#   - refuses to continue if the node has no allocatable GPUs
#
# Safe under `if ! …` — every failure path returns 1 explicitly.

_nvidia_prune_admission_errors() {
  local app="$1"
  local names
  names="$(kubectl -n rag get pods -l "app=${app}" --no-headers 2>/dev/null \
    | awk '$3=="UnexpectedAdmissionError"{print $1}')"
  if [[ -z "$names" ]]; then
    return 0
  fi
  local count
  count="$(printf '%s\n' "$names" | grep -c . || true)"
  echo "  Pruning ${count} ${app} UnexpectedAdmissionError pod(s)..."
  printf '%s\n' "$names" | xargs -r kubectl -n rag delete pod --wait=false --force --grace-period=0
}

# Call from deploy.sh [3/8]. Requires SCRIPT_DIR / script_dir arg.
configure_nvidia_for_k3s() {
  local script_dir="${1:-${SCRIPT_DIR:-}}"

  echo "  [nvidia] Checking host prerequisites (install is NOT done here — see appliance/ubuntu.md)..."
  if ! command -v nvidia-smi >/dev/null 2>&1 || ! nvidia-smi >/dev/null 2>&1; then
    echo "ERROR: host NVIDIA driver not ready (nvidia-smi failed)."
    echo "  Complete appliance/ubuntu.md § Nvidia support steps 1–5, then re-run ./auto/deploy.sh"
    return 1
  fi
  if [[ ! -x /usr/bin/nvidia-container-runtime ]]; then
    echo "ERROR: nvidia-container-runtime not found."
    echo "  Complete appliance/ubuntu.md § Nvidia support step 2–3, then re-run ./auto/deploy.sh"
    return 1
  fi
  if [[ -f /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl ]]; then
    echo "ERROR: custom containerd config.toml.tmpl present — k3s will not auto-detect cleanly."
    echo "  Per appliance/ubuntu.md: move it aside, restart k3s, then re-run deploy:"
    echo "    sudo mv /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl{,.bak.manual}"
    echo "    sudo systemctl restart k3s"
    return 1
  fi

  echo "  [nvidia] Applying RuntimeClass + device plugin..."
  kubectl apply -f "${script_dir}/05-nvidia-runtimeclass.yaml"
  kubectl apply -f "${script_dir}/06-nvidia-device-plugin.yaml"
  kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s

  # Kubelet often lags tens of seconds after the plugin registers before
  # allocatable.nvidia.com/gpu flips from 0 → N. A single immediate read
  # false-fails a healthy box (seen on cxolab2).
  local gpu_alloc="" waited=0
  local wait_sec="${NVIDIA_ALLOC_WAIT_SEC:-120}"
  echo "  Waiting up to ${wait_sec}s for node allocatable nvidia.com/gpu > 0..."
  while [[ $waited -le $wait_sec ]]; do
    gpu_alloc="$(kubectl get nodes -o jsonpath='{.items[0].status.allocatable.nvidia\.com/gpu}' 2>/dev/null || true)"
    echo "  Node allocatable nvidia.com/gpu: ${gpu_alloc:-<none>} (${waited}s)"
    if [[ -n "$gpu_alloc" && "$gpu_alloc" != "0" ]]; then
      break
    fi
    sleep 5
    waited=$((waited + 5))
  done

  if [[ -z "$gpu_alloc" || "$gpu_alloc" == "0" ]]; then
    echo "ERROR: Node still has nvidia.com/gpu=0 after ${wait_sec}s."
    echo "  Finish appliance/ubuntu.md § Nvidia support (esp. steps 3–5), then re-run deploy."
    kubectl -n kube-system logs -l name=nvidia-device-plugin-ds --tail=40 || true
    return 1
  fi
  if [[ "$gpu_alloc" -lt 3 ]]; then
    echo "  GPU slices=${gpu_alloc}; restarting device plugin for time-slicing replicas=3..."
    kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset
    kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s
    waited=0
    while [[ $waited -le 60 ]]; do
      gpu_alloc="$(kubectl get nodes -o jsonpath='{.items[0].status.allocatable.nvidia\.com/gpu}' 2>/dev/null || true)"
      [[ -n "$gpu_alloc" && "$gpu_alloc" != "0" && "$gpu_alloc" -ge 3 ]] && break
      sleep 5
      waited=$((waited + 5))
    done
    echo "  Node allocatable nvidia.com/gpu: ${gpu_alloc:-<none>}"
  fi
  if [[ -z "$gpu_alloc" || "$gpu_alloc" == "0" ]]; then
    echo "ERROR: nvidia.com/gpu still 0 after device-plugin restart."
    return 1
  fi

  _nvidia_prune_admission_errors docling
  _nvidia_prune_admission_errors ollama
  echo "  OK: NVIDIA prerequisites present; device plugin advertising ${gpu_alloc} GPU(s)."
  return 0
}

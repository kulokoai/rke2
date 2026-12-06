#!/usr/bin/env bash
# NVIDIA checks for deploy.sh — does NOT install drivers or the container toolkit.
# Host GPU setup is docs/rke2install.md (RKE2) or the legacy k3s appliance docs.
# This only:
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

_nvidia_host_setup_hint() {
  case "$(cluster_runtime_kind 2>/dev/null || echo unknown)" in
    rke2) echo "  Complete docs/rke2install.md § Nvidia support, then re-run ./auto/deploy.sh" ;;
    *)    echo "  Complete host NVIDIA setup (driver → toolkit → containerd nvidia runtime), then re-run ./auto/deploy.sh" ;;
  esac
}

# Call from deploy.sh [3/8]. Requires SCRIPT_DIR / script_dir arg.
# Name kept for callers; works on RKE2 and k3s.
configure_nvidia_for_k3s() {
  local script_dir="${1:-${SCRIPT_DIR:-}}"
  local kind
  kind="$(cluster_runtime_kind 2>/dev/null || echo unknown)"

  echo "  [nvidia] Checking host prerequisites (install is NOT done here)..."
  if ! command -v nvidia-smi >/dev/null 2>&1 || ! nvidia-smi >/dev/null 2>&1; then
    echo "ERROR: host NVIDIA driver not ready (nvidia-smi failed)."
    _nvidia_host_setup_hint
    return 1
  fi
  if [[ ! -x /usr/bin/nvidia-container-runtime ]]; then
    echo "ERROR: nvidia-container-runtime not found."
    _nvidia_host_setup_hint
    return 1
  fi

  # k3s auto-injects nvidia when no custom tmpl exists. RKE2 uses nvidia-ctk
  # against its containerd config (see rke2install.md) — a leftover tmpl is
  # still a footgun on either distro.
  local tmpl=""
  case "$kind" in
    rke2) tmpl="/var/lib/rancher/rke2/agent/etc/containerd/config.toml.tmpl" ;;
    k3s)  tmpl="/var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl" ;;
  esac
  if [[ -n "$tmpl" && -f "$tmpl" ]]; then
    echo "ERROR: custom containerd config.toml.tmpl present at $tmpl"
    echo "  Move it aside, re-apply the nvidia runtime (RKE2: nvidia-ctk; k3s: restart for auto-detect), then re-run deploy:"
    echo "    sudo mv ${tmpl}{,.bak.manual}"
    if [[ "$kind" == "rke2" ]]; then
      echo "    sudo nvidia-ctk runtime configure --runtime=containerd --config=/var/lib/rancher/rke2/agent/etc/containerd/config.toml"
      echo "    sudo systemctl restart rke2-server   # or rke2-agent on workers"
    else
      echo "    sudo systemctl restart k3s"
    fi
    return 1
  fi

  # Label GPU hosts so DaemonSets/Deployments with nodeSelector kuloko.io/gpu=true
  # only land where a card exists (cxorke1 yes, cxorke2 no). Prefer an explicit
  # NVIDIA_GPU_NODE hostname when set; otherwise label every node that already
  # advertises allocatable nvidia.com/gpu, else fall back to this host's name
  # when nvidia-smi works here (typical single-GPU appliance deploy node).
  echo "  [nvidia] Labeling GPU node(s) kuloko.io/gpu=true..."
  local labeled=0
  local node name alloc
  if [[ -n "${NVIDIA_GPU_NODE:-}" ]]; then
    node="${NVIDIA_GPU_NODE}"
    if ! kubectl get node "$node" >/dev/null 2>&1; then
      # Same hostname/node-name mismatch as local-images (common on single-node).
      if declare -F cluster_resolve_this_node >/dev/null 2>&1; then
        node="$(cluster_resolve_this_node)" || return 1
        echo "  NVIDIA_GPU_NODE=${NVIDIA_GPU_NODE} is not a Kubernetes node; using ${node}."
      else
        echo "ERROR: NVIDIA_GPU_NODE=${NVIDIA_GPU_NODE} is not a Kubernetes node."
        kubectl get nodes -o wide 2>/dev/null || true
        return 1
      fi
    fi
    if ! kubectl label node "$node" kuloko.io/gpu=true --overwrite; then
      echo "ERROR: failed to label node ${node} kuloko.io/gpu=true"
      return 1
    fi
    labeled=1
    echo "  Labeled ${node} (NVIDIA_GPU_NODE)."
  else
    while IFS= read -r node; do
      [[ -z "$node" ]] && continue
      name="$(kubectl get node "$node" -o jsonpath='{.metadata.name}')"
      alloc="$(kubectl get node "$node" -o jsonpath='{.status.allocatable.nvidia\.com/gpu}' 2>/dev/null || true)"
      if [[ -n "$alloc" && "$alloc" != "0" ]]; then
        kubectl label node "$name" kuloko.io/gpu=true --overwrite
        labeled=1
        echo "  Labeled ${name} (allocatable nvidia.com/gpu=${alloc})."
      else
        kubectl label node "$name" kuloko.io/gpu- --overwrite 2>/dev/null || true
      fi
    done < <(kubectl get nodes -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}')
  fi
  if [[ "$labeled" -eq 0 ]] && nvidia-smi >/dev/null 2>&1; then
    local here=""
    if declare -F cluster_resolve_this_node >/dev/null 2>&1; then
      here="$(cluster_resolve_this_node)" || true
    else
      here="$(hostname -s 2>/dev/null || hostname)"
    fi
    if [[ -n "$here" ]] && kubectl get node "$here" &>/dev/null; then
      if ! kubectl label node "$here" kuloko.io/gpu=true --overwrite; then
        echo "ERROR: failed to label node ${here} kuloko.io/gpu=true"
        return 1
      fi
      labeled=1
      echo "  Labeled ${here} (deploy host has nvidia-smi; device plugin will register GPUs next)."
    fi
  fi
  if [[ "$labeled" -eq 0 ]]; then
    echo "ERROR: no GPU node labeled. Set NVIDIA_GPU_NODE to the Kubernetes node name, or ensure nvidia-smi works on the deploy host."
    kubectl get nodes -o wide 2>/dev/null || true
    return 1
  fi
  # Clear the label on nodes that must not run GPU pods (explicit denylist).
  if [[ -n "${NVIDIA_GPU_EXCLUDE_NODES:-}" ]]; then
    local ex
    for ex in ${NVIDIA_GPU_EXCLUDE_NODES}; do
      kubectl label node "$ex" kuloko.io/gpu- --overwrite 2>/dev/null || true
      echo "  Cleared kuloko.io/gpu on ${ex} (NVIDIA_GPU_EXCLUDE_NODES)."
    done
  fi

  echo "  [nvidia] Applying RuntimeClass + device plugin..."
  if declare -F cluster_wait_api >/dev/null 2>&1; then
    cluster_wait_api 300 || return 1
  fi
  kubectl apply -f "${script_dir}/05-nvidia-runtimeclass.yaml"
  kubectl apply -f "${script_dir}/06-nvidia-device-plugin.yaml"
  # Device plugin must use the nvidia runtime (DaemonSet sets runtimeClassName).
  kubectl -n kube-system patch ds nvidia-device-plugin-daemonset \
    --type=merge -p '{"spec":{"template":{"spec":{"runtimeClassName":"nvidia","nodeSelector":{"kuloko.io/gpu":"true"}}}}}' \
    2>/dev/null || true
  kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s

  # Sum allocatable GPUs across labeled nodes (kubelet can lag after plugin start).
  local gpu_alloc="" waited=0 total=0
  local wait_sec="${NVIDIA_ALLOC_WAIT_SEC:-120}"
  echo "  Waiting up to ${wait_sec}s for allocatable nvidia.com/gpu > 0 on a labeled node..."
  while [[ $waited -le $wait_sec ]]; do
    total=0
    while IFS= read -r node; do
      [[ -z "$node" ]] && continue
      alloc="$(kubectl get node "$node" -o jsonpath='{.status.allocatable.nvidia\.com/gpu}' 2>/dev/null || true)"
      [[ -n "$alloc" && "$alloc" != "0" ]] && total=$((total + alloc))
    done < <(kubectl get nodes -l kuloko.io/gpu=true -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}')
    gpu_alloc="$total"
    echo "  Labeled-node allocatable nvidia.com/gpu sum: ${gpu_alloc:-0} (${waited}s)"
    if [[ -n "$gpu_alloc" && "$gpu_alloc" != "0" ]]; then
      break
    fi
    sleep 5
    waited=$((waited + 5))
  done

  if [[ -z "$gpu_alloc" || "$gpu_alloc" == "0" ]]; then
    echo "ERROR: labeled GPU node(s) still have nvidia.com/gpu=0 after ${wait_sec}s."
    _nvidia_host_setup_hint
    kubectl get nodes -L kuloko.io/gpu -o wide || true
    kubectl -n kube-system logs -l name=nvidia-device-plugin-ds --tail=40 || true
    return 1
  fi
  if [[ "$gpu_alloc" -lt 3 ]]; then
    echo "  GPU slices=${gpu_alloc}; restarting device plugin for time-slicing replicas=3..."
    kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset
    kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s
    waited=0
    while [[ $waited -le 60 ]]; do
      total=0
      while IFS= read -r node; do
        [[ -z "$node" ]] && continue
        alloc="$(kubectl get node "$node" -o jsonpath='{.status.allocatable.nvidia\.com/gpu}' 2>/dev/null || true)"
        [[ -n "$alloc" && "$alloc" != "0" ]] && total=$((total + alloc))
      done < <(kubectl get nodes -l kuloko.io/gpu=true -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}')
      gpu_alloc="$total"
      [[ -n "$gpu_alloc" && "$gpu_alloc" != "0" && "$gpu_alloc" -ge 3 ]] && break
      sleep 5
      waited=$((waited + 5))
    done
    echo "  Labeled-node allocatable nvidia.com/gpu sum: ${gpu_alloc:-0}"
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

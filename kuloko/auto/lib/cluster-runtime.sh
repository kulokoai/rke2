#!/usr/bin/env bash
# Detect k3s vs RKE2 and provide shared helpers for deploy.sh.
# Sourced by auto/deploy.sh and image/GPU helpers.
#
# RKE2 still uses the containerd socket path /run/k3s/containerd/containerd.sock.

cluster_runtime_kind() {
  if [[ -n "${CLUSTER_RUNTIME_KIND:-}" ]]; then
    printf '%s\n' "$CLUSTER_RUNTIME_KIND"
    return 0
  fi
  if systemctl list-unit-files rke2-server.service &>/dev/null \
    || systemctl is-active --quiet rke2-server 2>/dev/null \
    || systemctl is-active --quiet rke2-agent 2>/dev/null \
    || [[ -f /etc/rancher/rke2/rke2.yaml ]] \
    || [[ -x /var/lib/rancher/rke2/bin/ctr ]]; then
    printf 'rke2\n'
    return 0
  fi
  if systemctl list-unit-files k3s.service &>/dev/null \
    || systemctl is-active --quiet k3s 2>/dev/null \
    || [[ -f /etc/rancher/k3s/k3s.yaml ]] \
    || command -v k3s &>/dev/null; then
    printf 'k3s\n'
    return 0
  fi
  printf 'unknown\n'
}

cluster_containerd_dir() {
  case "$(cluster_runtime_kind)" in
    rke2) printf '%s\n' "/var/lib/rancher/rke2/agent/containerd" ;;
    k3s)  printf '%s\n' "/var/lib/rancher/k3s/agent/containerd" ;;
    *)
      if [[ -d /var/lib/rancher/rke2/agent/containerd ]]; then
        printf '%s\n' "/var/lib/rancher/rke2/agent/containerd"
      else
        printf '%s\n' "/var/lib/rancher/k3s/agent/containerd"
      fi
      ;;
  esac
}

# ctr against the cluster containerd (k8s.io namespace).
cluster_ctr() {
  local kind
  kind="$(cluster_runtime_kind)"
  if [[ "$kind" == "rke2" ]]; then
    local ctr_bin="${RKE2_CTR_BIN:-/var/lib/rancher/rke2/bin/ctr}"
    local sock="${RKE2_CONTAINERD_SOCK:-/run/k3s/containerd/containerd.sock}"
    if [[ ! -x "$ctr_bin" ]]; then
      echo "ERROR: RKE2 ctr not found at $ctr_bin" >&2
      return 1
    fi
    sudo "$ctr_bin" -a "$sock" -n k8s.io "$@"
    return
  fi
  if command -v k3s &>/dev/null; then
    sudo k3s ctr -n k8s.io "$@"
    return
  fi
  echo "ERROR: neither RKE2 ctr nor k3s is available for image import." >&2
  return 1
}

# Import an OCI/docker tar into cluster containerd.
# Streaming `docker save | ctr images import -` often dies mid-transfer on large
# images (face-recognition, UI) with "connection reset by peer" / no EOF — buffer
# stdin to a temp tar and import from disk, with retries.
cluster_ctr_images_import() {
  # Usage: cluster_ctr_images_import [tar|-]
  local src="${1:--}"
  local tmp="" own_tmp=0
  local attempts="${CLUSTER_CTR_IMPORT_ATTEMPTS:-3}"
  local i rc=1

  if [[ "$src" == "-" ]]; then
    # Prefer the data disk when present (root can be tight during multi-GB imports).
    local tmpdir="${TMPDIR:-}"
    if [[ -z "$tmpdir" || ! -d "$tmpdir" ]]; then
      if [[ -n "${RAG_DATA_ROOT:-}" && -d "${RAG_DATA_ROOT}" ]]; then
        tmpdir="${RAG_DATA_ROOT}/.ctr-import"
      elif [[ -d /data ]]; then
        tmpdir="/data/.ctr-import"
      else
        tmpdir="/var/tmp"
      fi
    fi
    mkdir -p "$tmpdir" 2>/dev/null || sudo mkdir -p "$tmpdir"
    tmp="$(mktemp "${tmpdir}/ctr-import.XXXXXX.tar")"
    own_tmp=1
    # sudo so the tar is readable by the later sudo ctr when stdin was root docker.
    if ! cat >"$tmp"; then
      echo "ERROR: failed to buffer image tar to ${tmp}" >&2
      rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
      return 1
    fi
    src="$tmp"
  fi

  if [[ ! -f "$src" ]]; then
    echo "ERROR: image tar not found: $src" >&2
    return 1
  fi

  for ((i = 1; i <= attempts; i++)); do
    if cluster_ctr images import "$src"; then
      rc=0
      break
    fi
    rc=$?
    echo "  WARNING: ctr images import failed (attempt ${i}/${attempts}, exit ${rc})." >&2
    if ((i < attempts)); then
      sleep $((i * 2))
    fi
  done

  if ((own_tmp)); then
    rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
  fi
  return "$rc"
}

cluster_ctr_images_ls_q() {
  cluster_ctr images ls -q 2>/dev/null || true
}

# Prefer an already-exported KUBECONFIG, then user kubeconfig, then distro defaults.
ensure_cluster_kubeconfig() {
  if [[ -n "${KUBECONFIG:-}" && -r "${KUBECONFIG}" ]]; then
    export KUBECONFIG
    return 0
  fi
  local candidates=(
    "${HOME}/.kube/config"
    "/etc/rancher/rke2/rke2.yaml"
    "/etc/rancher/k3s/k3s.yaml"
  )
  local f
  for f in "${candidates[@]}"; do
    if [[ -f "$f" ]]; then
      if [[ ! -r "$f" ]]; then
        echo "  Fixing kubeconfig permissions ($f)..."
        sudo chmod a+r "$f" || sudo chmod 644 "$f" || true
      fi
      if [[ -r "$f" ]]; then
        export KUBECONFIG="$f"
        # RKE2's rke2.yaml defaults to 127.0.0.1; fine when deploy runs on a server node.
        return 0
      fi
    fi
  done
  echo "ERROR: no readable kubeconfig (tried ~/.kube/config, rke2.yaml, k3s.yaml)." >&2
  echo "  On RKE2: copy /etc/rancher/rke2/rke2.yaml to ~/.kube/config (see docs/rke2install.md)." >&2
  return 1
}

# Manifests require Traefik (ingressClass + Middleware/ServersTransport CRDs).
# k3s ships Traefik; RKE2 ships ingress-nginx — install Traefik and remove nginx.
ensure_traefik_ingress() {
  local script_dir="${1:-${SCRIPT_DIR:-}}"
  local kind
  kind="$(cluster_runtime_kind)"

  if kubectl get ingressclass traefik &>/dev/null \
    && kubectl get crd middlewares.traefik.io &>/dev/null 2>/dev/null; then
    echo "  Traefik IngressClass + CRDs present."
    return 0
  fi

  if [[ "$kind" != "rke2" ]]; then
    echo "ERROR: Traefik IngressClass/CRDs missing (expected on k3s by default)." >&2
    return 1
  fi

  echo "  [rke2] Installing Traefik (app Ingress + Middleware CRDs require it)..."
  # Free host :443 / :80 from RKE2's default nginx controller.
  if kubectl -n kube-system get helmchart rke2-ingress-nginx &>/dev/null; then
    echo "  [rke2] Removing rke2-ingress-nginx HelmChart (port conflict with Traefik)..."
    kubectl -n kube-system delete helmchart rke2-ingress-nginx --wait=false || true
    kubectl -n kube-system delete daemonset -l app.kubernetes.io/name=rke2-ingress-nginx --ignore-not-found || true
    kubectl -n kube-system delete svc rke2-ingress-nginx-controller --ignore-not-found || true
  fi

  if [[ -f "${script_dir}/04-traefik-rke2.yaml" ]]; then
    kubectl apply -f "${script_dir}/04-traefik-rke2.yaml"
  else
    echo "ERROR: missing ${script_dir}/04-traefik-rke2.yaml" >&2
    return 1
  fi

  local waited=0
  while [[ $waited -le 180 ]]; do
    if kubectl get ingressclass traefik &>/dev/null \
      && kubectl get crd middlewares.traefik.io &>/dev/null 2>/dev/null; then
      # Wait until a Traefik pod is Ready when the HelmChart has deployed it.
      if kubectl -n kube-system get deploy,ds -l app.kubernetes.io/name=traefik -o name 2>/dev/null | grep -q .; then
        kubectl -n kube-system rollout status deploy -l app.kubernetes.io/name=traefik --timeout=60s 2>/dev/null \
          || kubectl -n kube-system rollout status ds -l app.kubernetes.io/name=traefik --timeout=60s 2>/dev/null \
          || true
      fi
      echo "  [rke2] Traefik is available."
      return 0
    fi
    sleep 5
    waited=$((waited + 5))
  done
  echo "ERROR: Traefik did not become ready within 180s." >&2
  echo "  Check: kubectl -n kube-system get helmchart,pods | grep -i traefik" >&2
  return 1
}

# Bridge RKE2 lab /data mount to /mnt/data expected by checked-in PV hostPaths.
ensure_rag_data_root_link() {
  if [[ -d /mnt/data ]]; then
    return 0
  fi
  if [[ -d /data ]]; then
    echo "  Linking /mnt/data -> /data (manifests use /mnt/data hostPaths)..."
    sudo mkdir -p /mnt
    sudo ln -sfn /data /mnt/data
  fi
}

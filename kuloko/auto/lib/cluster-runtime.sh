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

_cluster_ctr_import_tmpdir() {
  if [[ -n "${RAG_DATA_ROOT:-}" && -d "${RAG_DATA_ROOT}" ]]; then
    printf '%s\n' "${RAG_DATA_ROOT}/.ctr-import"
  elif [[ -d /data ]]; then
    printf '%s\n' "/data/.ctr-import"
  else
    printf '%s\n' "/var/tmp"
  fi
}

_cluster_agent_images_dir() {
  case "$(cluster_runtime_kind)" in
    rke2) printf '%s\n' "/var/lib/rancher/rke2/agent/images" ;;
    k3s)  printf '%s\n' "/var/lib/rancher/k3s/agent/images" ;;
    *)    return 1 ;;
  esac
}

# Wait until containerd answers on the CRI socket (it often restarts after a bad ctr import).
_cluster_wait_containerd() {
  local timeout="${1:-90}"
  local t=0
  while ((t < timeout)); do
    if cluster_ctr namespaces ls >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
    t=$((t + 2))
  done
  echo "ERROR: containerd not responding on $(cluster_runtime_kind) socket after ${timeout}s." >&2
  echo "  Check: sudo systemctl status rke2-server || sudo systemctl status k3s" >&2
  echo "  Logs:  sudo journalctl -u rke2-server -n 80 --no-pager" >&2
  return 1
}

# Wait until the Kubernetes API answers (large image imports often bounce rke2-server).
cluster_wait_api() {
  local timeout="${1:-300}"
  local t=0 restarted=0
  echo "  Waiting for Kubernetes API (up to ${timeout}s)..."
  while ((t < timeout)); do
    if kubectl get --raw=/readyz >/dev/null 2>&1 \
      || kubectl get --raw=/livez >/dev/null 2>&1 \
      || kubectl get nodes >/dev/null 2>&1; then
      echo "  Kubernetes API is up."
      return 0
    fi
    # One restart if API stays refused (inactive or wedged after image imports).
    if ((restarted == 0)) && ((t >= 45)); then
      if [[ "$(cluster_runtime_kind)" == "rke2" ]]; then
        echo "  API still down after ${t}s — restarting rke2-server..."
        sudo systemctl restart rke2-server || true
        restarted=1
      elif [[ "$(cluster_runtime_kind)" == "k3s" ]]; then
        echo "  API still down after ${t}s — restarting k3s..."
        sudo systemctl restart k3s || true
        restarted=1
      fi
    fi
    sleep 5
    t=$((t + 5))
    if ((t % 60 == 0)); then
      echo "  ... still waiting for API (${t}s)"
    fi
  done
  echo "ERROR: Kubernetes API not reachable on 6443 after ${timeout}s." >&2
  echo "  sudo systemctl status rke2-server --no-pager" >&2
  echo "  sudo journalctl -u rke2-server -n 80 --no-pager" >&2
  return 1
}

_cluster_image_present() {
  local tag="$1"
  local listed
  [[ -n "$tag" ]] || return 1
  listed="$(cluster_ctr_images_ls_q)"
  grep -qF -- "$tag" <<<"$listed"
}

# Copy a finished image tar onto every other Ready node's agent/images directory.
# Local builds use imagePullPolicy: Never — without this, Jobs land on cxorke2 and
# fail with ErrImageNeverPull while the image only exists on the deploy node.
_cluster_sync_image_tar_to_peers() {
  local src="$1"
  local safe="$2"
  local expect_tag="${3:-}"
  # Default OFF: multi-GB peer sync was knocking rke2-server (~20Gi) over on a 23Gi VM.
  # Set CLUSTER_IMAGE_SYNC=1 to enable. Otherwise pin Never-pull pods to the builder node.
  if [[ "${CLUSTER_IMAGE_SYNC:-0}" != "1" ]]; then
    return 0
  fi
  local kind images_dir
  kind="$(cluster_runtime_kind)"
  images_dir="$(_cluster_agent_images_dir)" || return 0

  local this_name this_ip
  this_name="$(hostname -s 2>/dev/null || hostname)"
  this_ip="$(kubectl get node "$this_name" -o jsonpath='{.status.addresses[?(@.type=="InternalIP")].address}' 2>/dev/null || true)"
  if [[ -z "$this_ip" ]]; then
    this_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  fi
  [[ -n "$this_ip" ]] || return 0

  local peer_lines peer_count=0
  peer_lines="$(kubectl get nodes --no-headers 2>/dev/null | awk -v self="$this_name" '$1 != self && $2 ~ /Ready/ {print $1}')"
  [[ -n "$peer_lines" ]] || return 0

  local serve_dir serve_name port http_pid=0 job_ns="kube-system"
  serve_dir="$(_cluster_ctr_import_tmpdir)/peer-sync"
  serve_name="kuloko-import-${safe}.tar"
  port="${CLUSTER_IMAGE_SYNC_PORT:-19876}"
  sudo mkdir -p "$serve_dir"
  sudo cp -f "$src" "${serve_dir}/${serve_name}"
  sudo chmod 644 "${serve_dir}/${serve_name}"

  # Allow peers to fetch the tar (lab UFW).
  local peer_name peer_ip
  while IFS= read -r peer_name; do
    [[ -z "$peer_name" ]] && continue
    peer_count=$((peer_count + 1))
    peer_ip="$(kubectl get node "$peer_name" -o jsonpath='{.status.addresses[?(@.type=="InternalIP")].address}' 2>/dev/null || true)"
    if [[ -n "$peer_ip" ]] && command -v ufw >/dev/null 2>&1; then
      sudo ufw allow from "$peer_ip" to any port "$port" proto tcp comment "kuloko-image-sync" >/dev/null 2>&1 || true
    fi
  done <<<"$peer_lines"

  echo "  Syncing ${serve_name} to ${peer_count} peer node(s) via :${port}..."
  if ! command -v python3 >/dev/null 2>&1; then
    echo "  WARNING: python3 missing — cannot HTTP-sync images to peers; copy tars manually." >&2
    sudo rm -f "${serve_dir}/${serve_name}" 2>/dev/null || true
    return 1
  fi

  (cd "$serve_dir" && python3 -m http.server "$port" --bind "$this_ip") >/dev/null 2>&1 &
  http_pid=$!
  sleep 1
  if ! kill -0 "$http_pid" 2>/dev/null; then
    # Bind to all interfaces if node IP bind failed (netns / multi-NIC).
    (cd "$serve_dir" && python3 -m http.server "$port") >/dev/null 2>&1 &
    http_pid=$!
    sleep 1
  fi
  if ! kill -0 "$http_pid" 2>/dev/null; then
    echo "  WARNING: could not start image sync HTTP server on :${port}" >&2
    sudo rm -f "${serve_dir}/${serve_name}" 2>/dev/null || true
    return 1
  fi

  local url="http://${this_ip}:${port}/${serve_name}"
  local rc=0 tmpjob peer_safe
  while IFS= read -r peer_name; do
    [[ -z "$peer_name" ]] && continue
    peer_safe="$(printf '%s' "$peer_name" | tr '[:upper:].' '[:lower:]-' | tr -cd 'a-z0-9-' | cut -c1-40)"
    tmpjob="$(mktemp)"
    cat >"$tmpjob" <<EOF
apiVersion: batch/v1
kind: Job
metadata:
  name: kuloko-img-sync-${peer_safe}
  namespace: ${job_ns}
  labels:
    app.kubernetes.io/name: kuloko-img-sync
spec:
  ttlSecondsAfterFinished: 120
  backoffLimit: 2
  template:
    metadata:
      labels:
        app.kubernetes.io/name: kuloko-img-sync
    spec:
      nodeName: ${peer_name}
      hostNetwork: true
      restartPolicy: Never
      containers:
        - name: fetch
          image: alpine:3.20
          imagePullPolicy: IfNotPresent
          securityContext:
            privileged: true
          command: ["/bin/sh", "-c"]
          args:
            - |
              set -eu
              apk add --no-cache wget >/dev/null
              mkdir -p /images
              wget -q -O "/images/${serve_name}.partial" "${url}"
              mv -f "/images/${serve_name}.partial" "/images/${serve_name}"
              touch "/images/${serve_name}"
              echo "synced ${serve_name} on \$(hostname)"
          volumeMounts:
            - name: agent-images
              mountPath: /images
      volumes:
        - name: agent-images
          hostPath:
            path: ${images_dir}
            type: DirectoryOrCreate
EOF
    kubectl -n "$job_ns" delete job "kuloko-img-sync-${peer_safe}" --ignore-not-found >/dev/null 2>&1 || true
    if ! kubectl apply -f "$tmpjob" >/dev/null; then
      echo "  WARNING: failed to apply sync Job for ${peer_name}" >&2
      rc=1
      rm -f "$tmpjob"
      continue
    fi
    rm -f "$tmpjob"
    if kubectl -n "$job_ns" wait --for=condition=complete "job/kuloko-img-sync-${peer_safe}" --timeout=600s >/dev/null 2>&1; then
      echo "  Synced ${expect_tag:-$serve_name} → ${peer_name}"
    else
      echo "  WARNING: image sync Job to ${peer_name} did not complete" >&2
      kubectl -n "$job_ns" logs "job/kuloko-img-sync-${peer_safe}" --tail=30 2>/dev/null || true
      rc=1
    fi
    kubectl -n "$job_ns" delete job "kuloko-img-sync-${peer_safe}" --ignore-not-found >/dev/null 2>&1 || true
  done <<<"$peer_lines"

  kill "$http_pid" 2>/dev/null || true
  wait "$http_pid" 2>/dev/null || true
  sudo rm -f "${serve_dir}/${serve_name}" 2>/dev/null || true
  return "$rc"
}

# Import an OCI/docker tar into cluster containerd.
#
# Prefer the distro agent/images drop directory (RKE2/k3s import the tar themselves).
# Direct `ctr images import` over gRPC often resets / crashes containerd on multi-GB
# images (face-recognition). Optional expect_tag: wait until that ref appears.
#
# Usage: cluster_ctr_images_import <tar|-> [expect_tag]
cluster_ctr_images_import() {
  local src="${1:--}"
  local expect_tag="${2:-}"
  local tmp="" own_tmp=0
  local images_dir dest safe wait_s size_h

  if [[ "$src" == "-" ]]; then
    local tmpdir
    tmpdir="$(_cluster_ctr_import_tmpdir)"
    mkdir -p "$tmpdir" 2>/dev/null || sudo mkdir -p "$tmpdir"
    tmp="$(mktemp "${tmpdir}/ctr-import.XXXXXX.tar")"
    own_tmp=1
    if ! cat >"$tmp"; then
      echo "ERROR: failed to buffer image tar to ${tmp}" >&2
      rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
      return 1
    fi
    src="$tmp"
  fi

  # agent/images is often mode 0700 — use sudo test, not bare [[ -f ]].
  if ! sudo test -f "$src"; then
    echo "ERROR: image tar not found: $src" >&2
    return 1
  fi
  if ! sudo test -s "$src"; then
    echo "ERROR: image tar is empty: $src" >&2
    return 1
  fi
  size_h="$(sudo du -h "$src" 2>/dev/null | awk '{print $1}')"
  echo "  Image tar ${size_h:-?} → containerd${expect_tag:+ (expect ${expect_tag})}"

  # Skip re-import when the tag is already present (redeploys were thrashing rke2).
  if [[ -n "$expect_tag" && "${CLUSTER_FORCE_IMAGE_IMPORT:-0}" != "1" ]] \
    && _cluster_wait_containerd 30 && _cluster_image_present "$expect_tag"; then
    echo "  Image already in containerd: $expect_tag (skip import; CLUSTER_FORCE_IMAGE_IMPORT=1 to force)"
    if ((own_tmp)); then
      rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
    fi
    return 0
  fi

  if images_dir="$(_cluster_agent_images_dir)"; then
    sudo mkdir -p "$images_dir"
    # Enable k3s/rke2 import cache file when supported (skips unchanged tars on restart).
    sudo touch "${images_dir}/.cache.json" 2>/dev/null || true
    if [[ -n "$expect_tag" ]]; then
      safe="$(printf '%s' "$expect_tag" | tr '/:@' '____')"
    else
      safe="image"
    fi
    dest="${images_dir}/kuloko-import-${safe}.tar"
    echo "  Dropping tar for $(cluster_runtime_kind) agent import: ${dest}"
    # Atomic place: copy to .partial then mv so the watcher never sees a half-written tar.
    # Never docker-save directly into agent/images (root-only + live watcher race).
    sudo cp -f "$src" "${dest}.partial"
    sudo mv -f "${dest}.partial" "$dest"
    sudo touch "$dest"
    _cluster_wait_containerd 90 || return 1

    wait_s="${CLUSTER_CTR_IMPORT_WAIT_SEC:-900}"
    if [[ -n "$expect_tag" ]]; then
      echo "  Waiting up to ${wait_s}s for ${expect_tag} (RKE2/k3s imports from agent/images)..."
      local t=0
      while ((t < wait_s)); do
        if _cluster_wait_containerd 10 && _cluster_image_present "$expect_tag"; then
          echo "  Imported via agent/images: $expect_tag"
          # Push the same tar to other nodes (imagePullPolicy: Never is per-node).
          # Prefer dest (still on disk) so stdin-buffered imports still sync.
          local sync_src="$dest"
          sudo test -f "$src" && sync_src="$src"
          _cluster_sync_image_tar_to_peers "$sync_src" "$safe" "$expect_tag" || \
            echo "  WARNING: peer image sync had errors — pods may ErrImageNeverPull on other nodes." >&2
          # Free disk after success (image layers live in content store).
          sudo rm -f "$dest" 2>/dev/null || true
          if ((own_tmp)); then
            rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
          fi
          return 0
        fi
        sleep 5
        t=$((t + 5))
        if ((t % 60 == 0)); then
          echo "  ... still waiting for ${expect_tag} (${t}s)"
        fi
      done
      echo "ERROR: ${expect_tag} not in containerd after ${wait_s}s." >&2
      echo "  Check agent import logs:" >&2
      echo "    sudo journalctl -u rke2-server -n 100 --no-pager | grep -i import" >&2
      echo "  Tar left at: $dest" >&2
      if ((own_tmp)); then
        rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
      fi
      return 1
    fi
    # No tag to wait on — give the agent a moment, then fall through to ctr verify-less success.
    sleep 8
    _cluster_sync_image_tar_to_peers "$dest" "$safe" "" || true
    sudo rm -f "$dest" 2>/dev/null || true
    if ((own_tmp)); then
      rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
    fi
    return 0
  fi

  # Fallback: ctr import from file (small images / unknown runtime).
  _cluster_wait_containerd 60 || return 1
  local attempts="${CLUSTER_CTR_IMPORT_ATTEMPTS:-3}" i rc=1
  for ((i = 1; i <= attempts; i++)); do
    _cluster_wait_containerd 60 || return 1
    rc=0
    cluster_ctr images import --all-platforms --no-unpack "$src" || rc=$?
    if [[ $rc -eq 0 ]]; then
      if [[ -n "$expect_tag" ]]; then
        cluster_ctr images unpack "$expect_tag" >/dev/null 2>&1 \
          || cluster_ctr images unpack "docker.io/library/${expect_tag}" >/dev/null 2>&1 \
          || true
      fi
      break
    fi
    echo "  WARNING: ctr images import failed (attempt ${i}/${attempts}, exit ${rc})." >&2
    if ((i < attempts)); then
      sleep $((i * 5))
    fi
  done

  if ((own_tmp)); then
    rm -f "$tmp" 2>/dev/null || sudo rm -f "$tmp" 2>/dev/null || true
  fi
  if [[ $rc -ne 0 ]]; then
    return "$rc"
  fi
  if [[ -n "$expect_tag" ]] && ! _cluster_image_present "$expect_tag"; then
    echo "ERROR: ctr import reported OK but ${expect_tag} is not listed." >&2
    return 1
  fi
  return 0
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

# Print the Kubernetes node name for this host (stdout). Used for
# kuloko.io/local-images and GPU labeling. hostname -s alone is not reliable
# (FQDN vs short name). Order: exact name match → InternalIP → sole Ready node.
cluster_resolve_this_node() {
  local short fqdn want ip node n ready_count
  short="$(hostname -s 2>/dev/null || true)"
  fqdn="$(hostname -f 2>/dev/null || true)"
  want="$(hostname 2>/dev/null || true)"
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  node=""

  for n in "$short" "$want" "$fqdn"; do
    [[ -z "$n" ]] && continue
    if kubectl get node "$n" >/dev/null 2>&1; then
      printf '%s\n' "$n"
      return 0
    fi
  done

  if [[ -n "$ip" ]]; then
    node="$(
      kubectl get nodes -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{range .status.addresses[?(@.type=="InternalIP")]}{.address}{"\n"}{end}{end}' 2>/dev/null \
        | awk -v ip="$ip" '$2 == ip { print $1; exit }'
    )"
    if [[ -n "$node" ]]; then
      printf '%s\n' "$node"
      return 0
    fi
  fi

  ready_count="$(kubectl get nodes --no-headers 2>/dev/null | awk '$2 ~ /Ready/ { c++ } END { print c+0 }')"
  if [[ "$ready_count" == "1" ]]; then
    node="$(kubectl get nodes --no-headers 2>/dev/null | awk '$2 ~ /Ready/ { print $1; exit }')"
    if [[ -n "$node" ]]; then
      printf '%s\n' "$node"
      return 0
    fi
  fi

  echo "ERROR: could not resolve this host to a Kubernetes node." >&2
  echo "  hostname=${want:-?} short=${short:-?} ip=${ip:-?}" >&2
  kubectl get nodes -o wide 2>/dev/null >&2 || true
  return 1
}

# Pin imagePullPolicy:Never workloads to the deploy/builder node.
cluster_label_local_images_node() {
  local node
  node="$(cluster_resolve_this_node)" || return 1
  echo "  Labeling ${node} kuloko.io/local-images=true (Never-pull / local images)..."
  if ! kubectl label node "$node" kuloko.io/local-images=true --overwrite; then
    echo "ERROR: failed to label node ${node} kuloko.io/local-images=true"
    return 1
  fi
  return 0
}

# Manifests require Traefik (ingressClass + Middleware/ServersTransport CRDs).
# k3s ships Traefik; RKE2 ships ingress-nginx — install Traefik and remove nginx.
ensure_traefik_ingress() {
  local script_dir="${1:-${SCRIPT_DIR:-}}"
  local kind
  kind="$(cluster_runtime_kind)"

  cluster_wait_api 300 || return 1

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
    # --validate=false: openapi fetch fails if API is still settling after restart.
    kubectl apply --validate=false -f "${script_dir}/04-traefik-rke2.yaml" \
      || kubectl apply -f "${script_dir}/04-traefik-rke2.yaml" \
      || return 1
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

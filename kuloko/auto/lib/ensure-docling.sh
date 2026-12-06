#!/usr/bin/env bash
# Bring Docling (GPU) to Ready with diagnostics. Safe under `if ! …` (explicit return 1).

_docling_image_present() {
  local tag="${1:-kuloko-docling:v1.33.0}"
  if declare -F k3s_local_image_exists >/dev/null 2>&1; then
    k3s_local_image_exists "$tag"
    return
  fi
  if declare -F cluster_ctr_images_ls_q >/dev/null 2>&1; then
    cluster_ctr_images_ls_q | grep -qF -- "$tag"
    return
  fi
  return 1
}

_dump_docling_failure() {
  echo "  --- docling diagnostics ---"
  kubectl -n rag get pods -l app=docling -o wide 2>/dev/null || true
  local _one
  _one="$(kubectl -n rag get pods -l app=docling --sort-by=.metadata.creationTimestamp \
    -o jsonpath='{.items[-1:].metadata.name}' 2>/dev/null || true)"
  if [[ -n "$_one" ]]; then
    echo "  describe (newest pod ${_one}):"
    kubectl -n rag describe pod "$_one" 2>/dev/null | tail -n 80 || true
  fi
  kubectl -n rag logs deploy/docling --tail=80 2>/dev/null || true
  kubectl -n rag get events -o custom-columns=TIME:.lastTimestamp,REASON:.reason,MSG:.message \
    --sort-by=.lastTimestamp 2>/dev/null | grep -i docling | tail -n 25 || true
  echo "  --- end docling diagnostics ---"
}

# UnexpectedAdmissionError pods are terminal junk; a storm of them (50+) leaves
# Recreate deploys flapping forever. Delete them before waiting on a new pod.
_prune_docling_admission_errors() {
  local names
  names="$(kubectl -n rag get pods -l app=docling \
    --field-selector=status.phase!=Running \
    -o jsonpath='{range .items[?(@.status.reason=="UnexpectedAdmissionError")]}{.metadata.name}{"\n"}{end}' \
    2>/dev/null || true)"
  # jsonpath reason filter is unreliable across versions — also match by status column.
  if [[ -z "$names" ]]; then
    names="$(kubectl -n rag get pods -l app=docling --no-headers 2>/dev/null \
      | awk '$3=="UnexpectedAdmissionError"{print $1}')"
  fi
  if [[ -z "$names" ]]; then
    return 0
  fi
  local count
  count="$(printf '%s\n' "$names" | grep -c . || true)"
  echo "  Pruning ${count} Docling UnexpectedAdmissionError pod(s)..."
  # shellcheck disable=SC2086
  printf '%s\n' "$names" | xargs -r kubectl -n rag delete pod --wait=false --force --grace-period=0
}

# Returns 0 when deploy/docling is Ready, /health works, and /dev/nvidia0 exists.
ensure_docling_ready() {
  local timeout_sec="${DOCLING_ROLLOUT_TIMEOUT_SEC:-1800}"
  local image_tag="${DOCLING_IMAGE_TAG:-kuloko-docling:v1.33.0}"
  local attempt
  local reason
  local pod
  local waiting

  if ! _docling_image_present "$image_tag"; then
    echo "  ERROR: image ${image_tag} is not in k3s containerd (imagePullPolicy: Never)."
    echo "  Re-run the Docling build step, or: DOCLING_PREBUILT_TAR=/path/to.tar ./auto/deploy.sh"
    if [[ -n "${REPO_ROOT:-}" && -f "${REPO_ROOT}/docling/Dockerfile" ]] && command -v docker &>/dev/null; then
      echo "  Attempting rebuild + import of ${image_tag}..."
      if build_import_k3s_image "${REPO_ROOT}/docling" "$image_tag" "${DOCLING_PREBUILT_TAR:-}" 1 1; then
        echo "  OK: ${image_tag} imported."
      else
        return 1
      fi
    else
      return 1
    fi
  fi

  for attempt in 1 2; do
    if declare -F cluster_wait_api >/dev/null 2>&1; then
      cluster_wait_api 300 || return 1
    fi
    _prune_docling_admission_errors

    reason="$(kubectl -n rag get deployment docling \
      -o jsonpath='{.status.conditions[?(@.type=="Progressing")].reason}' \
      2>/dev/null || true)"
    if [[ "$reason" == "ProgressDeadlineExceeded" ]]; then
      echo "  Docling has ProgressDeadlineExceeded — restarting to reset the deadline..."
      kubectl -n rag rollout restart deployment/docling
    fi

    # RuntimeClass must exist before a pod with runtimeClassName: nvidia can admit.
    if ! kubectl get runtimeclass nvidia >/dev/null 2>&1; then
      echo "  RuntimeClass/nvidia missing — applying auto/05-nvidia-runtimeclass.yaml"
      if [[ -n "${SCRIPT_DIR:-}" && -f "${SCRIPT_DIR}/05-nvidia-runtimeclass.yaml" ]]; then
        if declare -F cluster_wait_api >/dev/null 2>&1; then
          cluster_wait_api 180 || return 1
        fi
        kubectl apply --validate=false -f "${SCRIPT_DIR}/05-nvidia-runtimeclass.yaml" \
          || kubectl apply -f "${SCRIPT_DIR}/05-nvidia-runtimeclass.yaml" \
          || return 1
      else
        return 1
      fi
    fi

    echo "  Waiting for Docling rollout (attempt ${attempt}; timeout ${timeout_sec}s)..."
    if ! kubectl -n rag rollout status deployment/docling --timeout="${timeout_sec}s"; then
      echo "  ERROR: deployment/docling did not become Ready."
      pod="$(kubectl -n rag get pod -l app=docling -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
      waiting="$(kubectl -n rag get pod "$pod" -o jsonpath='{.status.containerStatuses[0].state.waiting.reason}' 2>/dev/null || true)"
      echo "  pod=${pod:-none} waiting=${waiting:-none}"
      _dump_docling_failure

      if [[ "$waiting" == "ErrImageNeverPull" || "$waiting" == "ImagePullBackOff" ]]; then
        echo "  Docling image missing on node — rebuild required."
        if [[ -n "${REPO_ROOT:-}" && -f "${REPO_ROOT}/docling/Dockerfile" ]] && command -v docker &>/dev/null; then
          build_import_k3s_image "${REPO_ROOT}/docling" "$image_tag" "${DOCLING_PREBUILT_TAR:-}" 1 1 || return 1
          kubectl -n rag rollout restart deployment/docling
          continue
        fi
        return 1
      fi

      if [[ "$attempt" -eq 1 ]]; then
        echo "  Restarting NVIDIA device plugin + Docling and retrying once..."
        kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset 2>/dev/null || true
        kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s 2>/dev/null || true
        kubectl -n rag rollout restart deployment/docling
        continue
      fi
      return 1
    fi

    pod="$(kubectl -n rag get pod -l app=docling -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
    if [[ -z "$pod" ]]; then
      echo "  ERROR: no Docling pod after rollout."
      return 1
    fi

    if ! kubectl -n rag exec "$pod" -- test -e /dev/nvidia0 2>/dev/null; then
      echo "  ERROR: /dev/nvidia0 not found in Docling (${pod})."
      _dump_docling_failure
      if [[ "$attempt" -eq 1 ]]; then
        echo "  Restarting NVIDIA device plugin + Docling and retrying once..."
        kubectl -n kube-system rollout restart daemonset/nvidia-device-plugin-daemonset 2>/dev/null || true
        kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s 2>/dev/null || true
        kubectl -n rag rollout restart deployment/docling
        continue
      fi
      return 1
    fi
    echo "  OK: /dev/nvidia0 present in Docling (${pod})"

    if kubectl -n rag exec "$pod" -- python3 -c \
      "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5001/health', timeout=10).read()" \
      2>/dev/null; then
      echo "  OK: Docling /health responds inside the pod."
      return 0
    fi

    echo "  ERROR: Docling pod is Running but /health failed."
    _dump_docling_failure
    if [[ "$attempt" -eq 1 ]]; then
      kubectl -n rag rollout restart deployment/docling
      continue
    fi
    return 1
  done
  return 1
}

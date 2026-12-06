#!/usr/bin/env bash
# Ensure pre-ingest deployment is ready (endpoints populated). Restarts on failure.
# shellcheck disable=SC2034
ensure_pre_ingest_ready() {
  local namespace="${1:-rag}"
  local timeout_sec="${2:-180}"

  pre_ingest_endpoints() {
    kubectl -n "$namespace" get endpoints pre-ingest -o jsonpath='{.subsets[*].addresses[*].ip}' 2>/dev/null || true
  }

  local eps
  eps="$(pre_ingest_endpoints)"
  if [[ -n "$eps" ]]; then
    return 0
  fi

  echo "  pre-ingest: no ready endpoints — recovering..."
  kubectl -n "$namespace" get pods -l app=pre-ingest -o wide 2>/dev/null || true

  local pod reason phase
  pod="$(kubectl -n "$namespace" get pods -l app=pre-ingest -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
  if [[ -n "$pod" ]]; then
    phase="$(kubectl -n "$namespace" get pod "$pod" -o jsonpath='{.status.phase}' 2>/dev/null || true)"
    reason="$(kubectl -n "$namespace" get pod "$pod" -o jsonpath='{.status.containerStatuses[0].state.waiting.reason}' 2>/dev/null || true)"
    if [[ -z "$reason" ]]; then
      reason="$(kubectl -n "$namespace" get pod "$pod" -o jsonpath='{.status.containerStatuses[0].lastState.terminated.reason}' 2>/dev/null || true)"
    fi
    echo "  pre-ingest pod=${pod} phase=${phase:-?} reason=${reason:-none}"
    kubectl -n "$namespace" logs "$pod" --tail=30 2>/dev/null || true

    if [[ "$reason" == "ErrImageNeverPull" || "$reason" == "ImagePullBackOff" ]]; then
      echo "  pre-ingest: image pre-ingest:latest missing on node."
      if [[ -n "${REPO_ROOT:-}" && -f "${REPO_ROOT}/pre-ingest/Dockerfile" ]] && command -v docker &>/dev/null; then
        echo "  pre-ingest: rebuilding and importing image..."
        sudo docker build -t pre-ingest:latest "${REPO_ROOT}/pre-ingest/"
        if declare -F cluster_ctr_images_import >/dev/null 2>&1; then
          sudo docker save pre-ingest:latest | cluster_ctr_images_import - "pre-ingest:latest"
        else
          sudo docker save pre-ingest:latest | sudo k3s ctr -n k8s.io images import -
        fi
      else
        echo "  pre-ingest: cannot rebuild (need docker + pre-ingest/Dockerfile)."
        return 1
      fi
    fi
  fi

  kubectl -n "$namespace" rollout restart deployment/pre-ingest 2>/dev/null || true
  if ! kubectl -n "$namespace" rollout status deployment/pre-ingest --timeout="${timeout_sec}s"; then
    echo "  pre-ingest: rollout did not become ready within ${timeout_sec}s."
    kubectl -n "$namespace" describe pods -l app=pre-ingest 2>/dev/null | tail -n 35 || true
    return 1
  fi

  eps="$(pre_ingest_endpoints)"
  if [[ -z "$eps" ]]; then
    echo "  pre-ingest: deployment ready but Service still has no endpoints."
    kubectl -n "$namespace" describe pods -l app=pre-ingest 2>/dev/null | tail -n 35 || true
    return 1
  fi

  echo "  OK: pre-ingest endpoints: ${eps}"
  return 0
}

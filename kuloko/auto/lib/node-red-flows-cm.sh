#!/usr/bin/env bash
# Create or replace the node-red-flows ConfigMap from a rendered flows.json file.
#
# Do not use kubectl apply: flows.json is ~230KiB and client-side apply stores the
# full manifest in kubectl.kubernetes.io/last-applied-configuration, which hits
# Kubernetes' 262144-byte metadata.annotations limit.

apply_node_red_flows_configmap() {
  local flows_file="$1"
  local namespace="${2:-rag}"
  local name="${3:-node-red-flows}"

  if [[ ! -f "$flows_file" ]]; then
    echo "ERROR: flows file not found: $flows_file" >&2
    return 1
  fi

  kubectl -n "$namespace" delete configmap "$name" --ignore-not-found
  kubectl -n "$namespace" create configmap "$name" \
    --from-file=flows.json="$flows_file"
}

#!/usr/bin/env bash
# Ingest dependency checks for k3s deploy (sourced by auto/deploy.sh).
# Fails loudly if flows cannot reach a required Service from the node-red pod.

verify_ingest_svc_endpoints() {
  local svc="$1"
  local eps
  eps="$(kubectl -n rag get endpoints "$svc" -o jsonpath='{.subsets[*].addresses[*].ip}' 2>/dev/null || true)"
  if [[ -z "$eps" ]]; then
    echo "  ERROR: Service ${svc} has no ready endpoints."
    return 1
  fi
  echo "  OK: ${svc} endpoints: ${eps}"
}

verify_ingest_http_from_nodered() {
  local url="$1"
  local label="$2"
  if kubectl -n rag exec deploy/node-red -- node -e "
    fetch('${url}').then((r) => {
      if (!r.ok) { console.error('HTTP ' + r.status); process.exit(2); }
      return r.text();
    }).then((t) => console.log(t.slice(0, 160))).catch((e) => { console.error(e); process.exit(1); });
  " 2>/dev/null; then
    echo "  OK: node-red reaches ${label} (${url})"
  else
    echo "  ERROR: node-red cannot reach ${label} at ${url}"
    return 1
  fi
}

run_verify_ingest_stack() {
  echo "[post-deploy] Verifying ingest stack (Services + node-red connectivity)..."
  local failed=0

  for svc in qdrant ollama docling pre-ingest rag-ui; do
    verify_ingest_svc_endpoints "$svc" || failed=1
  done

  if [[ "${HYBRID_SPARSE_ENABLED:-1}" == "1" ]]; then
    verify_ingest_svc_endpoints sparse-embed || failed=1
  fi
  if [[ "${DOCLING_CPU_SHARE:-0}" != "0" ]]; then
    verify_ingest_svc_endpoints docling-cpu || failed=1
  fi

  if [[ "${PRE_INGEST_ENABLED:-1}" != "0" ]]; then
    verify_ingest_http_from_nodered "http://pre-ingest:8090/health" "pre-ingest" || failed=1
  fi
  verify_ingest_http_from_nodered "http://docling:5001/health" "docling" || failed=1
  verify_ingest_http_from_nodered "http://ollama:11434/" "ollama" || failed=1
  verify_ingest_http_from_nodered "http://qdrant:6333/collections" "qdrant" || failed=1
  verify_ingest_http_from_nodered "http://rag-ui.rag.svc.cluster.local/api/health" "rag-ui" || failed=1

  if [[ "$failed" -ne 0 ]]; then
    echo "  ERROR: ingest stack verification failed — PDF ingest will not work reliably."
    return 1
  fi
  echo "  OK: ingest stack verified."
}

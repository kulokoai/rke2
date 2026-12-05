#!/usr/bin/env bash
# Verify Node-RED can reach rag-ui ingestion callbacks (HMAC + network).
# Sourced by auto/deploy.sh after node-red rollout.

verify_ingest_callback_from_nodered() {
  echo "[post-deploy] Verifying ingestion callback path (node-red → rag-ui)..."
  local bff_url="${BFF_CALLBACK_URL:-http://rag-ui.rag.svc.cluster.local}"
  bff_url="${bff_url%/}"
  if kubectl -n rag exec deploy/node-red -- node -e "
    const crypto = require('crypto');
    const secret = process.env.INGESTION_CALLBACK_SECRET;
    if (!secret) {
      console.error('INGESTION_CALLBACK_SECRET missing in node-red pod');
      process.exit(1);
    }
    const body = JSON.stringify({
      displayName: '__deploy_callback_smoke__',
      stage: 'queued',
      attemptNumber: 1,
      triggeredBy: 'deploy-smoke'
    });
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 45000);
    fetch('${bff_url}/api/ingestion/events/internal', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': sig,
        'X-Ingestion-Source': 'node-red'
      },
      body,
      signal: ac.signal
    }).then(async (r) => {
      clearTimeout(t);
      if (r.status !== 204 && r.status !== 200) {
        console.error('HTTP ' + r.status + ': ' + (await r.text()).slice(0, 200));
        process.exit(2);
      }
      console.log('callback smoke OK HTTP ' + r.status);
      process.exit(0);
    }).catch((e) => {
      clearTimeout(t);
      console.error(e && e.message ? e.message : e);
      process.exit(1);
    });
  " ; then
    echo "  OK: node-red reaches rag-ui ingestion callback endpoint (HMAC accepted)."
    return 0
  fi
  echo "  ERROR: ingestion callback smoke test failed — Document.state will not update after ingest."
  echo "  Hint: rag-ui Service listens on port 80 (not 3000). Check BFF_CALLBACK_URL on node-red."
  return 1
}

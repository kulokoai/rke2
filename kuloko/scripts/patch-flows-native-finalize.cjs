#!/usr/bin/env node
/**
 * OAQ-3 resolution — hand ingest finalization to kuloko-api (Decision-6
 * amendment, 2026-07-08; docs/open-architecture-questions.md).
 *
 * The flow keeps: poll -> read -> Docling -> chunk -> embed -> upsert ->
 * verify. What changes: after "verify qdrant upsert", the per-batch item
 * outcomes are POSTed to kuloko-api /internal/ingestion/report (same
 * machine auth as the callback relay), which owns durable completion
 * accounting in Postgres and performs the pending->processed/failed moves
 * itself. The skip-empty and extract-failure paths report the same way.
 *
 * Node-RED-side consequences, deliberate:
 *   - "finalize ingest (batch-aware)" (eee001checklast), "mv to processed"
 *     (eee002mvexec), "format moved message" (eee005movedmsg),
 *     "mv to failed" (eee102mvfailedexec) and the post-mv indexed callback
 *     are left IN PLACE but UNWIRED — nothing feeds them any more. They
 *     are the component that failed three ways; kept for archaeology, not
 *     execution. (cb_set_indexed's 'indexed' event is now written directly
 *     to ingestion_events by kuloko-api at finalize time.)
 *   - the flow NO LONGER releases its dedupe/inflight guards on completion:
 *     a finalized file leaves pending/ (backend move), so the guards age
 *     out irrelevantly; a file that cannot finalize goes terminal in the
 *     backend reconciler. A sub-5-minute silent re-ingest loop is now
 *     structurally impossible.
 *
 * New nodes (stable ids => idempotent): nf001buildreport, nf002http,
 * nf003check, nf004skipreport, nf005failreport.
 * Rewired existing nodes: aaa005bverifyupsert, eee100skipempty,
 * eee101prepfailed (their function bodies are NOT modified).
 *
 * Env consumed (node-red service): INGESTION_CALLBACK_SECRET (already
 * present), KULOKO_API_URL (optional; defaults to http://kuloko-api:8000).
 *
 * Idempotent — upserts canonical node definitions and target wire sets.
 * Timestamped backup. Deploy: docker compose -p kuloko restart node-red
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const TAB_ID = "46cb20a269d8ac49";
const VERIFY_ID = "aaa005bverifyupsert";
const SKIPEMPTY_ID = "eee100skipempty";
const PREPFAILED_ID = "eee101prepfailed";
const CB_SET_FAILED_ID = "cb_set_failed";

const BUILD_ID = "nf001buildreport";
const HTTP_ID = "nf002http";
const CHECK_ID = "nf003check";
const SKIP_ID = "nf004skipreport";
const FAIL_ID = "nf005failreport";

const REPORT_URL_EXPR =
  "(env.get('KULOKO_API_URL') || 'http://kuloko-api:8000') + '/internal/ingestion/report'";

const BUILD_FUNC = `// [native-finalize] report this upsert batch's per-item outcomes to
// kuloko-api, which owns completion accounting + the file moves (OAQ-3).
const verified = msg._upsertVerified === true;
const metaItems = (msg._batchItemsMeta && msg._batchItemsMeta.length)
  ? msg._batchItemsMeta
  : ((msg.filepath && msg.parts) ? [{
      filepath: msg.filepath, processed: msg.processed,
      source_file: msg.source_file, document_id: msg.document_id,
      parts: msg.parts, classification_collection: msg.qdrant_collection
    }] : []);
const items = [];
for (const it of metaItems) {
  if (!it.filepath) continue;
  items.push({
    filepath: it.filepath,
    outcome: verified ? 'upserted' : 'upsert_failed',
    processed: it.processed || null,
    source_file: it.source_file || null,
    document_id: it.document_id || msg.document_id || null,
    collection: it.classification_collection || msg.qdrant_collection || null,
    chunk_index: (it.parts && typeof it.parts.index === 'number') ? it.parts.index : null,
    chunk_count: (it.parts && typeof it.parts.count === 'number') ? it.parts.count : null
  });
}
if (!items.length) return null;
delete msg._batchItemsMeta;
delete msg.payload;
msg.payload = { items };
msg.method = 'POST';
msg.url = ${REPORT_URL_EXPR};
msg.headers = {
  'Content-Type': 'application/json',
  'X-Ingestion-Secret': (env.get('INGESTION_CALLBACK_SECRET') || '').toString()
};
msg.requestTimeout = 15000;
node.status({ fill: 'blue', shape: 'dot', text: 'report ' + items.length + ' item(s)' });
return msg;`;

const SKIP_FUNC = `// [native-finalize] blank-extract files: report skip_empty; kuloko-api
// moves them to processed/ (blank pages are not failures).
if (!msg.filepath) { node.warn('[native-finalize] skip-empty without filepath'); return null; }
msg.payload = { items: [{
  filepath: msg.filepath,
  outcome: 'skip_empty',
  processed: msg.processed || null,
  source_file: msg.source_file || (msg.filepath || '').split('/').pop(),
  document_id: msg.document_id || null,
  collection: msg.classification_collection || null
}] };
msg.method = 'POST';
msg.url = ${REPORT_URL_EXPR};
msg.headers = {
  'Content-Type': 'application/json',
  'X-Ingestion-Secret': (env.get('INGESTION_CALLBACK_SECRET') || '').toString()
};
msg.requestTimeout = 15000;
return msg;`;

const FAIL_FUNC = `// [native-finalize] extraction/conversion failures: report extract_failed;
// kuloko-api moves the file to failed/ and records the terminal state.
if (!msg.filepath && !msg.source_file) { node.warn('[native-finalize] failure without filepath'); return null; }
const fp = msg.filepath || ('/mnt/data/shared/rag-files/pending/' + msg.source_file);
msg.payload = { items: [{
  filepath: fp,
  outcome: 'extract_failed',
  processed: null,
  source_file: msg.source_file || fp.split('/').pop(),
  document_id: msg.document_id || null,
  collection: msg.classification_collection || null
}] };
msg.method = 'POST';
msg.url = ${REPORT_URL_EXPR};
msg.headers = {
  'Content-Type': 'application/json',
  'X-Ingestion-Secret': (env.get('INGESTION_CALLBACK_SECRET') || '').toString()
};
msg.requestTimeout = 15000;
return msg;`;

const CHECK_FUNC = `// [native-finalize] the report must never fail silently — that is the
// entire point. Non-200 (or transport error) is a loud node.error the
// catch-all error log picks up; the durable backend + 5-min dedupe pacing
// make the retry safe.
if (msg.error || Number(msg.statusCode) !== 200) {
  node.error('[native-finalize] report FAILED http=' + msg.statusCode +
    ' err=' + (msg.error && msg.error.message || '') +
    ' body=' + JSON.stringify(msg.payload).slice(0, 300), msg);
  node.status({ fill: 'red', shape: 'ring', text: 'report failed ' + msg.statusCode });
  return null;
}
const r = msg.payload || {};
// Release the poller guards ONLY for files the backend confirms terminal
// (already moved out of pending/). This is what keeps INGEST_MAX_INFLIGHT
// from throttling bulk ingests to the 25-min expiry, and it is safe by
// construction: release follows durable backend truth, never flow-side
// bookkeeping — the failure mode of the retired tracker.
const done = Array.isArray(r.terminal_paths) ? r.terminal_paths : [];
const retry = Array.isArray(r.retry_paths) ? r.retry_paths : [];
if (done.length || retry.length) {
  const active = flow.get('ingestInflightActive') || {};
  const seen = flow.get('ingestDedupeSeen') || {};
  for (const fp of done) {          // gone from pending/: free both guards
    delete active[fp];
    delete seen['general:' + fp];
  }
  for (const fp of retry) {         // still in pending/: free the inflight
    delete active[fp];              // slot only — the dedupe TTL paces the
  }                                 // bounded transient-failure retry
  flow.set('ingestInflightActive', active);
  flow.set('ingestDedupeSeen', seen);
}
if ((r.finalized || 0) > 0 || (r.failed || 0) > 0 || (r.retried || 0) > 0) {
  node.warn('[native-finalize] receipts=' + (r.receipts || 0) +
    ' finalized=' + (r.finalized || 0) + ' failed=' + (r.failed || 0) +
    ' retried=' + (r.retried || 0) + ' released=' + (done.length + retry.length));
}
node.status({ fill: 'green', shape: 'dot',
  text: 'ok r' + (r.receipts || 0) + ' f' + (r.finalized || 0) });
return null;`;

function fnode(id, name, func, x, y, wires) {
  return {
    id, type: "function", z: TAB_ID, name, func,
    outputs: 1, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [],
    x, y, wires,
  };
}

const NEW_NODES = [
  fnode(BUILD_ID, "build finalize report", BUILD_FUNC, 900, 620, [[HTTP_ID]]),
  {
    id: HTTP_ID, type: "http request", z: TAB_ID,
    name: "POST finalize report", method: "use", ret: "obj", paytoqs: "ignore",
    url: "", tls: "", persist: false, proxy: "", insecureHTTPParser: false,
    authType: "", senderr: false, headers: [],
    x: 1100, y: 620, wires: [[CHECK_ID]],
  },
  fnode(CHECK_ID, "finalize report check", CHECK_FUNC, 1300, 620, [[]]),
  fnode(SKIP_ID, "skip-empty report", SKIP_FUNC, 700, 680, [[HTTP_ID]]),
  fnode(FAIL_ID, "extract-failed report", FAIL_FUNC, 700, 740, [[HTTP_ID]]),
];

// Existing nodes whose OUTPUT wiring changes (function bodies untouched).
const REWIRES = {
  [VERIFY_ID]: [[BUILD_ID]],
  [SKIPEMPTY_ID]: [[SKIP_ID]],
  [PREPFAILED_ID]: [[FAIL_ID, CB_SET_FAILED_ID]],
};

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const byId = Object.fromEntries(flows.map((n) => [n.id, n]));

for (const id of [VERIFY_ID, SKIPEMPTY_ID, PREPFAILED_ID, CB_SET_FAILED_ID, TAB_ID]) {
  if (!byId[id]) {
    console.error("FATAL: anchor node missing: " + id);
    process.exit(1);
  }
}

let changed = 0;
for (const node of NEW_NODES) {
  const existing = byId[node.id];
  if (!existing) {
    flows.push(node);
    byId[node.id] = node;
    changed++;
    console.log("  inserted " + node.id + " (" + node.name + ")");
  } else {
    for (const k of Object.keys(node)) {
      if (JSON.stringify(existing[k]) !== JSON.stringify(node[k])) {
        existing[k] = node[k];
        changed++;
        console.log("  updated " + node.id + "." + k);
      }
    }
  }
}
for (const [id, wires] of Object.entries(REWIRES)) {
  if (JSON.stringify(byId[id].wires) !== JSON.stringify(wires)) {
    byId[id].wires = wires;
    changed++;
    console.log("  rewired " + id + " -> " + JSON.stringify(wires));
  }
}

if (changed === 0) {
  console.log("patch-flows-native-finalize: already patched, no changes");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = FLOWS_PATH + ".bak-native-finalize-" + stamp;
fs.copyFileSync(FLOWS_PATH, bak);
console.log("backup: " + bak);

fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4));
console.log("patch-flows-native-finalize: updated ragtiny.json (" + changed + " change(s))");
console.log("Deploy: docker compose -p kuloko restart node-red");

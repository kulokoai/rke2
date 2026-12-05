#!/usr/bin/env node
/**
 * TEMPORARY diagnostic instrumentation for the OAQ-3 finalize-tracker
 * residual: spaced-filename files upsert successfully but never get moved
 * out of pending/, so the poller re-ingests them every 2s forever.
 *
 * Evidence so far (2026-07-07): bash/mv wrappers in the container show the
 * "mv to processed" exec node NEVER spawns for spaced names, while the
 * inflight/dedupe guards ARE released each cycle — and the only silent
 * releaser is "finalize ingest (batch-aware)" (eee001checklast). This patch
 * adds [oaq3-diag] node.warn lines inside that node so one loop cycle shows
 * exactly what metaItems/parts/filepath it sees and which exit path it takes.
 *
 * REMOVE with the fix patch. Idempotent — guarded by the [oaq3-diag] marker.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const CHECKLAST_ID = "eee001checklast";
const MARKER = "[oaq3-diag]";

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const node = flows.find((n) => n.id === CHECKLAST_ID);
if (!node) {
  console.error("FATAL: node " + CHECKLAST_ID + " not found");
  process.exit(1);
}
if (node.func.includes(MARKER)) {
  console.log("Already patched ([oaq3-diag] marker present) — nothing to do.");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = FLOWS_PATH + ".bak-finalize-diag-" + stamp;
fs.copyFileSync(FLOWS_PATH, bak);
console.log("backup: " + bak);

let func = node.func;

// 1) entry trace
const entryAnchor = "// [ingest-finalize] batch-aware finalize: one upsert may complete multiple files.";
if (!func.includes(entryAnchor)) {
  console.error("FATAL: entry anchor not found in checklast func");
  process.exit(1);
}
func = func.replace(
  entryAnchor,
  entryAnchor + "\n" +
  "node.warn('[oaq3-diag] enter verified=' + msg._upsertVerified + ' coll=' + msg.qdrant_collection + ' items=' + JSON.stringify((msg._batchItemsMeta || []).map(function (i) { return { f: (i.filepath || '').split('/').pop(), p: i.parts, pr: i.processed ? 1 : 0 }; })).slice(0, 500));"
);

// 2) trace the skip-continue for malformed meta
const contAnchor = "  if (!fp || !meta.parts || typeof meta.parts.index !== 'number' || typeof meta.parts.count !== 'number') {\n    continue;\n  }";
if (!func.includes(contAnchor)) {
  console.error("FATAL: continue anchor not found");
  process.exit(1);
}
func = func.replace(
  contAnchor,
  "  if (!fp || !meta.parts || typeof meta.parts.index !== 'number' || typeof meta.parts.count !== 'number') {\n" +
  "    node.warn('[oaq3-diag] skip meta fp=' + fp + ' parts=' + JSON.stringify(meta.parts));\n" +
  "    continue;\n  }"
);

// 3) trace completion decisions + what we return
const loopAnchor = "  if (!chunkComplete(rec)) continue;";
if (!func.includes(loopAnchor)) {
  console.error("FATAL: loop anchor not found");
  process.exit(1);
}
func = func.replace(
  loopAnchor,
  "  node.warn('[oaq3-diag] rec ' + fp.split('/').pop() + ' count=' + rec.count + ' idx=' + Object.keys(rec.indices).join(',') + ' complete=' + chunkComplete(rec));\n" +
  loopAnchor
);

const retAnchor = "if (!moveMsgs.length) return null;";
if (!func.includes(retAnchor)) {
  console.error("FATAL: return anchor not found");
  process.exit(1);
}
func = func.replace(
  retAnchor,
  "node.warn('[oaq3-diag] moveMsgs=' + moveMsgs.length + (moveMsgs[0] ? ' payload=' + String(moveMsgs[0].payload).slice(0, 200) : ''));\n" + retAnchor
);

node.func = func;
fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4));
console.log("patched eee001checklast with [oaq3-diag] instrumentation.");
console.log("Deploy: docker compose -p kuloko restart node-red");

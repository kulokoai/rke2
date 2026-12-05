#!/usr/bin/env node
/**
 * OAQ-3 residual fix: finalize tracker dies on filenames containing spaces.
 *
 * Root cause (verified live 2026-07-07 with bash/mv exec tracing + [oaq3-diag]
 * instrumentation): Node-RED parses flow-context KEYS as property expressions,
 * and `flow.get('ingestUpsertFailed:' + filepath)` throws
 * "Invalid property expression: unexpected ' '" when the path contains a
 * space. In "finalize ingest (batch-aware)" (eee001checklast) that call runs
 * immediately AFTER releaseIngestInflight(), so for spaced filenames the
 * dedupe/inflight guards are released, the function aborts uncaught, the mv
 * message is never emitted, the file stays in pending/ and the 2s poller
 * re-ingests it forever. Unspaced paths parse fine, which is why only spaced
 * names looped. "verify qdrant upsert" (aaa005bverifyupsert) writes the same
 * dynamic keys on upsert-failure paths and has the same hazard.
 *
 * Fix: store failure flags in ONE fixed-key map, 'ingestUpsertFailedMap',
 * keyed by filepath as a plain object property — the exact pattern the flow
 * already uses for ingestInflightActive / ingestDedupeSeen (which is why
 * those guards never threw). Also adds a one-line happy-path warn in
 * buildMoveMsg so finalize is never fully silent again, and strips the
 * temporary [oaq3-diag] instrumentation.
 *
 * Old 'ingestUpsertFailed:<path>' context entries need no migration: they are
 * in-memory only and the deploy restart clears flow context.
 *
 * Idempotent — guarded by the [oaq3-fix] marker. Writes a timestamped backup
 * before touching anything. Deploy: docker compose -p kuloko restart node-red
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const CHECKLAST_ID = "eee001checklast";   // "finalize ingest (batch-aware)"
const VERIFY_ID = "aaa005bverifyupsert";  // "verify qdrant upsert"
const MARKER = "[oaq3-fix]";

function mustReplace(src, from, to, what, all) {
  if (!src.includes(from)) {
    console.error("FATAL: anchor not found (" + what + ")");
    process.exit(1);
  }
  return all ? src.split(from).join(to) : src.replace(from, to);
}

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const checklast = flows.find((n) => n.id === CHECKLAST_ID);
const verify = flows.find((n) => n.id === VERIFY_ID);
if (!checklast || !verify) {
  console.error("FATAL: node(s) not found: " +
    (!checklast ? CHECKLAST_ID + " " : "") + (!verify ? VERIFY_ID : ""));
  process.exit(1);
}
if (checklast.func.includes(MARKER) && verify.func.includes(MARKER)) {
  console.log("Already patched ([oaq3-fix] marker present) — nothing to do.");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = FLOWS_PATH + ".bak-finalize-spaced-keys-" + stamp;
fs.copyFileSync(FLOWS_PATH, bak);
console.log("backup: " + bak);

// ---- eee001checklast -------------------------------------------------------
let f = checklast.func;

// strip temporary [oaq3-diag] lines (each is a standalone inserted line)
f = f.split("\n").filter((l) => !l.includes("[oaq3-diag]")).join("\n");

// buildMoveMsg: dynamic failure key -> fixed-key map
f = mustReplace(
  f,
  "  const upsertFailKey = 'ingestUpsertFailed:' + (meta.inflightPath || src);\n" +
  "  const baseName = src.split('/').pop();\n" +
  "\n" +
  "  if (failed || flow.get(upsertFailKey)) {\n" +
  "    flow.set(upsertFailKey, null);",
  "  // [oaq3-fix] fixed-key map: context keys embedding a path throw on\n" +
  "  // spaces (Node-RED parses keys as property expressions), which aborted\n" +
  "  // finalize AFTER the guards were released -> infinite re-ingest loop.\n" +
  "  const upsertFailMap = flow.get('ingestUpsertFailedMap') || {};\n" +
  "  const upsertFailPath = meta.inflightPath || src;\n" +
  "  const baseName = src.split('/').pop();\n" +
  "\n" +
  "  if (failed || upsertFailMap[upsertFailPath]) {\n" +
  "    delete upsertFailMap[upsertFailPath];\n" +
  "    flow.set('ingestUpsertFailedMap', upsertFailMap);",
  "checklast buildMoveMsg fail-key block"
);

// buildMoveMsg: breadcrumb on the happy path (finalize was fully silent)
f = mustReplace(
  f,
  "  node.status({ fill: 'yellow', shape: 'ring', text: 'moving ' + baseName });",
  "  node.warn('[ingest-finalize] moving ' + baseName + ' -> processed/');\n" +
  "  node.status({ fill: 'yellow', shape: 'ring', text: 'moving ' + baseName });",
  "checklast happy-path warn"
);

// completion loop: dynamic failure key -> fixed-key map
f = mustReplace(
  f,
  "  const failKey = 'ingestUpsertFailed:' + (rec.inflightPath || fp);\n" +
  "  const mv = buildMoveMsg(msg, rec, !!flow.get(failKey));",
  "  const failMap = flow.get('ingestUpsertFailedMap') || {};\n" +
  "  const mv = buildMoveMsg(msg, rec, !!failMap[rec.inflightPath || fp]);",
  "checklast completion-loop fail-key"
);

checklast.func = f;

// ---- aaa005bverifyupsert ---------------------------------------------------
let v = verify.func;

v = mustReplace(
  v,
  "const failKey = fp ? ('ingestUpsertFailed:' + fp) : null;",
  "// [oaq3-fix] fixed-key map — see finalize node; dynamic keys throw on spaces\n" +
  "function markUpsertFailed(p) {\n" +
  "  if (!p) return;\n" +
  "  const m = flow.get('ingestUpsertFailedMap') || {};\n" +
  "  m[p] = true;\n" +
  "  flow.set('ingestUpsertFailedMap', m);\n" +
  "}\n" +
  "const failKey = fp || null;",
  "verify failKey decl"
);

v = mustReplace(
  v,
  "if (failKey) flow.set(failKey, true);",
  "if (failKey) markUpsertFailed(failKey);",
  "verify failKey writes",
  true // all three occurrences
);

v = mustReplace(
  v,
  "for (const fp of fps) flow.set('ingestUpsertFailed:' + fp, true);",
  "for (const fp of fps) markUpsertFailed(fp);",
  "verify batch fail writes"
);

verify.func = v;

if (!checklast.func.includes(MARKER) || !verify.func.includes(MARKER)) {
  console.error("FATAL: post-check failed, marker missing after patch");
  process.exit(1);
}
if (/ingestUpsertFailed:'/.test(checklast.func) || /ingestUpsertFailed:'/.test(verify.func)) {
  console.error("FATAL: post-check failed, dynamic key still present");
  process.exit(1);
}

fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4));
console.log("patched " + CHECKLAST_ID + " + " + VERIFY_ID + " ([oaq3-fix]).");
console.log("Deploy: docker compose -p kuloko restart node-red");

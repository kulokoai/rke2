#!/usr/bin/env node
/**
 * Skip blank/empty ingest files without treating them as failures.
 *
 * After Docling + OCR, PDF split pages with no extractable text are moved to
 * processed/ and release the in-flight lock — they do not land in failed/.
 *
 * MUST run after patch-flows-chunk-headings.cjs (which also rewrites the
 * extract+chunk node).
 *
 * Idempotent via [ingest-skip-empty] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const TAB = "46cb20a269d8ac49";
const MARKER = "[ingest-skip-empty]";

const EXTRACT_CHUNK_NODE_ID = "0ef066d25335f7f2";
const ROUTE_NODE_ID = "eee100routeingestfail";
const SKIP_NODE_ID = "eee100skipempty";
const FAILED_PREP_ID = "eee101prepfailed";
const MV_EXEC_ID = "eee002mvexec";
const CB_SET_INDEXED_ID = "cb_set_indexed";

const EMPTY_BRANCH_OLD =
  'if (!text.trim()) {\n' +
  '    if (twoPass && attempt !== "ocr") {\n' +
  '        return routeOcrRetry("no text on fast pass");\n' +
  "    }\n" +
  '    node.warn("No md_content/text for file: " + filename);\n' +
  "    return [null, null, msg];\n" +
  "}";

const EMPTY_BRANCH_NEW =
  'if (!text.trim()) {\n' +
  '    if (twoPass && attempt !== "ocr") {\n' +
  '        return routeOcrRetry("no text on fast pass");\n' +
  "    }\n" +
  "    // " +
  MARKER +
  " blank pages are not ingestion failures\n" +
  '    node.warn("' +
  MARKER +
  ' no extractable text: " + filename);\n' +
  "    msg._ingestSkipEmpty = true;\n" +
  "    return [null, null, msg];\n" +
  "}";

const ROUTE_FUNC =
  "// " +
  MARKER +
  " route empty pages away from failed/\n" +
  "if (msg._ingestSkipEmpty) {\n" +
  "  return [msg, null];\n" +
  "}\n" +
  "return [null, msg];";

const SKIP_FUNC =
  "function releaseIngestInflight(filepath, dedupePrefix) {\n" +
  "  if (!filepath) return;\n" +
  "  const active = flow.get('ingestInflightActive') || {};\n" +
  "  if (active[filepath]) {\n" +
  "    delete active[filepath];\n" +
  "    flow.set('ingestInflightActive', active);\n" +
  "  }\n" +
  "  const seen = flow.get('ingestDedupeSeen') || {};\n" +
  "  const dedupeKey = dedupePrefix ? (dedupePrefix + ':' + filepath) : filepath;\n" +
  "  if (seen[dedupeKey]) {\n" +
  "    delete seen[dedupeKey];\n" +
  "    flow.set('ingestDedupeSeen', seen);\n" +
  "  }\n" +
  "}\n\n" +
  "let src = msg.filepath;\n" +
  "if (!src && msg.filename) src = msg.filename;\n" +
  "if (!src && msg.source_file) src = `/mnt/data/shared/rag-files/pending/${msg.source_file}`;\n\n" +
  "releaseIngestInflight(msg._ingestInflightPath || src, msg._ingestDedupePrefix || 'general');\n\n" +
  "if (!src) {\n" +
  "  node.warn('" +
  MARKER +
  " missing filepath');\n" +
  "  return null;\n" +
  "}\n\n" +
  "const base = src.split('/').pop();\n" +
  "const processedDir = '/mnt/data/shared/rag-files/processed';\n" +
  "const dst = msg.processed || `${processedDir}/${base}`;\n" +
  "const cmd = `mkdir -p \"${processedDir}\" && mv \"${src}\" \"${dst}\" 2>/dev/null || true`;\n" +
  "msg.payload = `'${cmd.replace(/'/g, \"'\\\\''\")}'`;\n" +
  "msg.filepath = src;\n" +
  "msg.processed = dst;\n" +
  "msg._ingestSkipEmpty = true;\n" +
  "node.warn('" +
  MARKER +
  " no text — moved ' + base + ' to processed/');\n" +
  "node.status({ fill: 'grey', shape: 'ring', text: 'empty ' + base });\n" +
  "return msg;";

const MOVED_MSG_GUARD =
  "\nif (msg._ingestSkipEmpty) {\n" +
  "  msg.payload = `SKIPPED EMPTY: ${name} -> processed/`;\n" +
  "  return msg;\n" +
  "}\n";

const CB_INDEXED_GUARD =
  "// " +
  MARKER +
  " do not mark blank pages as indexed in the UI\n" +
  "if (msg._ingestSkipEmpty) {\n" +
  "  return null;\n" +
  "}\n\n";

function findNode(flows, id) {
  return flows.find((n) => n.id === id);
}

function upsertFunctionNode(flows, spec) {
  let node = findNode(flows, spec.id);
  if (!node) {
    node = {
      id: spec.id,
      type: "function",
      z: TAB,
      name: spec.name,
      outputs: spec.outputs,
      timeout: 0,
      noerr: 0,
      initialize: "",
      finalize: "",
      libs: [],
      x: spec.x,
      y: spec.y,
      wires: spec.wires,
      func: spec.func,
    };
    flows.push(node);
    return true;
  }

  let changed = false;
  for (const key of ["func", "name", "outputs", "x", "y"]) {
    if (node[key] !== spec[key]) {
      node[key] = spec[key];
      changed = true;
    }
  }
  if (JSON.stringify(node.wires || []) !== JSON.stringify(spec.wires)) {
    node.wires = spec.wires;
    changed = true;
  }
  return changed;
}

function patchExtractFunc(func) {
  if (!func || func.includes(MARKER)) {
    return func;
  }
  if (func.includes(EMPTY_BRANCH_OLD)) {
    return func.replace(EMPTY_BRANCH_OLD, EMPTY_BRANCH_NEW);
  }
  return null;
}

function patchMovedMsgFunc(func) {
  if (!func || func.includes(MARKER)) {
    return func;
  }
  const marker = "msg.payload = `MOVED: ${name} -> processed/`;";
  if (!func.includes(marker)) {
    return null;
  }
  return func.replace(marker, MOVED_MSG_GUARD + marker);
}

function patchCbIndexedFunc(func) {
  if (!func || func.includes(MARKER)) {
    return func;
  }
  return CB_INDEXED_GUARD + func;
}

function main() {
  if (!fs.existsSync(FLOWS_PATH)) {
    console.error("patch-flows-ingest-skip-empty: missing", FLOWS_PATH);
    process.exit(1);
  }

  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  const extract = findNode(flows, EXTRACT_CHUNK_NODE_ID);
  if (!extract) {
    console.error("patch-flows-ingest-skip-empty: extract node not found");
    process.exit(1);
  }

  const patchedExtract = patchExtractFunc(extract.func);
  if (patchedExtract) {
    extract.func = patchedExtract;
    changed += 1;
    console.log("  updated extract+chunk empty-page branch");
  }

  const wantExtractWire = [[ROUTE_NODE_ID]];
  if (JSON.stringify(extract.wires?.[2] || []) !== JSON.stringify(wantExtractWire[0])) {
    extract.wires = extract.wires || [[], [], []];
    extract.wires[2] = wantExtractWire[0];
    changed += 1;
    console.log("  rewire extract output 3 -> route empty/fail");
  }

  if (
    upsertFunctionNode(flows, {
      id: ROUTE_NODE_ID,
      name: "route empty vs fail",
      func: ROUTE_FUNC,
      outputs: 2,
      x: 930,
      y: 320,
      wires: [[SKIP_NODE_ID], [FAILED_PREP_ID]],
    })
  ) {
    changed += 1;
    console.log("  upserted", ROUTE_NODE_ID);
  }

  if (
    upsertFunctionNode(flows, {
      id: SKIP_NODE_ID,
      name: "skip empty: mv to processed",
      func: SKIP_FUNC,
      outputs: 1,
      x: 1120,
      y: 300,
      wires: [[MV_EXEC_ID]],
    })
  ) {
    changed += 1;
    console.log("  upserted", SKIP_NODE_ID);
  }

  const movedMsg = findNode(flows, "eee005movedmsg");
  if (movedMsg) {
    const patchedMoved = patchMovedMsgFunc(movedMsg.func);
    if (patchedMoved) {
      movedMsg.func = patchedMoved;
      changed += 1;
      console.log("  updated eee005movedmsg skip label");
    }
  }

  const cbIndexed = findNode(flows, CB_SET_INDEXED_ID);
  if (cbIndexed) {
    const patchedCb = patchCbIndexedFunc(cbIndexed.func);
    if (patchedCb) {
      cbIndexed.func = patchedCb;
      changed += 1;
      console.log("  updated cb_set_indexed skip guard");
    }
  }

  if (changed === 0) {
    console.log("patch-flows-ingest-skip-empty: already patched, no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-ingest-skip-empty: updated ragtiny.json (${changed} change(s))`);
}

main();

#!/usr/bin/env node
/**
 * Parent-aware ingestion callbacks for split PDFs and cumulative chunk counts.
 *
 * - cb_set_* bridges read meta/*.json for parentDisplayName + documentId
 * - cb_set_queued resets per-parent chunk accumulator
 * - cb_set_indexed sends cumulative chunkCount to the BFF
 *
 * MUST run after patch-flows-document-tracking.cjs and patch-flows-split-meta.cjs.
 * Idempotent via callbackDisplayName helper.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const META_HELPER =
  "\n" +
  "function readIngestMeta(filename) {\n" +
  "  if (!filename) return null;\n" +
  "  try {\n" +
  "    const metaPath = '/mnt/data/shared/rag-files/meta/' + filename + '.json';\n" +
  "    if (!fs.existsSync(metaPath)) return null;\n" +
  "    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));\n" +
  "  } catch (e) {\n" +
  "    return null;\n" +
  "  }\n" +
  "}\n" +
  "function callbackDisplayName(msg) {\n" +
  "  const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
  "  const meta = readIngestMeta(fileName);\n" +
  "  if (meta && meta.parentDisplayName) return meta.parentDisplayName;\n" +
  "  return fileName;\n" +
  "}\n" +
  "function callbackDocumentId(msg, fileName) {\n" +
  "  const fromMsg = (msg.document_id || '').toString().trim();\n" +
  "  if (fromMsg) return fromMsg;\n" +
  "  const meta = readIngestMeta(fileName || (msg.source_file || ''));\n" +
  "  return meta && meta.documentId ? String(meta.documentId).trim() : '';\n" +
  "}\n" +
  "function resetParentChunkAccumulator(docId) {\n" +
  "  if (!docId) return;\n" +
  "  flow.set('ingestParentChunks:' + docId, 0);\n" +
  "  flow.set('ingestParentPagesDone:' + docId, 0);\n" +
  "}\n" +
  "function cumulativeChunkCount(docId, pageChunks) {\n" +
  "  const n = Number(pageChunks) || 0;\n" +
  "  if (!docId || n <= 0) return Math.max(1, n);\n" +
  "  const key = 'ingestParentChunks:' + docId;\n" +
  "  const total = (Number(flow.get(key)) || 0) + n;\n" +
  "  flow.set(key, total);\n" +
  "  return total;\n" +
  "}\n" +
  "function parentSplitPageCount(meta) {\n" +
  "  const n = meta && meta.splitPageCount != null ? Number(meta.splitPageCount) : 0;\n" +
  "  return Number.isFinite(n) && n > 1 ? Math.floor(n) : 0;\n" +
  "}\n" +
  "function countSplitPagesOnDisk(parentDisplayName) {\n" +
  "  if (!parentDisplayName) return 0;\n" +
  "  try {\n" +
  "    const stem = parentDisplayName.replace(/\\.pdf$/i, '');\n" +
  "    const prefix = stem + '-page-';\n" +
  "    let total = 0;\n" +
  "    for (const dir of ['/mnt/data/shared/rag-files/pending', '/mnt/data/shared/rag-files/processed']) {\n" +
  "      if (!fs.existsSync(dir)) continue;\n" +
  "      for (const name of fs.readdirSync(dir)) {\n" +
  "        if (name.startsWith(prefix) && name.toLowerCase().endsWith('.pdf')) total++;\n" +
  "      }\n" +
  "    }\n" +
  "    return total;\n" +
  "  } catch (e) {\n" +
  "    return 0;\n" +
  "  }\n" +
  "}\n" +
  "function splitTotalForPage(fileName, meta) {\n" +
  "  const fromMeta = parentSplitPageCount(meta);\n" +
  "  if (fromMeta) return fromMeta;\n" +
  "  if (!fileName || !/-page-\\d+\\.pdf$/i.test(fileName)) return 0;\n" +
  "  const parentDisplay = (meta && meta.parentDisplayName) || fileName.replace(/-page-\\d+\\.pdf$/i, '.pdf');\n" +
  "  const total = countSplitPagesOnDisk(parentDisplay);\n" +
  "  return total > 1 ? total : 0;\n" +
  "}\n" +
  "function incrementParentPagesDone(docId) {\n" +
  "  if (!docId) return 1;\n" +
  "  const key = 'ingestParentPagesDone:' + docId;\n" +
  "  const done = (Number(flow.get(key)) || 0) + 1;\n" +
  "  flow.set(key, done);\n" +
  "  return done;\n" +
  "}\n" +
  "function indexedStageForParent(docId, fileName) {\n" +
  "  const meta = readIngestMeta(fileName);\n" +
  "  const splitTotal = splitTotalForPage(fileName, meta);\n" +
  "  if (!splitTotal) return 'indexed';\n" +
  "  const pagesDone = incrementParentPagesDone(docId);\n" +
  "  return pagesDone >= splitTotal ? 'indexed' : 'embedding';\n" +
  "}\n";

const DOC_ID_OLD =
  "// [document-tracking] pass SQLite document id when available\n" +
  "{\n" +
  "  const docId = (msg.document_id || '').toString().trim();\n" +
  "  if (docId) msg.callback.documentId = docId;\n" +
  "}";

const DOC_ID_NEW =
  "// [document-tracking] pass SQLite document id when available\n" +
  "{\n" +
  "  const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
  "  const docId = callbackDocumentId(msg, fileName);\n" +
  "  if (docId) msg.callback.documentId = docId;\n" +
  "}";

const BRIDGE_REPLACEMENTS = [
  {
    id: "cb_set_queued",
    old:
      "const displayName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!displayName) { node.warn('cb_set_queued: no filename/source_file on msg'); return null; }\n" +
      "msg.callback = {\n" +
      "  stage: 'queued',\n" +
      "  displayName,\n" +
      "  triggeredBy: 'poller'\n" +
      "};",
    insertBeforeCallback:
      "const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!fileName) { node.warn('cb_set_queued: no filename/source_file on msg'); return null; }\n" +
      "const docId = callbackDocumentId(msg, fileName);\n" +
      "resetParentChunkAccumulator(docId);\n" +
      "msg.callback = {\n" +
      "  stage: 'queued',\n" +
      "  displayName: callbackDisplayName(msg) || fileName,\n" +
      "  triggeredBy: 'poller'\n" +
      "};"
  },
  {
    id: "cb_set_extracting",
    old:
      "const displayName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!displayName) { node.warn('cb_set_extracting: no filename/source_file on msg'); return null; }\n" +
      "msg.callback = {\n" +
      "  stage: 'extracting',\n" +
      "  displayName,\n" +
      "  triggeredBy: 'node-red'\n" +
      "};",
    insertBeforeCallback:
      "const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!fileName) { node.warn('cb_set_extracting: no filename/source_file on msg'); return null; }\n" +
      "msg.callback = {\n" +
      "  stage: 'extracting',\n" +
      "  displayName: callbackDisplayName(msg) || fileName,\n" +
      "  triggeredBy: 'node-red'\n" +
      "};"
  },
  {
    id: "cb_set_embedding",
    old:
      "const displayName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!displayName) { node.warn('cb_set_embedding: no filename/source_file on msg'); return null; }\n" +
      "msg.callback = {\n" +
      "  stage: 'embedding',\n" +
      "  displayName,\n" +
      "  triggeredBy: 'node-red'\n" +
      "};",
    insertBeforeCallback:
      "const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!fileName) { node.warn('cb_set_embedding: no filename/source_file on msg'); return null; }\n" +
      "msg.callback = {\n" +
      "  stage: 'embedding',\n" +
      "  displayName: callbackDisplayName(msg) || fileName,\n" +
      "  triggeredBy: 'node-red'\n" +
      "};"
  },
  {
    id: "cb_set_failed",
    old:
      "const displayName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!displayName) { node.warn('cb_set_failed: no filename/source_file on msg'); return null; }\n" +
      "msg.callback = {\n" +
      "  stage: 'failed',\n" +
      "  displayName,\n" +
      "  triggeredBy: 'node-red'\n" +
      "  , errorStage: \"pipeline\"\n" +
      "  , errorMessage: (msg.error && msg.error.message) || (typeof msg.payload === 'string' ? msg.payload : null) || 'Unspecified failure in Node-RED ingestion pipeline'\n" +
      "};",
    insertBeforeCallback:
      "const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
      "if (!fileName) { node.warn('cb_set_failed: no filename/source_file on msg'); return null; }\n" +
      "msg.callback = {\n" +
      "  stage: 'failed',\n" +
      "  displayName: callbackDisplayName(msg) || fileName,\n" +
      "  triggeredBy: 'node-red'\n" +
      "  , errorStage: \"pipeline\"\n" +
      "  , errorMessage: (msg.error && msg.error.message) || (typeof msg.payload === 'string' ? msg.payload : null) || 'Unspecified failure in Node-RED ingestion pipeline'\n" +
      "};"
  }
];

const INDEXED_OLD =
  "const displayName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
  "if (!displayName) { node.warn('cb_set_indexed: no filename/source_file on msg'); return null; }\n" +
  "msg.callback = {\n" +
  "  stage: 'indexed',\n" +
  "  displayName,\n" +
  "  triggeredBy: 'node-red'\n" +
  "  , chunkCount: (msg.parts && typeof msg.parts.count === 'number') ? msg.parts.count : (msg.totalChunks || 1)\n" +
  "};";

const INDEXED_NEW =
  "const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
  "if (!fileName) { node.warn('cb_set_indexed: no filename/source_file on msg'); return null; }\n" +
  "const docId = callbackDocumentId(msg, fileName);\n" +
  "const pageChunks = (msg.parts && typeof msg.parts.count === 'number') ? msg.parts.count : (msg.totalChunks || 1);\n" +
  "const totalChunks = cumulativeChunkCount(docId, pageChunks);\n" +
  "const stage = indexedStageForParent(docId, fileName);\n" +
  "msg.callback = {\n" +
  "  stage,\n" +
  "  displayName: callbackDisplayName(msg) || fileName,\n" +
  "  triggeredBy: 'node-red',\n" +
  "  chunkCount: totalChunks\n" +
  "};";

function ensureFsLib(node) {
  if (!node.libs) node.libs = [];
  if (!node.libs.some((l) => l.var === "fs")) {
    node.libs.push({ var: "fs", module: "fs" });
    return true;
  }
  return false;
}

function patchBridge(node, oldBlock, newBlock) {
  if (!node || !node.func || node.func.includes("function callbackDisplayName")) return false;
  if (!node.func.includes(oldBlock)) return false;

  let func = META_HELPER + node.func;
  func = func.replace(oldBlock, newBlock);
  if (func.includes(DOC_ID_OLD)) {
    func = func.replace(DOC_ID_OLD, DOC_ID_NEW);
  }
  node.func = func;
  ensureFsLib(node);
  return true;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const spec of BRIDGE_REPLACEMENTS) {
    const node = flows.find((n) => n.id === spec.id);
    if (patchBridge(node, spec.old, spec.insertBeforeCallback)) {
      changed++;
      console.log("  updated", spec.id);
    }
  }

  const indexed = flows.find((n) => n.id === "cb_set_indexed");
  if (indexed && patchBridge(indexed, INDEXED_OLD, INDEXED_NEW)) {
    changed++;
    console.log("  updated cb_set_indexed");
  }

  if (changed === 0) {
    console.log("patch-flows-callback-parent: already patched, no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-callback-parent: updated ragtiny.json (${changed} change(s))`);
}

main();

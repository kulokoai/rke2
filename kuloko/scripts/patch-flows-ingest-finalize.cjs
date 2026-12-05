#!/usr/bin/env node
/**
 * Fix ingest finalize after batched embed/Qdrant upsert:
 * - Track upserted chunk indices per pending filepath (flow context)
 * - Finalize every complete file in a batch (mv processed/, release in-flight lock)
 * - Fix embed accumulator timer using last msg snapshot (not stale closure)
 *
 * Run after patch-flows-ingest-integrity.cjs (deploy.sh).
 * Idempotent via [ingest-finalize] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[ingest-finalize]";
const CHECKLAST_ID = "eee001checklast";
const VERIFY_ID = "aaa005bverifyupsert";
const ACCUM_IDS = ["aaa001embedbatch", "code010embedbatch"];

const FINALIZE_FUNC = `function releaseIngestInflight(filepath, dedupePrefix) {
  if (!filepath) return;
  const active = flow.get('ingestInflightActive') || {};
  if (active[filepath]) {
    delete active[filepath];
    flow.set('ingestInflightActive', active);
  }
  const seen = flow.get('ingestDedupeSeen') || {};
  const dedupeKey = dedupePrefix ? (dedupePrefix + ':' + filepath) : filepath;
  if (seen[dedupeKey]) {
    delete seen[dedupeKey];
    flow.set('ingestDedupeSeen', seen);
  }
}

function shellQuoteCmd(cmd) {
  return "'" + cmd.replace(/'/g, "'\\\\''") + "'";
}

function buildMoveMsg(base, meta, failed) {
  const out = RED.util.cloneMessage(base);
  const src = meta.filepath;
  const dst = meta.processed;
  out.filepath = src;
  out.processed = dst;
  out.source_file = meta.source_file || out.source_file;
  out.filename = meta.source_file || (src ? src.split('/').pop() : out.filename);
  out.parts = meta.parts;
  out.document_id = meta.document_id || out.document_id;
  out._ingestInflightPath = meta.inflightPath || src;
  out._ingestDedupePrefix = meta.dedupePrefix || 'general';

  if (!src || !dst) {
    node.warn('[ingest-finalize] mv skipped: missing filepath/processed for ' + (meta.source_file || '?'));
    return null;
  }

  const upsertFailKey = 'ingestUpsertFailed:' + (meta.inflightPath || src);
  const baseName = src.split('/').pop();

  if (failed || flow.get(upsertFailKey)) {
    flow.set(upsertFailKey, null);
    node.warn('[ingest-finalize] upsert failures — moving to failed/: ' + baseName);
    const failedDir = '/mnt/data/shared/rag-files/failed';
    const failDst = failedDir + '/' + baseName;
    const failCmd = 'mkdir -p "' + failedDir + '" && mv "' + src + '" "' + failDst + '" 2>/dev/null || true';
    out.payload = shellQuoteCmd(failCmd);
    node.status({ fill: 'red', shape: 'ring', text: 'failed ' + baseName });
    return out;
  }

  const processedDir = '/mnt/data/shared/rag-files/processed';
  const cmd = 'mkdir -p "' + processedDir + '" && mv "' + src + '" "' + dst + '" 2>/dev/null || true';
  out.payload = shellQuoteCmd(cmd);
  node.status({ fill: 'yellow', shape: 'ring', text: 'moving ' + baseName });
  return out;
}

function chunkComplete(rec) {
  if (!rec || !rec.count) return false;
  let seen = 0;
  for (let i = 0; i < rec.count; i++) {
    if (rec.indices[i]) seen++;
  }
  return seen >= rec.count;
}

// [ingest-finalize] batch-aware finalize: one upsert may complete multiple files.
if (msg._upsertVerified !== true) {
  return null;
}

const items = msg._batchItemsMeta || [];
const metaItems = items.length
  ? items
  : (msg.filepath && msg.parts
      ? [{
          parts: msg.parts,
          filepath: msg.filepath,
          processed: msg.processed,
          source_file: msg.source_file,
          document_id: msg.document_id
        }]
      : []);

if (!metaItems.length) {
  return null;
}

const upserted = flow.get('ingestUpsertedChunks') || {};

for (const meta of metaItems) {
  const fp = meta.filepath;
  if (!fp || !meta.parts || typeof meta.parts.index !== 'number' || typeof meta.parts.count !== 'number') {
    continue;
  }
  if (!upserted[fp]) {
    upserted[fp] = {
      indices: {},
      count: meta.parts.count,
      filepath: fp,
      processed: meta.processed,
      source_file: meta.source_file,
      document_id: meta.document_id,
      inflightPath: msg._ingestInflightPath || fp,
      dedupePrefix: msg._ingestDedupePrefix || 'general'
    };
  }
  upserted[fp].indices[meta.parts.index] = true;
  if (meta.processed) upserted[fp].processed = meta.processed;
  if (meta.document_id) upserted[fp].document_id = meta.document_id;
}

flow.set('ingestUpsertedChunks', upserted);

const moveMsgs = [];
for (const fp of Object.keys(upserted)) {
  const rec = upserted[fp];
  if (!chunkComplete(rec)) continue;
  delete upserted[fp];
  releaseIngestInflight(rec.inflightPath || fp, rec.dedupePrefix || 'general');
  const failKey = 'ingestUpsertFailed:' + (rec.inflightPath || fp);
  const mv = buildMoveMsg(msg, rec, !!flow.get(failKey));
  if (mv) moveMsgs.push(mv);
}
flow.set('ingestUpsertedChunks', upserted);

if (!moveMsgs.length) return null;
if (moveMsgs.length === 1) return moveMsgs[0];
return moveMsgs;`;

const VERIFY_APPEND = `
// [ingest-finalize] mark batch upsert outcome for finalize tracker
msg._upsertVerified = false;
if (msg.error) {
  // failure paths below already set ingestUpsertFailed
} else {
  const status = Number(msg.statusCode) || 200;
  const body = msg.payload;
  if (status < 400 && !(body && typeof body === 'object' && body.status === 'error')) {
    msg._upsertVerified = true;
  }
}
if (!msg._upsertVerified) {
  const fps = new Set();
  if (msg.filepath) fps.add(msg._ingestInflightPath || msg.filepath);
  for (const it of (msg._batchItemsMeta || [])) {
    if (it.filepath) fps.add(it.filepath);
  }
  for (const fp of fps) flow.set('ingestUpsertFailed:' + fp, true);
}`;

const ACCUM_FLUSH_MSG_PATCH = {
  anchor: "function flushBatch(batch) {\n  if (!batch || !batch.length) return null;\n  const out = RED.util.cloneMessage(msg);",
  replacement:
    "function flushBatch(batch) {\n  if (!batch || !batch.length) return null;\n  const baseMsg = context.get('flushMsg') || msg;\n  const out = RED.util.cloneMessage(baseMsg);"
};

const ACCUM_STORE_MSG_PATCH = {
  anchor: "let buf = context.get(\"buf\") || [];\nbuf.push(item);\ncontext.set(\"buf\", buf);",
  replacement:
    "context.set('flushMsg', msg);\nlet buf = context.get(\"buf\") || [];\nbuf.push(item);\ncontext.set(\"buf\", buf);"
};

function patchChecklast(node) {
  if (!node || node.func.includes(MARKER)) return false;
  node.func = FINALIZE_FUNC;
  node.name = "finalize ingest (batch-aware)";
  return true;
}

function patchVerify(node) {
  if (!node || node.func.includes("[ingest-finalize] mark batch upsert outcome")) return false;
  const anchor = "// [token-emit-on-embed] ingest tokens emitted after embed batch\nreturn msg;";
  if (node.func.includes(anchor)) {
    node.func = node.func.replace(
      anchor,
      "// [token-emit-on-embed] ingest tokens emitted after embed batch" + VERIFY_APPEND + "\nreturn msg;"
    );
    return true;
  }
  if (node.func.includes("_upsertVerified")) return false;
  node.func = node.func.replace(/\nreturn msg;\s*$/, VERIFY_APPEND + "\nreturn msg;");
  return true;
}

function patchAccum(node) {
  if (!node || !node.func || node.func.includes(MARKER)) return false;
  let changed = false;
  if (node.func.includes(ACCUM_FLUSH_MSG_PATCH.anchor)) {
    node.func = node.func.replace(ACCUM_FLUSH_MSG_PATCH.anchor, ACCUM_FLUSH_MSG_PATCH.replacement);
    changed = true;
  }
  if (node.func.includes(ACCUM_STORE_MSG_PATCH.anchor)) {
    node.func = node.func.replace(ACCUM_STORE_MSG_PATCH.anchor, ACCUM_STORE_MSG_PATCH.replacement);
    changed = true;
  }
  if (changed && !node.func.includes(MARKER)) {
    node.func = "// " + MARKER + "\n" + node.func;
  }
  return changed;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const byId = new Map(flows.filter((n) => n && n.id).map((n) => [n.id, n]));
  let changed = 0;

  if (patchChecklast(byId.get(CHECKLAST_ID))) {
    changed++;
    console.log("  - eee001checklast: batch-aware chunk finalize");
  }

  if (patchVerify(byId.get(VERIFY_ID))) {
    changed++;
    console.log("  - aaa005bverifyupsert: batch upsert verified flag");
  }

  for (const id of ACCUM_IDS) {
    if (patchAccum(byId.get(id))) {
      changed++;
      console.log(`  - ${id}: embed batch flushMsg fix`);
    }
  }

  if (changed === 0) {
    console.log("[patch-flows-ingest-finalize] already applied or anchors missing");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log(`[patch-flows-ingest-finalize] OK (${changed} change(s))`);
}

main();

#!/usr/bin/env node
/**
 * Ingest throughput: upload-triggered poll, batch Ollama /api/embed, batch Qdrant upserts.
 *
 * Uses function-node accumulators (not batch nodes) so per-chunk metadata
 * (parts, filepath, source_file) survives batching for file-move logic.
 *
 * Idempotent — safe to run from deploy.sh before seeding the ConfigMap.
 *
 * Env (defaults — must match auto/16-node-red.yaml):
 *   INGEST_EMBED_BATCH=64
 *   INGEST_EMBED_BATCH_INTERVAL_SEC=0.5
 *   INGEST_MAX_INFLIGHT=160
 *   INGEST_MAX_FILES_PER_POLL=400
 *   INGEST_DEDUPE_TTL_SEC=300
 *
 * Backpressure: caps concurrent in-flight files and files started per poll cycle
 * so large pending/ backlogs can drain without OOM (drop-and-forget imports).
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const TAB = "46cb20a269d8ac49";
const POLL_EXEC_GENERAL_ID = "8a840bf55d70b167";
const POLL_EXEC_CODE_ID = "code002ls";
/** BusyBox find (Alpine node-red image) — no -printf; sed strips paths. */
const POLL_LIST_GENERAL_CMD =
  "find /mnt/data/shared/rag-files/pending -maxdepth 1 -type f 2>/dev/null | sed 's|.*/||'";
const POLL_LIST_CODE_CMD =
  "find /mnt/data/shared/rag-files/pending-code -maxdepth 1 -type f 2>/dev/null | sed 's|.*/||'";

const EMBED_BATCH = process.env.INGEST_EMBED_BATCH || "96";
const EMBED_BATCH_INTERVAL = process.env.INGEST_EMBED_BATCH_INTERVAL_SEC || "0.5";
const MAX_INFLIGHT = process.env.INGEST_MAX_INFLIGHT || "160";
const MAX_FILES_PER_POLL = process.env.INGEST_MAX_FILES_PER_POLL || "400";
const DEDUPE_TTL_SEC = process.env.INGEST_DEDUPE_TTL_SEC || "300";

const ACCUM_GENERAL_ID = "aaa001embedbatch";
const ACCUM_CODE_ID = "code010embedbatch";
const KICK_POLL_ID = "ingest001kickpoll";

const ACCUM_FUNC = `const BATCH = parseInt((env.get("INGEST_EMBED_BATCH") || "${EMBED_BATCH}").toString(), 10);
const FLUSH_MS = Math.max(0, Math.round(parseFloat((env.get("INGEST_EMBED_BATCH_INTERVAL_SEC") || "${EMBED_BATCH_INTERVAL}").toString()) * 1000));
const EMBED_MAX_CHARS = parseInt((env.get("INGEST_EMBED_MAX_CHARS") || "6000").toString(), 10) || 6000;
const embedModel = (env.get("OLLAMA_EMBED_MODEL") || "nomic-embed-text:137m-v1.5-fp16").toString();

function extractChunk(payload) {
  const chunk_text = ((payload && typeof payload === "object" && payload.t) ? payload.t : payload || "").toString();
  let chunk_type = (payload && typeof payload === "object" && payload.full) ? "full" : "fragment";
  if (payload && typeof payload === "object" && payload.type) chunk_type = payload.type;
  let text = chunk_text;
  if (text.length > EMBED_MAX_CHARS) {
    node.warn("Embedding input truncated: " + text.length + " -> " + EMBED_MAX_CHARS);
    text = text.slice(0, EMBED_MAX_CHARS);
  }
  return { chunk_text: text, chunk_type };
}

function flushBatch(batch) {
  if (!batch || !batch.length) return null;
  const out = RED.util.cloneMessage(msg);
  out._batchItemsMeta = batch;
  out.payload = { model: embedModel, input: batch.map((b) => b.chunk_text) };
  node.status({ fill: "green", shape: "dot", text: "batch " + batch.length });
  return out;
}

const ex = extractChunk(msg.payload);
const item = {
  chunk_text: ex.chunk_text,
  chunk_type: ex.chunk_type,
  source_file: msg.source_file,
  parts: msg.parts,
  filepath: msg.filepath,
  processed: msg.processed
};

let buf = context.get("buf") || [];
buf.push(item);
context.set("buf", buf);

if (buf.length >= BATCH) {
  context.set("buf", []);
  const t = context.get("flushTimer");
  if (t) { clearTimeout(t); context.set("flushTimer", null); }
  return flushBatch(buf);
}

if (!context.get("flushTimer")) {
  const nodeRef = node;
  const timer = setTimeout(function () {
    const pending = context.get("buf") || [];
    context.set("buf", []);
    context.set("flushTimer", null);
    const out = flushBatch(pending);
    if (out) nodeRef.send(out);
  }, FLUSH_MS);
  context.set("flushTimer", timer);
}

return null;`;

const BUILD_QDRANT_GENERAL = `delete msg.headers;
let embs = msg.payload.embeddings;
const items = msg._batchItemsMeta || [];
if (!embs || !Array.isArray(embs) || embs.length === 0) {
  const single = msg.payload.embedding;
  if (single && Array.isArray(single) && items.length === 1) {
    embs = [single];
  } else {
    node.error("No embeddings: " + JSON.stringify(msg.payload).slice(0, 200));
    return null;
  }
}
const prefix = "rag-docs";
const points = [];
for (let i = 0; i < embs.length; i++) {
  const emb = embs[i];
  const meta = items[i] || items[items.length - 1];
  if (!emb || !Array.isArray(emb)) continue;
  const src = meta.source_file || msg.source_file || "unknown";
  const idx = meta.parts ? meta.parts.index : i;
  const hash = crypto.createHash("sha256").update(prefix + ":" + src + ":" + idx).digest("hex");
  const uid = hash.slice(0, 8) + "-" + hash.slice(8, 12) + "-" + hash.slice(12, 16) + "-" + hash.slice(16, 20) + "-" + hash.slice(20, 32);
  points.push({
    id: uid,
    vector: emb,
    payload: {
      text: meta.chunk_text,
      source: src,
      chunk_index: idx,
      chunk_type: meta.chunk_type || "fragment"
    }
  });
}
if (points.length === 0) return null;
msg.payload = { points };
const lastMeta = items.find((m) => m.parts && m.parts.index === m.parts.count - 1);
if (lastMeta) {
  msg.parts = lastMeta.parts;
  msg.filepath = lastMeta.filepath || msg.filepath;
  msg.processed = lastMeta.processed || msg.processed;
  msg.source_file = lastMeta.source_file || msg.source_file;
}
return msg;`;

const BUILD_QDRANT_CODE = BUILD_QDRANT_GENERAL.replace(
  'const prefix = "rag-docs";',
  'const prefix = "rag-code";'
);

const PARSE_GENERAL_LIST_FUNC = `const raw = (msg.payload || "").trim();
if (!raw) {
    node.warn("No files in pending");
    return null;
}
const pendingDir = "/mnt/data/shared/rag-files/pending";
const now = Date.now();
const maxInflight = parseInt((env.get("INGEST_MAX_INFLIGHT") || "${MAX_INFLIGHT}").toString(), 10);
const inflightMs = 25 * 60 * 1000;
let active = flow.get('ingestInflightActive') || {};
for (const k of Object.keys(active)) {
  if ((now - active[k]) > inflightMs) delete active[k];
}
flow.set('ingestInflightActive', active);
const ttlMs = parseInt((env.get("INGEST_DEDUPE_TTL_SEC") || "${DEDUPE_TTL_SEC}").toString(), 10) * 1000;
let seen = flow.get('ingestDedupeSeen') || {};
for (const k of Object.keys(seen)) {
  if ((now - seen[k]) > ttlMs) delete seen[k];
}
flow.set('ingestDedupeSeen', seen);

let files = raw.split("\\n").map((f) => f.trim()).filter((f) => f && !f.includes("/") && !f.includes(".."));
const listed = files.length;
if (listed === 0) {
  node.status({ fill: "grey", shape: "ring", text: "0 listed" });
  return null;
}
const maxPerPoll = parseInt((env.get("INGEST_MAX_FILES_PER_POLL") || "${MAX_FILES_PER_POLL}").toString(), 10);
const scanLimit = Math.min(listed, Math.max(maxPerPoll * 8, 4800));
let offset = flow.get('ingestPollOffset') || 0;
if (offset >= listed) offset = 0;
const batch = [];
let scanned = 0;
let idx = offset;
while (batch.length < maxPerPoll && scanned < scanLimit) {
  const f = files[idx % listed];
  idx += 1;
  scanned += 1;
  const fp = pendingDir + "/" + f;
  if (!fs.existsSync(fp)) continue;
  if (active[fp]) continue;
  if (seen["general:" + fp]) continue;
  batch.push(f);
}
flow.set('ingestPollOffset', idx % listed);
if (!batch.length) {
  node.status({ fill: "grey", shape: "ring", text: "0 eligible" });
  return null;
}
node.warn(\`[ingest] poll \${batch.length} started (\${listed} listed, scanned \${scanned})\`);
msg.files = batch;
node.status({ fill: "blue", shape: "dot", text: batch.length + " file(s)" });
msg.payload = batch;
return msg;`;

const PARSE_CODE_LIST_FUNC = `const raw = (msg.payload || "").trim();
if (!raw) { node.warn("No files in pending-code"); return null; }
const pendingDir = "/mnt/data/shared/rag-files/pending-code";
const now = Date.now();
const maxInflight = parseInt((env.get("INGEST_MAX_INFLIGHT") || "${MAX_INFLIGHT}").toString(), 10);
const inflightMs = 25 * 60 * 1000;
let active = flow.get('ingestInflightActive') || {};
for (const k of Object.keys(active)) {
  if ((now - active[k]) > inflightMs) delete active[k];
}
flow.set('ingestInflightActive', active);
const ttlMs = parseInt((env.get("INGEST_DEDUPE_TTL_SEC") || "${DEDUPE_TTL_SEC}").toString(), 10) * 1000;
let seen = flow.get('ingestDedupeSeen') || {};
for (const k of Object.keys(seen)) {
  if ((now - seen[k]) > ttlMs) delete seen[k];
}
flow.set('ingestDedupeSeen', seen);

let files = raw.split("\\n").map((f) => f.trim()).filter((f) => f && !f.includes("/") && !f.includes(".."));
const listed = files.length;
if (listed === 0) return null;
const maxPerPoll = parseInt((env.get("INGEST_MAX_FILES_PER_POLL") || "${MAX_FILES_PER_POLL}").toString(), 10);
const scanLimit = Math.min(listed, Math.max(maxPerPoll * 8, 4800));
let offset = flow.get('codeIngestPollOffset') || 0;
if (offset >= listed) offset = 0;
const batch = [];
let scanned = 0;
let idx = offset;
while (batch.length < maxPerPoll && scanned < scanLimit) {
  const f = files[idx % listed];
  idx += 1;
  scanned += 1;
  const fp = pendingDir + "/" + f;
  if (!fs.existsSync(fp)) continue;
  if (active[fp]) continue;
  if (seen["code:" + fp]) continue;
  batch.push(f);
}
flow.set('codeIngestPollOffset', idx % listed);
if (!batch.length) return null;
node.warn(\`[code-ingest] poll \${batch.length} started (\${listed} listed, scanned \${scanned})\`);
msg.files = batch;
node.status({ fill: "green", shape: "dot", text: batch.length + " code file(s)" });
msg.payload = batch;
return msg;`;

const RELEASE_INFLIGHT_SNIPPET = `function releaseIngestInflight(filepath, dedupePrefix) {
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
}`;

const VALIDATE_GENERAL_DEDUPE_FUNC = `const filename = (msg.payload || '').toString().trim();
if (!filename || filename.includes('/') || filename.includes('..')) {
    node.warn('[ingest] skip invalid pending filename: ' + JSON.stringify(msg.payload));
    return null;
}
msg.filename = filename;
msg.filepath = \`/mnt/data/shared/rag-files/pending/\${filename}\`;
msg.processed = \`/mnt/data/shared/rag-files/processed/\${filename}\`;

if (!fs.existsSync(msg.filepath)) {
    return null;
}

const now = Date.now();
const maxInflight = parseInt((env.get("INGEST_MAX_INFLIGHT") || "${MAX_INFLIGHT}").toString(), 10);
const inflightMs = 25 * 60 * 1000;
let active = flow.get('ingestInflightActive') || {};
for (const k of Object.keys(active)) {
  if ((now - active[k]) > inflightMs) delete active[k];
}
if (active[msg.filepath]) {
  node.warn('[ingest] skip (already in flight): ' + msg.filepath);
  flow.set('ingestInflightActive', active);
  return null;
}
if (Object.keys(active).length >= maxInflight) {
  node.status({ fill: 'yellow', shape: 'ring', text: 'backpressure ' + Object.keys(active).length + '/' + maxInflight });
  return null;
}

const ttlMs = parseInt((env.get("INGEST_DEDUPE_TTL_SEC") || "${DEDUPE_TTL_SEC}").toString(), 10) * 1000;
const dedupeKey = 'general:' + msg.filepath;
let seen = flow.get('ingestDedupeSeen') || {};
for (const k of Object.keys(seen)) {
  if ((now - seen[k]) > ttlMs) delete seen[k];
}
if (seen[dedupeKey]) {
  flow.set('ingestDedupeSeen', seen);
  return null;
}
seen[dedupeKey] = now;
flow.set('ingestDedupeSeen', seen);

active[msg.filepath] = now;
flow.set('ingestInflightActive', active);
msg._ingestInflightPath = msg.filepath;
msg._ingestDedupePrefix = 'general';

node.warn('[ingest] read file: ' + msg.filepath);
msg.payload = msg.filepath;
return msg;`;

const VALIDATE_CODE_DEDUPE_FUNC = `const filename = (msg.payload || '').toString().trim();
if (!filename || filename.includes('/') || filename.includes('..')) {
    node.warn('[code-ingest] skip invalid: ' + JSON.stringify(msg.payload));
    return null;
}
msg.filename = filename;
msg.filepath = \`/mnt/data/shared/rag-files/pending-code/\${filename}\`;
msg.processed = \`/mnt/data/shared/rag-files/processed/\${filename}\`;

if (!fs.existsSync(msg.filepath)) {
    return null;
}

const now = Date.now();
const maxInflight = parseInt((env.get("INGEST_MAX_INFLIGHT") || "${MAX_INFLIGHT}").toString(), 10);
const inflightMs = 25 * 60 * 1000;
let active = flow.get('ingestInflightActive') || {};
for (const k of Object.keys(active)) {
  if ((now - active[k]) > inflightMs) delete active[k];
}
if (active[msg.filepath]) {
  node.warn('[code-ingest] skip (already in flight): ' + msg.filepath);
  flow.set('ingestInflightActive', active);
  return null;
}
if (Object.keys(active).length >= maxInflight) {
  node.status({ fill: 'yellow', shape: 'ring', text: 'backpressure ' + Object.keys(active).length + '/' + maxInflight });
  return null;
}

const ttlMs = parseInt((env.get("INGEST_DEDUPE_TTL_SEC") || "${DEDUPE_TTL_SEC}").toString(), 10) * 1000;
const dedupeKey = 'code:' + msg.filepath;
let seen = flow.get('ingestDedupeSeen') || {};
for (const k of Object.keys(seen)) {
  if ((now - seen[k]) > ttlMs) delete seen[k];
}
if (seen[dedupeKey]) {
    flow.set('ingestDedupeSeen', seen);
    return null;
}
seen[dedupeKey] = now;
flow.set('ingestDedupeSeen', seen);

active[msg.filepath] = now;
flow.set('ingestInflightActive', active);
msg._ingestInflightPath = msg.filepath;
msg._ingestDedupePrefix = 'code';

node.warn('[code-ingest] read: ' + msg.filepath);
msg.payload = msg.filepath;
return msg;`;

const MV_PROCESSED_FUNC = `${RELEASE_INFLIGHT_SNIPPET}
if (!msg.parts || msg.parts.index !== msg.parts.count - 1) return null;
releaseIngestInflight(msg._ingestInflightPath || msg.filepath, msg._ingestDedupePrefix || 'general');
const src = msg.filepath;
const dst = msg.processed;
if (!src || !dst) { node.warn('mv skipped: filepath/processed not set on msg'); return null; }

// IMPORTANT: exec runs \`bash -lc <arg>\`; <arg> must be ONE string argument.
// Wrap the whole command in single quotes so bash gets it as one command string.
const processedDir = '/mnt/data/shared/rag-files/processed';
const cmd = \`mkdir -p "\${processedDir}" && mv "\${src}" "\${dst}" 2>/dev/null || true\`;
msg.payload = \`'\${cmd.replace(/'/g, "'\\\\''")}'\`;

node.status({ fill: 'yellow', shape: 'ring', text: 'moving ' + src.split('/').pop() });
return msg;`;

const MV_FAILED_FUNC = `${RELEASE_INFLIGHT_SNIPPET}
const failedDir = '/mnt/data/shared/rag-files/failed';

// Prefer the exact pending filepath, but fall back to other fields.
let src = msg.filepath;
if (!src && msg.filename) src = msg.filename;
if (!src && msg.source_file) src = \`/mnt/data/shared/rag-files/pending/\${msg.source_file}\`;

releaseIngestInflight(msg._ingestInflightPath || src, msg._ingestDedupePrefix || 'general');

// Always create the folder so you can verify failure handling is running.
if (!src) {
  msg.payload = \`'mkdir -p "\${failedDir}"'\`;
  node.warn('FAILED handler: msg.filepath/filename missing; created failed/ only');
  return msg;
}

const base = src.split('/').pop();
const dst = \`\${failedDir}/\${base}\`;

// exec runs \`bash -lc <arg>\`; wrap the whole command as one arg.
const cmd = \`mkdir -p "\${failedDir}" && mv "\${src}" "\${dst}" 2>/dev/null || true\`;
msg.payload = \`'\${cmd.replace(/'/g, "'\\\\''")}'\`;

node.warn(\`FAILED: moving \${base} -> failed/\`);
node.status({ fill: 'red', shape: 'ring', text: 'failed ' + base });
return msg;`;

function makeAccumNode(id, name, x, y, embedHttpId) {
  return {
    id,
    type: "function",
    z: TAB,
    name,
    func: ACCUM_FUNC,
    outputs: 1,
    timeout: 0,
    noerr: 0,
    initialize: "",
    finalize:
      "const t = context.get('flushTimer');\nif (t) { clearTimeout(t); context.set('flushTimer', null); }",
    libs: [],
    x,
    y,
    wires: [[embedHttpId]]
  };
}

function makeKickPollNode() {
  return {
    id: KICK_POLL_ID,
    type: "function",
    z: TAB,
    name: "kick ingest poll",
    func:
      "// Upload queued a file — poll pending dirs immediately instead of waiting for inject interval.\n" +
      "node.status({ fill: 'blue', shape: 'ring', text: 'kick poll' });\n" +
      "return msg;",
    outputs: 1,
    timeout: 0,
    noerr: 0,
    initialize: "",
    finalize: "",
    libs: [],
    x: 920,
    y: 1200,
    wires: [["code002ls", "8a840bf55d70b167"]]
  };
}

function rewireTarget(node, oldTarget, newTarget) {
  if (!node.wires) return false;
  let changed = false;
  for (let i = 0; i < node.wires.length; i++) {
    node.wires[i] = node.wires[i].map((w) => {
      if (w !== oldTarget) return w;
      changed = true;
      return newTarget;
    });
  }
  return changed;
}

function addWireTarget(node, outputIndex, targetId) {
  if (!node.wires || !node.wires[outputIndex]) return false;
  if (node.wires[outputIndex].includes(targetId)) return false;
  node.wires[outputIndex].push(targetId);
  return true;
}

function ensureFunctionLib(node, varName, moduleName) {
  if (!node) return false;
  if (!Array.isArray(node.libs)) node.libs = [];
  const exists = node.libs.some((l) => l && l.var === varName && l.module === moduleName);
  if (exists) return false;
  node.libs.push({ var: varName, module: moduleName });
  return true;
}

function main() {
  if (!fs.existsSync(FLOWS_PATH)) {
    console.error("patch-flows-ingest-throughput: missing", FLOWS_PATH);
    process.exit(1);
  }

  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const byId = new Map(flows.map((n) => [n.id, n]));
  let changed = 0;

  if (!byId.has(KICK_POLL_ID)) {
    flows.push(makeKickPollNode());
    byId.set(KICK_POLL_ID, flows[flows.length - 1]);
    changed += 1;
    console.log("  added", KICK_POLL_ID);
  }

  const postLanding = byId.get("ooo006postlanding");
  if (postLanding && addWireTarget(postLanding, 0, KICK_POLL_ID)) {
    changed += 1;
    console.log("  ooo006postlanding out0 -> ingest001kickpoll");
  }

  for (const spec of [
    {
      accumId: ACCUM_GENERAL_ID,
      name: `accumulate embed (${EMBED_BATCH})`,
      rateId: "aaa001embedratelimit",
      embedHttpId: "aaa003ollamaembed",
      buildId: "aaa002buildembedreq",
      x: 510,
      y: 580
    },
    {
      accumId: ACCUM_CODE_ID,
      name: `accumulate code embed (${EMBED_BATCH})`,
      rateId: "code010embedrl",
      embedHttpId: "code012embed",
      buildId: "code011buildembed",
      x: 740,
      y: 1760
    }
  ]) {
    const existing = byId.get(spec.accumId);
    if (!existing) {
      const node = makeAccumNode(spec.accumId, spec.name, spec.x, spec.y, spec.embedHttpId);
      flows.push(node);
      byId.set(spec.accumId, node);
      changed += 1;
      console.log("  added", spec.accumId);
    } else {
      existing.type = "function";
      if (existing.name !== spec.name) {
        existing.name = spec.name;
        changed += 1;
      }
      if (existing.func !== ACCUM_FUNC) {
        existing.func = ACCUM_FUNC;
        changed += 1;
      }
      existing.finalize =
        "const t = context.get('flushTimer');\nif (t) { clearTimeout(t); context.set('flushTimer', null); }";
      for (const key of [
        "mode",
        "count",
        "overlap",
        "interval",
        "intervalUnits",
        "reset",
        "allowEmptySequence",
        "topics"
      ]) {
        if (key in existing) {
          delete existing[key];
          changed += 1;
        }
      }
      if (existing.wires?.[0]?.[0] !== spec.embedHttpId) {
        existing.wires = [[spec.embedHttpId]];
        changed += 1;
      }
    }

    const rateNode = byId.get(spec.rateId);
    if (rateNode && rewireTarget(rateNode, spec.buildId, spec.accumId)) {
      changed += 1;
      console.log(`  ${spec.rateId} -> ${spec.accumId}`);
    }
  }

  for (const [id, func] of [
    ["aaa004buildqdrant", BUILD_QDRANT_GENERAL],
    ["code013buildqdrant", BUILD_QDRANT_CODE],
    ["ba85b2bd571cfa5b", PARSE_GENERAL_LIST_FUNC],
    ["code003parse", PARSE_CODE_LIST_FUNC],
    ["f6ccd67155eac7a5", VALIDATE_GENERAL_DEDUPE_FUNC],
    ["code006validate", VALIDATE_CODE_DEDUPE_FUNC],
    ["eee001checklast", MV_PROCESSED_FUNC],
    ["eee101prepfailed", MV_FAILED_FUNC]
  ]) {
    const node = byId.get(id);
    if (!node) continue;
    if (node.func !== func) {
      node.func = func;
      changed += 1;
      console.log("  updated func", id);
    }
  }

  for (const parseId of ["ba85b2bd571cfa5b", "code003parse"]) {
    const node = byId.get(parseId);
    if (!node) continue;
    if (ensureFunctionLib(node, "fs", "fs")) {
      changed += 1;
      console.log("  ensured fs lib", parseId);
    }
  }

  for (const validateId of ["f6ccd67155eac7a5", "code006validate"]) {
    const node = byId.get(validateId);
    if (!node) continue;
    if (ensureFunctionLib(node, "fs", "fs")) {
      changed += 1;
      console.log("  ensured fs lib", validateId);
    }
  }

  for (const [execId, cmd] of [
    [POLL_EXEC_GENERAL_ID, POLL_LIST_GENERAL_CMD],
    [POLL_EXEC_CODE_ID, POLL_LIST_CODE_CMD]
  ]) {
    const execNode = byId.get(execId);
    if (!execNode) continue;
    if (execNode.command !== cmd) {
      execNode.command = cmd;
      changed += 1;
      console.log("  ", execId, "command -> find");
    }
  }

  for (const embedId of ["aaa003ollamaembed", "code012embed"]) {
    const node = byId.get(embedId);
    if (!node) continue;
    const url = "http://ollama:11434/api/embed";
    if (node.url !== url) {
      node.url = url;
      changed += 1;
      console.log("  ", embedId, "url -> /api/embed");
    }
  }

  if (changed === 0) {
    console.log("patch-flows-ingest-throughput: already patched, no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-ingest-throughput: updated ragtiny.json (${changed} change(s))`);
}

main();

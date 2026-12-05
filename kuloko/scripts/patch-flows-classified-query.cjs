#!/usr/bin/env node
/**
 * WP1a-2: additive /query-classified entry — generation for pre-retrieved,
 * clearance-gated results.
 *
 * kuloko-api now performs retrieval natively (clearance -> allowed
 * collections -> hybrid search -> cross-collection RRF; see
 * backend/kuloko_api/retrieval.py) and hands the ranked points here for the
 * flow's UNCHANGED prompt-building / generation / SSE / response shaping:
 *
 *   [POST /query-classified] -> [classified query adapter] -> "build prompt"
 *
 * PURELY ADDITIVE: two new nodes, no existing node or wire is modified.
 * Mike's original /query path stays intact (internal-only; the gateway no
 * longer calls it). The adapter reproduces exactly the msg shape that
 * "merge RRF" / "extract query" hand to "build prompt" — including SSE init
 * and the received/retrieved stage frames.
 *
 * Idempotent via stable node ids; timestamped backup (CLAUDE.md rule 1).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const TAB_ID = "46cb20a269d8ac49";        // the query tab (fff001httpin.z)
const BUILDPROMPT_ID = "fff006buildprompt";
const HTTPIN_ID = "clsq001httpin";
const ADAPTER_ID = "clsq002adapter";

const ADAPTER_FUNC = `// [wp1a2-classified-query] pre-retrieved entry: kuloko-api already ran the
// clearance-gated hybrid search + cross-collection RRF. Reconstruct exactly
// the msg shape "build prompt" expects from the merge/extract path.
delete msg.headers;
const b = (msg.payload && typeof msg.payload === 'object') ? msg.payload : {};
const acceptHdr = (msg.req && msg.req.headers && (msg.req.headers.accept || msg.req.headers.Accept)) || '';
msg.streamMode = /text\\/event-stream/i.test(acceptHdr);
if (msg.streamMode && msg.res && msg.res._res) {
  try {
    msg.res._res.setHeader('Content-Type', 'text/event-stream');
    msg.res._res.setHeader('Cache-Control', 'no-cache, no-transform');
    msg.res._res.setHeader('Connection', 'keep-alive');
    msg.res._res.setHeader('X-Accel-Buffering', 'no');
    msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'received',ts:Date.now()}) + '\\n\\n');
  } catch (sseErr) { node.warn('SSE init failed: ' + sseErr.message); msg.streamMode = false; }
}
msg.query = (b.query || '').toString().trim().replace(/\\s+/g, ' ').replace(/[\\u201C\\u201D\\u2018\\u2019]/g, '"').replace(/[\\u2013\\u2014]/g, '-');
msg.output_format = ((b.output_format || '').toString().toLowerCase() === 'dashboard') ? 'dashboard' : 'default';
// [wp1a4b-model] pass the gateway-validated catalog tag through verbatim;
// the legacy '14b' / 'deepseek-coder-v2' aliases keep their old meaning.
const cmRaw = (b.chat_model || '').toString();
const cmAlias = cmRaw.toLowerCase();
msg.query_opts = { vector_store: 'general', chat_model: (cmAlias === 'deepseek-coder-v2' || cmAlias === '14b') ? cmAlias : (cmRaw || '14b') };
// [model-ctx-budget] per-model capacity + conversation history from the
// gateway (catalog num_ctx / measured ctx_char_budget; history was
// collected by the UI and dropped server-side until 2026-07-08).
if (b.chat_model_num_ctx) msg.query_opts.num_ctx = Number.parseInt(b.chat_model_num_ctx, 10) || undefined;
if (b.chat_model_ctx_chars) msg.query_opts.ctx_chars = Number.parseInt(b.chat_model_ctx_chars, 10) || undefined;
if (Array.isArray(b.history) && b.history.length) msg.query_opts.history = b.history.slice(-10);
const topK = Number.parseInt((b.top_k ?? '').toString(), 10);
if (Number.isFinite(topK) && topK > 0) msg.query_opts.top_k = topK;
// Results were fused by RRF upstream — build prompt's vector-score-only
// relevance gate does not apply (same as the flow's own hybrid path).
msg._hybridSparseQuery = true;
// [token-telemetry] query embedding ran in kuloko-api; carry its count.
{
  const et = Number(b.embed_tokens);
  const promptTokens = (Number.isFinite(et) && et > 0) ? et : Math.max(1, Math.ceil(msg.query.length / 4));
  msg._tokenUsage = { query: { promptTokens, completionTokens: 0, totalTokens: promptTokens, estimated: !(Number.isFinite(et) && et > 0) } };
}
const pts = Array.isArray(b.points) ? b.points : [];
msg.payload = { result: pts };
if (msg.streamMode && msg.res && msg.res._res) {
  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:pts.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}
}
node.warn('[classified-query] points=' + pts.length + ' query=' + msg.query.slice(0, 80));
return msg;`;

const NEW_NODES = [
  {
    id: HTTPIN_ID,
    type: "http in",
    z: TAB_ID,
    name: "POST /query-classified",
    url: "/query-classified",
    method: "post",
    upload: false,
    swaggerDoc: "",
    x: 140,
    y: 1160,
    wires: [[ADAPTER_ID]],
  },
  {
    id: ADAPTER_ID,
    type: "function",
    z: TAB_ID,
    name: "classified query adapter",
    func: ADAPTER_FUNC,
    outputs: 1,
    timeout: 0,
    noerr: 0,
    initialize: "",
    finalize: "",
    libs: [],
    x: 380,
    y: 1160,
    wires: [[BUILDPROMPT_ID]],
  },
];

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const byId = Object.fromEntries(flows.map((n) => [n.id, n]));

if (!byId[BUILDPROMPT_ID] || !byId[TAB_ID]) {
  console.error("patch-flows-classified-query: anchor nodes missing (build prompt / query tab) — refusing");
  process.exit(1);
}

let changed = 0;
for (const node of NEW_NODES) {
  const existing = byId[node.id];
  if (!existing) {
    flows.push(node);
    changed++;
    console.log(`  inserted node ${node.id} (${node.name})`);
  } else {
    for (const k of Object.keys(node)) {
      if (JSON.stringify(existing[k]) !== JSON.stringify(node[k])) {
        existing[k] = node[k];
        changed++;
        console.log(`  updated ${node.id}.${k}`);
      }
    }
  }
}

if (changed === 0) {
  console.log("patch-flows-classified-query: already patched, no changes");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = `${FLOWS_PATH}.bak-classified-query-${stamp}`;
fs.copyFileSync(FLOWS_PATH, bak);
console.log(`  backup: ${path.basename(bak)}`);

fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
console.log(`patch-flows-classified-query: updated ragtiny.json (${changed} change(s))`);

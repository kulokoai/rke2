#!/usr/bin/env node
/**
 * Patch appliance/ragtiny.json for SSE streaming on POST /query.
 * Preserves vector_store / code routing (rag-code vs rag-docs).
 * Idempotent — safe to run from deploy.sh before seeding the ConfigMap.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const NEW_FUNCS = {
  fff002extractquery:
    "delete msg.headers;\n" +
    "const acceptHdr = (msg.req && msg.req.headers && (msg.req.headers.accept || msg.req.headers.Accept)) || '';\n" +
    "msg.streamMode = /text\\/event-stream/i.test(acceptHdr);\n" +
    "if (msg.streamMode && msg.res && msg.res._res) {\n" +
    "  try {\n" +
    "    msg.res._res.setHeader('Content-Type', 'text/event-stream');\n" +
    "    msg.res._res.setHeader('Cache-Control', 'no-cache, no-transform');\n" +
    "    msg.res._res.setHeader('Connection', 'keep-alive');\n" +
    "    msg.res._res.setHeader('X-Accel-Buffering', 'no');\n" +
    "    msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'received',ts:Date.now()}) + '\\n\\n');\n" +
    "  } catch (sseErr) { node.warn('SSE init failed: ' + sseErr.message); msg.streamMode = false; }\n" +
    "}\n" +
    "const inPayload = msg.payload;\n" +
    "msg.query_opts = {};\n" +
    "\n" +
    "if (inPayload && typeof inPayload === 'object' && !Array.isArray(inPayload)) {\n" +
    "  msg.query = inPayload.q || inPayload.query || '';\n" +
    "  const topKRaw = inPayload.top_k ?? inPayload.topK;\n" +
    "  const topK = Number.parseInt((topKRaw ?? '').toString(), 10);\n" +
    "  if (Number.isFinite(topK) && topK > 0) msg.query_opts.top_k = topK;\n" +
    "  const vs = (inPayload.vector_store || inPayload.vectorStore || 'general').toString().toLowerCase();\n" +
    "  msg.query_opts.vector_store = (vs === 'code') ? 'code' : 'general';\n" +
    "  if (vs === 'code') {\n" +
    "    msg.query_opts.chat_model = 'deepseek-coder-v2';\n" +
    "  } else {\n" +
    "    msg.query_opts.chat_model = '14b';\n" +
    "  }\n" +
    "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString().toLowerCase();\n" +
    "  if (cm === '14b' || cm === 'deepseek-coder-v2') msg.query_opts.chat_model = cm;\n" +
    "} else {\n" +
    "  msg.query = inPayload;\n" +
    "  msg.query_opts.vector_store = 'general';\n" +
    "  msg.query_opts.chat_model = '14b';\n" +
    "}\n" +
    "\n" +
    "msg.query = (msg.query || '').toString().trim().replace(/\\s+/g, ' ').replace(/[\u201c\u201d\u2018\u2019]/g, '\"').replace(/[\u2013\u2014]/g, '-');\n" +
    "if (!msg.query) {\n" +
    "  const errBody = { answer: 'No query provided.', model: 'error' };\n" +
    "  if (msg.streamMode && msg.res && msg.res._res) {\n" +
    "    try {\n" +
    "      msg.res._res.write('data: ' + JSON.stringify(Object.assign({type:'answer'}, errBody)) + '\\n\\n');\n" +
    "      msg.res._res.write('data: ' + JSON.stringify({type:'done',ts:Date.now()}) + '\\n\\n');\n" +
    "      msg.res._res.end();\n" +
    "    } catch (e) {}\n" +
    "    return null;\n" +
    "  }\n" +
    "  msg.payload = errBody;\n" +
    "  msg.statusCode = 400;\n" +
    "  msg.headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };\n" +
    "  return [null, msg];\n" +
    "}\n" +
    "const embedModel = (env.get(\"OLLAMA_EMBED_MODEL\") || \"nomic-embed-text:137m-v1.5-fp16\").toString();\n" +
    "msg.payload = { model: embedModel, prompt: msg.query };\n" +
    "return [msg, null];",

  fff004buildqdrantsearch:
    "delete msg.headers;\n" +
    "if (msg.streamMode && msg.res && msg.res._res) {\n" +
    "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'embedded',ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
    "}\n" +
    "const p = msg.payload || {};\n" +
    "const emb = p.embedding || p.embeddings;\n" +
    "if (!emb || !Array.isArray(emb)) {\n" +
    "    const errMsg = 'Embedding failed: Ollama did not return a vector. Check OLLAMA_EMBED_MODEL is pulled and Ollama is reachable.';\n" +
    "    node.error(errMsg + ' payload=' + JSON.stringify(p).slice(0, 200));\n" +
    "    msg.direct_answer = errMsg;\n" +
    "    return [null, null, msg];\n" +
    "}\n" +
    "\n" +
    "const opts = msg.query_opts || {};\n" +
    "msg.qdrant_collection = (opts.vector_store === 'code') ? 'rag-code' : 'rag-docs';\n" +
    "const q = (msg.query || \"\").toString().toLowerCase();\n" +
    "const isBillingTotal = /(how much|total|sum|overall|combined|grand total)/.test(q) && /(bill|billed|billing|invoice|amount|due)/.test(q);\n" +
    "\n" +
    "const parsedTopK = Number.parseInt((env.get(\"QDRANT_TOP_K\") || \"30\").toString(), 10);\n" +
    "const envTopK = Number.isFinite(parsedTopK) && parsedTopK > 0 ? parsedTopK : 30;\n" +
    "const reqTopK = Number.isFinite(opts.top_k) && opts.top_k > 0 ? opts.top_k : null;\n" +
    "const topK = reqTopK || envTopK;\n" +
    "\n" +
    "if (isBillingTotal) {\n" +
    "  const broadLimit = Math.min(Math.max(topK * 200, 30000), 200000);\n" +
    "  msg.qdrant_mode = \"scroll\";\n" +
    "  msg.payload = { limit: broadLimit, with_payload: true, with_vector: false };\n" +
    "  return [msg, null, null];\n" +
    "}\n" +
    "\n" +
    "const stopwords = new Set(['what','are','the','is','a','an','of','to','in','for','on','with','at','by','from']);\n" +
    "const tokens = q.replace(/[^a-z0-9@.\\s-]/gi, ' ').split(/\\s+/).filter(t => t.length >= 2 && !stopwords.has(t));\n" +
    "const vecPayload = { vector: emb, limit: topK, with_payload: true };\n" +
    "const keywordFilter = tokens.length ? { filter: { should: tokens.map(t => ({ key: \"text\", match: { text: t } })) } } : {};\n" +
    "const kwPayload = Object.assign({}, vecPayload, keywordFilter);\n" +
    "\n" +
    "const m1 = Object.assign({}, msg);\n" +
    "const m2 = Object.assign({}, msg);\n" +
    "m1.qdrant_mode = \"search\";\n" +
    "m1.payload = vecPayload;\n" +
    "m2.qdrant_mode = \"search\";\n" +
    "m2.payload = kwPayload;\n" +
    "return [m1, m2, null];",

  fff005_switch_scroll_or_join:
    "if (msg.qdrant_mode === 'scroll') {\n" +
    "  if (msg.streamMode && msg.res && msg.res._res) {\n" +
    "    const raw = (msg.payload && msg.payload.result) || msg.payload || [];\n" +
    "    const pts = Array.isArray(raw) ? raw : (raw.points || []);\n" +
    "    try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:pts.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
    "  }\n" +
    "  return [msg, null];\n" +
    "}\n" +
    "return [null, msg];",

  fff005_merge_rrf:
    "let parts = msg.parts;\n" +
    "if (!parts && Array.isArray(msg.payload)) parts = msg.payload.map(p => ({ payload: p }));\n" +
    "if (!parts) parts = [msg];\n" +
    "const K = 60;\n" +
    "const scores = new Map();\n" +
    "for (let i = 0; i < parts.length; i++) {\n" +
    "  const m = parts[i];\n" +
    "  const raw = (m.payload && m.payload.result) || m.payload || [];\n" +
    "  const pts = Array.isArray(raw) ? raw : (raw.points || []);\n" +
    "  pts.forEach((p, rank) => {\n" +
    "    const id = p.id;\n" +
    "    if (!scores.has(id)) scores.set(id, { point: p, rrf: 0 });\n" +
    "    scores.get(id).rrf += 1 / (K + rank + 1);\n" +
    "  });\n" +
    "}\n" +
    "const merged = [...scores.values()].sort((a, b) => b.rrf - a.rrf).map(x => x.point);\n" +
    "node.warn('[merge] parts=' + (parts ? parts.length : 0) + ' merged=' + merged.length);\n" +
    "const reqTopK = parts[0]?.query_opts?.top_k;\n" +
    "const topK = (Number.isFinite(reqTopK) && reqTopK > 0) ? Math.min(Math.max(reqTopK, 30), 300) : 150;\n" +
    "msg.payload = { result: merged.slice(0, topK) };\n" +
    "msg.query = (parts[0] && parts[0].query) || msg.query;\n" +
    "msg.query_opts = (parts[0] && parts[0].query_opts) || msg.query_opts;\n" +
    "if (parts[0] && typeof parts[0].streamMode === 'boolean') msg.streamMode = parts[0].streamMode;\n" +
    "if (parts[0] && parts[0].res) msg.res = parts[0].res;\n" +
    "if (parts[0] && parts[0].req) msg.req = parts[0].req;\n" +
    "if (msg.streamMode && msg.res && msg.res._res) {\n" +
    "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:msg.payload.result.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
    "}\n" +
    "return msg;"
};

function patchBuildPrompt(existingFunc) {
  const anchor =
    "msg.payload = { model: MODEL, stream: false, options: genOpts, prompt: ragPrompt };\nreturn [msg, null];";
  const replacement =
    "msg.payload = { model: MODEL, stream: false, options: genOpts, prompt: ragPrompt };\n" +
    "if (msg.streamMode && msg.res && msg.res._res) {\n" +
    "  const mode = (cm === 'deepseek-coder-v2') ? 'code' : 'default';\n" +
    "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'generating',model:MODEL,mode:mode,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
    "}\n" +
    "return [msg, null];";
  if (!existingFunc.includes(anchor)) {
    if (existingFunc.includes("name:'generating'")) return existingFunc;
    throw new Error("build prompt: generate anchor not found");
  }
  return existingFunc.replace(anchor, () => replacement);
}

function patchFormatResponse(existingFunc) {
  const anchor = "msg.statusCode = 200;\nreturn msg;";
  const replacement =
    "msg.statusCode = 200;\n" +
    "if (msg.streamMode && msg.res && msg.res._res) {\n" +
    "  try {\n" +
    "    const _streamPayload = (msg.payload && typeof msg.payload === 'object') ? msg.payload : {};\n" +
    "    msg.res._res.write('data: ' + JSON.stringify(Object.assign({type:'answer'}, _streamPayload)) + '\\n\\n');\n" +
    "    msg.res._res.write('data: ' + JSON.stringify({type:'done',ts:Date.now()}) + '\\n\\n');\n" +
    "    msg.res._res.end();\n" +
    "  } catch (e) { node.warn('SSE end failed: ' + e.message); }\n" +
    "  return null;\n" +
    "}\n" +
    "return msg;";
  if (!existingFunc.includes(anchor)) {
    if (existingFunc.includes("type:'answer'")) return existingFunc;
    throw new Error("format response: statusCode anchor not found");
  }
  return existingFunc.replace(anchor, () => replacement);
}

function wireErrorOutput(flows) {
  const build = flows.find((n) => n.id === "fff004buildqdrantsearch");
  const format = flows.find((n) => n.id === "fff008formatresponse");
  if (!build || !format) throw new Error("missing fff004 or fff008");

  if (build.outputs !== 3) {
    build.outputs = 3;
  }
  const errWire = build.wires[2] || [];
  if (!errWire.includes("fff008formatresponse")) {
    build.wires[2] = ["fff008formatresponse"];
  }

  const extract = flows.find((n) => n.id === "fff002extractquery");
  if (extract && extract.outputs === 1) {
    extract.outputs = 2;
    extract.wires[1] = extract.wires[1] || ["fff008formatresponse"];
    if (!extract.wires[0]) extract.wires[0] = ["fff003ollamaembed"];
  }
}

function patchHttpTimeouts(flows) {
  const timeouts = {
    fff003ollamaembed: 180000,
    fff005qdrantsearch: 60000,
    fff005qdrantsearch_kw: 60000,
    fff007ollamagenerate: 600000
  };
  for (const [id, ms] of Object.entries(timeouts)) {
    const node = flows.find((n) => n.id === id);
    if (node) node.timeout = ms;
  }
  const embed = flows.find((n) => n.id === "fff003ollamaembed");
  if (embed) {
    embed.senderr = true;
    embed.wires = embed.wires || [[], []];
    if (!embed.wires[1]) embed.wires[1] = [];
    if (!embed.wires[1].includes("fff008formatresponse")) {
      embed.wires[1].push("fff008formatresponse");
    }
  }
  const gen = flows.find((n) => n.id === "fff007ollamagenerate");
  if (gen) {
    gen.senderr = true;
    gen.wires = gen.wires || [[], []];
    if (!gen.wires[1]) gen.wires[1] = [];
    if (!gen.wires[1].includes("fff008formatresponse")) {
      gen.wires[1].push("fff008formatresponse");
    }
  }
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);
  const patched = new Set();

  for (const node of flows) {
    if (!node || node.type !== "function") continue;
    if (NEW_FUNCS[node.id]) {
      node.func = NEW_FUNCS[node.id];
      patched.add(node.id);
    } else if (node.id === "fff006buildprompt") {
      node.func = patchBuildPrompt(node.func);
      patched.add(node.id);
    } else if (node.id === "fff008formatresponse") {
      node.func = patchFormatResponse(node.func);
      patched.add(node.id);
    }
  }

  wireErrorOutput(flows);
  patchHttpTimeouts(flows);
  patched.add("http-timeouts");
  patched.add("error-wires");

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-streaming-ragtiny] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-streaming-ragtiny] patched appliance/ragtiny.json");
  for (const id of patched) console.log(`  - ${id}`);
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-streaming-ragtiny] FAILED:", err.message);
  process.exit(1);
}

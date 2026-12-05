#!/usr/bin/env node
/**
 * Dense-search retry for failed hybrid queries in appliance/ragtiny.json.
 *
 * [query-dense-retry] The hybrid /points/query request 400s when the Qdrant
 * collection is missing pieces of the expected schema (sparse vector config
 * from auto/19-job-qdrant-init.yaml, or the "text" full-text index used by
 * keyword filter legs). fff005parsehybrid surfaced the error but still
 * returned zero results, so every query answered "No matching documents."
 * on schema-drifted environments.
 *
 * This patch makes fff005parsehybrid retry ONCE as a plain dense
 * /points/search (no sparse leg, no filters) using the dense embedding
 * stashed by fff004buildqdrantsearch:
 *
 *   fff005parsehybrid out1 -> qryfall002http (POST /points/search)
 *                          -> qryfall003parse -> fff006buildprompt
 *
 * The retry sets _hybridSparseQuery so build-prompt's vector-score gate
 * (which needs merge-RRF's _vecScore field) does not discard the results.
 * Loop-guarded via _denseFallbackDone.
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const PARSE_ID = "fff005parsehybrid";
const HTTP_NODE_ID = "qryfall002http";
const PARSE_FALLBACK_ID = "qryfall003parse";
const BUILD_PROMPT_ID = "fff006buildprompt";

const NEW_PARSE_FUNC = [
  "delete msg.headers;",
  "// [query-dense-retry] hybrid /points/query fails on schema-drifted",
  "// collections (missing sparse vector config or text index). Retry once",
  "// as a plain dense /points/search instead of returning zero hits.",
  "function denseRetry(reason) {",
  "  const dense = msg._denseQueryEmbedding;",
  "  if (msg._denseFallbackDone || !dense || !Array.isArray(dense)) return null;",
  "  msg._denseFallbackDone = true;",
  "  node.warn('[query-dense-retry] hybrid query failed (' + reason + ') - retrying dense-only search');",
  "  const retry = RED.util.cloneMessage(msg);",
  "  retry.method = 'POST';",
  "  retry.url = 'http://qdrant:6333/collections/' + (msg.qdrant_collection || 'rag-docs') + '/points/search';",
  "  retry.headers = { 'Content-Type': 'application/json' };",
  "  retry.payload = { vector: dense, limit: msg._queryTopK || 60, with_payload: true };",
  "  retry.res = msg.res;",
  "  retry.req = msg.req;",
  "  return retry;",
  "}",
  "if (msg.error) {",
  "  const retry = denseRetry((msg.error.message || msg.error).toString().slice(0, 120));",
  "  if (retry) return [null, retry];",
  "  node.error('[hybrid-sparse] qdrant query failed: ' + (msg.error.message || msg.error));",
  "  msg.payload = { result: [] };",
  "  msg._hybridSparseQuery = true;",
  "  return [msg, null];",
  "}",
  "const raw = msg.payload && msg.payload.result;",
  "const pts = (raw && Array.isArray(raw.points)) ? raw.points : [];",
  "// [hybrid-dense-fallback] a non-2xx response has no result field and used",
  "// to silently become zero hits; surface the real failure for diagnosis.",
  "if (!raw && msg.statusCode && msg.statusCode >= 400) {",
  "  let bodySnippet = '';",
  "  try { bodySnippet = (typeof msg.payload === 'string' ? msg.payload : JSON.stringify(msg.payload)).slice(0, 300); } catch (e) {}",
  "  node.warn('[query-retrieval] qdrant query HTTP ' + msg.statusCode + ': ' + bodySnippet);",
  "  const retry = denseRetry('HTTP ' + msg.statusCode);",
  "  if (retry) return [null, retry];",
  "}",
  "msg.payload = { result: pts };",
  "msg._hybridSparseQuery = true;",
  "if (msg.streamMode && msg.res && msg.res._res) {",
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:pts.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}",
  "}",
  "delete msg.url; // [clear-url-before-generate] hybrid",
  "delete msg.method;",
  "return [msg, null];"
].join("\n");

const PARSE_FALLBACK_FUNC = [
  "// [query-dense-retry] normalize the plain /points/search response into the",
  "// same shape parse-hybrid emits ({result: [...]}); errors become zero hits",
  "// with a visible warning (both retrieval modes are broken at that point).",
  "delete msg.headers;",
  "if (msg.error || (msg.statusCode && msg.statusCode >= 400)) {",
  "  let detail = '';",
  "  if (msg.error) detail = (msg.error.message || msg.error).toString().slice(0, 200);",
  "  else { try { detail = 'HTTP ' + msg.statusCode + ' ' + (typeof msg.payload === 'string' ? msg.payload : JSON.stringify(msg.payload)).slice(0, 200); } catch (e) { detail = 'HTTP ' + msg.statusCode; } }",
  "  node.error('[query-dense-retry] dense fallback search also failed: ' + detail);",
  "  msg.payload = { result: [] };",
  "} else {",
  "  const raw = (msg.payload && msg.payload.result) || [];",
  "  const pts = Array.isArray(raw) ? raw : (raw.points || []);",
  "  node.warn('[query-dense-retry] dense-only results=' + pts.length);",
  "  msg.payload = { result: pts };",
  "}",
  "msg._hybridSparseQuery = true; // skip the _vecScore gate (plain scores lack it)",
  "if (msg.streamMode && msg.res && msg.res._res) {",
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:msg.payload.result.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}",
  "}",
  "delete msg.url;",
  "delete msg.method;",
  "return msg;"
].join("\n");

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const parse = flows.find((n) => n && n.id === PARSE_ID);
  const buildPrompt = flows.find((n) => n && n.id === BUILD_PROMPT_ID);
  if (!parse || !buildPrompt) {
    console.error("ERROR: parse-hybrid or build-prompt node not found; aborting.");
    process.exit(2);
  }
  if (flows.some((n) => n && n.id === HTTP_NODE_ID)) {
    console.log("Already patched. Nothing to do.");
    return;
  }
  if (!parse.func.includes("[hybrid-dense-fallback]")) {
    console.error("ERROR: expected [hybrid-dense-fallback] baseline in parse node; run patch-flows-hybrid-dense-fallback.cjs first.");
    process.exit(3);
  }

  parse.func = NEW_PARSE_FUNC;
  parse.outputs = 2;
  parse.wires = [[BUILD_PROMPT_ID], [HTTP_NODE_ID]];
  console.log("  patched  fff005parsehybrid: out1 -> dense retry");

  const httpNode = {
    id: HTTP_NODE_ID,
    type: "http request",
    z: parse.z,
    name: "qdrant dense fallback search",
    method: "use",
    ret: "obj",
    paytoqs: "ignore",
    url: "",
    tls: "",
    persist: false,
    proxy: "",
    insecureHTTPParser: false,
    authType: "",
    senderr: true,
    headers: [],
    x: parse.x + 200,
    y: parse.y + 100,
    wires: [[PARSE_FALLBACK_ID], [PARSE_FALLBACK_ID]],
    timeout: 60000
  };

  const parseFallback = {
    id: PARSE_FALLBACK_ID,
    type: "function",
    z: parse.z,
    name: "parse dense fallback",
    func: PARSE_FALLBACK_FUNC,
    outputs: 1,
    timeout: "",
    noerr: 0,
    initialize: "",
    finalize: "",
    libs: [],
    x: parse.x + 420,
    y: parse.y + 100,
    wires: [[BUILD_PROMPT_ID]]
  };

  const idx = flows.indexOf(parse);
  flows.splice(idx + 1, 0, httpNode, parseFallback);
  console.log("  added    qryfall002http / qryfall003parse");

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  console.log("Done. Dense-search retry applied.");
}

main();

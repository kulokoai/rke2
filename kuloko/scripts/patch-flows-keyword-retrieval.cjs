#!/usr/bin/env node
/**
 * Keyword retrieval: require multiple token hits (AND) instead of OR-only junk matches.
 *
 * Env (Node-RED, set by deploy.sh):
 *   QUERY_KEYWORD_MIN_MATCHES  default 2 — min distinct tokens that must match payload.text
 *
 * Run after patch-flows-query-reliability.cjs.
 * Idempotent via [keyword-retrieval] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[keyword-retrieval]";

const OLD_BLOCK =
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
  "return [m1, m2, null];";

const NEW_BLOCK =
  "const stopwords = new Set(['what','are','the','is','a','an','of','to','in','for','on','with','at','by','from']);\n" +
  "const tokens = q.replace(/[^a-z0-9@.\\s-]/gi, ' ').split(/\\s+/).filter(t => t.length >= 2 && !stopwords.has(t));\n" +
  "const vecPayload = { vector: emb, limit: topK, with_payload: true };\n" +
  "// [keyword-retrieval] AND leg: require min distinct token hits (not OR-only junk)\n" +
  "const minKw = parseInt((env.get('QUERY_KEYWORD_MIN_MATCHES') || '2').toString(), 10) || 2;\n" +
  "const kwTokens = tokens.slice(0, 8);\n" +
  "let keywordFilter = {};\n" +
  "if (kwTokens.length >= minKw) {\n" +
  "  keywordFilter = { filter: { must: kwTokens.slice(0, minKw).map(t => ({ key: \"text\", match: { text: t } })) } };\n" +
  "} else if (kwTokens.length === 1) {\n" +
  "  keywordFilter = { filter: { must: [{ key: \"text\", match: { text: kwTokens[0] } }] } };\n" +
  "}\n" +
  "const kwPayload = Object.assign({}, vecPayload, keywordFilter);\n" +
  "\n" +
  "const m1 = Object.assign({}, msg);\n" +
  "const m2 = Object.assign({}, msg);\n" +
  "m1.qdrant_mode = \"search\";\n" +
  "m1.payload = vecPayload;\n" +
  "if (kwTokens.length && Object.keys(keywordFilter).length) {\n" +
  "  m2.qdrant_mode = \"search\";\n" +
  "  m2.payload = kwPayload;\n" +
  "  return [m1, m2, null];\n" +
  "}\n" +
  "return [m1, null, null];";

function patchSearch(func) {
  if (func.includes(MARKER) || func.includes("[hybrid-sparse]")) return func;
  if (func.includes(OLD_BLOCK)) {
    return func.replace(OLD_BLOCK, NEW_BLOCK);
  }
  if (func.includes("keyword-retrieval")) return func;
  throw new Error("build qdrant search keyword anchor not found");
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);
  const build = flows.find((n) => n && n.id === "fff004buildqdrantsearch");
  if (!build) throw new Error("missing fff004buildqdrantsearch");
  build.func = patchSearch(build.func);

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-keyword-retrieval] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-keyword-retrieval] patched appliance/ragtiny.json");
  console.log("  - fff004buildqdrantsearch: keyword leg uses must (AND), skippable when no tokens");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-keyword-retrieval] FAILED:", err.message);
  process.exit(1);
}

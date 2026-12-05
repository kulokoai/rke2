#!/usr/bin/env node
/**
 * Hybrid-query resilience in appliance/ragtiny.json.
 *
 * [hybrid-dense-fallback] When the sparse-embed sidecar is down/unreachable,
 * the query path still built a Qdrant prefetch leg with an EMPTY sparse vector
 * ({indices:[], values:[]}). Qdrant rejects that with HTTP 400 — which killed
 * the whole hybrid query including the dense leg, and fff005parsehybrid
 * silently mapped the failure to zero results ("No matching documents." for
 * every query, even when dense retrieval alone would have answered).
 *
 * Two edits:
 *  1. fff004cbuildhybridquery — omit the sparse prefetch leg when the sparse
 *     embedding is empty; warn that retrieval is running dense-only.
 *  2. fff005parsehybrid — when the Qdrant response is non-2xx or has no
 *     result field, warn statusCode + body snippet to the debug sidebar so a
 *     broken retrieval path is visible instead of masquerading as zero hits.
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// ---- Edit 1: fff004cbuildhybridquery ---------------------------------------

const OLD_PREFETCH =
  "const prefetch = [\n" +
  "  { query: { indices: sp.indices, values: sp.values }, using: 'sparse', limit: prefetchK },\n" +
  "  { query: dense, limit: prefetchK }\n" +
  "];";

const NEW_PREFETCH =
  "// [hybrid-dense-fallback] an empty sparse vector 400s the whole Qdrant\n" +
  "// query (killing the dense leg too); when sparse-embed is down, degrade\n" +
  "// to dense-only retrieval instead of returning zero hits for everything.\n" +
  "const prefetch = [];\n" +
  "if (Array.isArray(sp.indices) && sp.indices.length > 0) {\n" +
  "  prefetch.push({ query: { indices: sp.indices, values: sp.values }, using: 'sparse', limit: prefetchK });\n" +
  "} else {\n" +
  "  node.warn('[hybrid-dense-fallback] sparse embedding empty (sparse-embed down?) - dense-only retrieval');\n" +
  "}\n" +
  "prefetch.push({ query: dense, limit: prefetchK });";

// ---- Edit 2: fff005parsehybrid ----------------------------------------------

const OLD_PARSE =
  "const raw = msg.payload && msg.payload.result;\n" +
  "const pts = (raw && Array.isArray(raw.points)) ? raw.points : [];\n" +
  "msg.payload = { result: pts };";

const NEW_PARSE =
  "const raw = msg.payload && msg.payload.result;\n" +
  "const pts = (raw && Array.isArray(raw.points)) ? raw.points : [];\n" +
  "// [hybrid-dense-fallback] a non-2xx response has no result field and used\n" +
  "// to silently become zero hits; surface the real failure for diagnosis.\n" +
  "if (!raw && msg.statusCode && msg.statusCode >= 400) {\n" +
  "  let bodySnippet = '';\n" +
  "  try { bodySnippet = (typeof msg.payload === 'string' ? msg.payload : JSON.stringify(msg.payload)).slice(0, 300); } catch (e) {}\n" +
  "  node.warn('[query-retrieval] qdrant query HTTP ' + msg.statusCode + ': ' + bodySnippet);\n" +
  "}\n" +
  "msg.payload = { result: pts };";

// ---- driver ------------------------------------------------------------------

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function applyEdit(node, label, oldStr, newStr, marker) {
  if (node.func.includes(marker)) {
    console.log(`  skip     ${label}: already patched`);
    return false;
  }
  const occ = node.func.split(oldStr).length - 1;
  if (occ !== 1) {
    console.error(`ERROR: ${label} anchor ${occ === 0 ? "missing" : "ambiguous"}; aborting without writing.`);
    process.exit(3);
  }
  node.func = node.func.split(oldStr).join(newStr);
  console.log(`  patched  ${label}`);
  return true;
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const buildHybrid = flows.find((n) => n && n.id === "fff004cbuildhybridquery");
  const parseHybrid = flows.find((n) => n && n.id === "fff005parsehybrid");
  if (!buildHybrid || !parseHybrid) {
    console.error("ERROR: hybrid query nodes not found; aborting.");
    process.exit(2);
  }

  let changed = false;
  changed = applyEdit(buildHybrid, "fff004cbuildhybridquery (dense-only fallback)", OLD_PREFETCH, NEW_PREFETCH, "[hybrid-dense-fallback]") || changed;
  changed = applyEdit(parseHybrid, "fff005parsehybrid (surface qdrant errors)", OLD_PARSE, NEW_PARSE, "[hybrid-dense-fallback]") || changed;

  if (!changed) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  console.log("Done. Hybrid dense-only fallback applied.");
}

main();

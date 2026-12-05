#!/usr/bin/env node
/**
 * Advanced query filters in appliance/ragtiny.json.
 *
 * kuloko-api already applies filters to retrieved points (clearance +
 * compartment gated). This patch is defense-in-depth so the classified
 * adapter and build-prompt still honour `filters` if a caller hits the
 * flow directly, and so the unused Mike /query extract path does too.
 *
 *   { filename_terms?: string[], content_terms?: string[], allowed_sources?: string[] }
 *
 * Edits:
 *  1. clsq002adapter — stash gateway-normalized filters on query_opts.
 *  2. fff006buildprompt — apply filters to retrieved hits before prompting.
 *  3. fff002extractquery — same capture for the legacy /query path.
 *
 * Idempotent. Timestamped backup. Do not edit ragtiny.json by hand.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[advanced-filters]";

const ADAPTER_OLD =
  "const topK = Number.parseInt((b.top_k ?? '').toString(), 10);\n" +
  "if (Number.isFinite(topK) && topK > 0) msg.query_opts.top_k = topK;";

const ADAPTER_NEW =
  "const topK = Number.parseInt((b.top_k ?? '').toString(), 10);\n" +
  "if (Number.isFinite(topK) && topK > 0) msg.query_opts.top_k = topK;\n" +
  "// [advanced-filters] gateway-normalized retrieval filters; re-validate\n" +
  "// defensively (callers can hit /query-classified directly).\n" +
  "const fIn = b.filters;\n" +
  "if (fIn && typeof fIn === 'object' && !Array.isArray(fIn)) {\n" +
  "  const cleanTerms = (arr, cap, maxLen) => Array.isArray(arr)\n" +
  "    ? arr.map((t) => (t == null ? '' : t.toString()).trim().replace(/\\s+/g, ' ').toLowerCase().slice(0, maxLen)).filter(Boolean).slice(0, cap)\n" +
  "    : [];\n" +
  "  const qf = {};\n" +
  "  const fnTerms = cleanTerms(fIn.filename_terms, 20, 64);\n" +
  "  const ctTerms = cleanTerms(fIn.content_terms, 20, 64);\n" +
  "  if (fnTerms.length) qf.filename_terms = fnTerms;\n" +
  "  if (ctTerms.length) qf.content_terms = ctTerms;\n" +
  "  if (Array.isArray(fIn.allowed_sources)) {\n" +
  "    qf.allowed_sources = cleanTerms(fIn.allowed_sources, 800, 255);\n" +
  "  }\n" +
  "  if (Object.keys(qf).length) {\n" +
  "    msg.query_opts.filters = qf;\n" +
  "    node.warn('[advanced-filters] active: ' + Object.keys(qf).map((k) => k + '=' + qf[k].length).join(' '));\n" +
  "  }\n" +
  "}";

const EXTRACT_OLD =
  "  if (of === 'dashboard') msg.output_format = 'dashboard';\n" +
  "  msg.query_opts.vector_store = 'general';\n" +
  "  msg.query_opts.chat_model = '14b';";

const EXTRACT_NEW =
  "  if (of === 'dashboard') msg.output_format = 'dashboard';\n" +
  "  msg.query_opts.vector_store = 'general';\n" +
  "  msg.query_opts.chat_model = '14b';\n" +
  "  // [advanced-filters] legacy /query path — same shape as classified adapter\n" +
  "  const fIn = inPayload.filters;\n" +
  "  if (fIn && typeof fIn === 'object' && !Array.isArray(fIn)) {\n" +
  "    const cleanTerms = (arr, cap, maxLen) => Array.isArray(arr)\n" +
  "      ? arr.map((t) => (t == null ? '' : t.toString()).trim().replace(/\\s+/g, ' ').toLowerCase().slice(0, maxLen)).filter(Boolean).slice(0, cap)\n" +
  "      : [];\n" +
  "    const qf = {};\n" +
  "    const fnTerms = cleanTerms(fIn.filename_terms, 20, 64);\n" +
  "    const ctTerms = cleanTerms(fIn.content_terms, 20, 64);\n" +
  "    if (fnTerms.length) qf.filename_terms = fnTerms;\n" +
  "    if (ctTerms.length) qf.content_terms = ctTerms;\n" +
  "    if (Array.isArray(fIn.allowed_sources)) {\n" +
  "      qf.allowed_sources = cleanTerms(fIn.allowed_sources, 800, 255);\n" +
  "    }\n" +
  "    if (Object.keys(qf).length) msg.query_opts.filters = qf;\n" +
  "  }";

const PROMPT_OLD =
  "const rawResult = (msg.payload && msg.payload.result) ? msg.payload.result : [];\n" +
  "const results = Array.isArray(rawResult) ? rawResult : (rawResult && Array.isArray(rawResult.points) ? rawResult.points : []);\n" +
  "node.warn('[query] results=' + results.length + ' query=' + (msg.query || '').slice(0, 80));";

const PROMPT_NEW =
  "const rawResult = (msg.payload && msg.payload.result) ? msg.payload.result : [];\n" +
  "let results = Array.isArray(rawResult) ? rawResult : (rawResult && Array.isArray(rawResult.points) ? rawResult.points : []);\n" +
  "// [advanced-filters] scope the hits to the composer's Advanced filters,\n" +
  "// then re-cap to the K the user actually asked for (retrieval over-fetched).\n" +
  "const qfAdv = (msg.query_opts && msg.query_opts.filters) || null;\n" +
  "if (qfAdv) {\n" +
  "  const advNorm = (v) => (v == null ? '' : v.toString()).toLowerCase();\n" +
  "  const advBase = (v) => { const s = advNorm(v); const i = s.lastIndexOf('/'); return i >= 0 ? s.slice(i + 1) : s; };\n" +
  "  const advStem = (v) => v.replace(/\\.[a-z0-9]{1,8}$/i, '');\n" +
  "  const advBefore = results.length;\n" +
  "  if (Array.isArray(qfAdv.filename_terms) && qfAdv.filename_terms.length) {\n" +
  "    results = results.filter((r) => { const src = advBase(r && r.payload && r.payload.source); return qfAdv.filename_terms.some((t) => src.indexOf(t) !== -1); });\n" +
  "  }\n" +
  "  if (Array.isArray(qfAdv.content_terms) && qfAdv.content_terms.length) {\n" +
  "    results = results.filter((r) => { const txt = advNorm(r && r.payload && r.payload.text); return qfAdv.content_terms.some((t) => txt.indexOf(t) !== -1); });\n" +
  "  }\n" +
  "  if (Array.isArray(qfAdv.allowed_sources)) {\n" +
  "    const allowList = qfAdv.allowed_sources.map(advNorm);\n" +
  "    results = results.filter((r) => {\n" +
  "      const src = advBase(r && r.payload && r.payload.source);\n" +
  "      const srcStem = advStem(src);\n" +
  "      return allowList.some((a) => { const aStem = advStem(a); return src === a || srcStem === aStem || srcStem.indexOf(aStem + '-page-') === 0; });\n" +
  "    });\n" +
  "  }\n" +
  "  const advFinalK = Number((msg.query_opts && msg.query_opts.top_k) || msg._queryFinalK) || 0;\n" +
  "  if (advFinalK > 0 && results.length > advFinalK) results = results.slice(0, advFinalK);\n" +
  "  node.warn('[advanced-filters] hits ' + advBefore + ' -> ' + results.length);\n" +
  "}\n" +
  "node.warn('[query] results=' + results.length + ' query=' + (msg.query || '').slice(0, 80));";

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function applyEdit(node, label, oldStr, newStr) {
  if (node.func.includes(MARKER)) {
    console.log(`  skip     ${label}: already patched`);
    return false;
  }
  const occ = node.func.split(oldStr).length - 1;
  if (occ !== 1) {
    console.error(`ERROR: ${label} anchor ${occ === 0 ? "missing" : "ambiguous"} (${occ}); aborting without writing.`);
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

  const adapter = flows.find((n) => n && n.id === "clsq002adapter");
  const extract = flows.find((n) => n && n.id === "fff002extractquery");
  const prompt = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!adapter || !extract || !prompt) {
    console.error("ERROR: classified adapter, extract-query, or build-prompt not found; aborting.");
    process.exit(2);
  }

  if (adapter.func.includes(MARKER) && prompt.func.includes(MARKER) && extract.func.includes(MARKER)) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const bak = FLOW_PATH + ".bak-advanced-filters-" + stamp;
  fs.copyFileSync(FLOW_PATH, bak);
  console.log("backup: " + bak);

  let changed = false;
  changed = applyEdit(adapter, "clsq002adapter (capture filters)", ADAPTER_OLD, ADAPTER_NEW) || changed;
  changed = applyEdit(extract, "fff002extractquery (capture filters)", EXTRACT_OLD, EXTRACT_NEW) || changed;
  changed = applyEdit(prompt, "fff006buildprompt (apply filters)", PROMPT_OLD, PROMPT_NEW) || changed;

  if (!changed) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  console.log("Done. Advanced query filters applied.");
}

main();

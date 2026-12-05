#!/usr/bin/env node
/**
 * Restore the structured sources passthrough + relevance ranking in
 * appliance/ragtiny.json so the frontend Grok-style sources drawer/pill
 * works for normal RAG answers (not just the deterministic billing path).
 *
 * Background: the build-prompt node only ever set msg.direct_sources on the
 * billing-total branch, and the format-response node emitted
 *   sources: Array.isArray(msg.direct_sources) ? ... : undefined
 * so every regular query returned NO sources[] array. The UI therefore had
 * nothing to render a pill from and fell back to the raw "Sources: ..." line
 * embedded in the answer text. The BFF/UI half (enrichSources, cleanupAnswer,
 * SourceDrawer, download route) is already present and waiting for the array.
 *
 * Two edits:
 *   1. fff006buildprompt: after building `limited` (the per-source-capped
 *      context set), record msg.retrieved_sources_scored = best score per
 *      source, sorted desc. Uses the vector cosine score (_vecScore) with a
 *      fallback to the raw Qdrant score.
 *   2. fff008formatresponse: choose which sources to surface, in priority:
 *        a. msg.direct_sources (deterministic billing path), else
 *        b. model-cited <used>...</used> filenames intersected with the
 *           scored set (stripped from the visible answer), else
 *        c. dynamic top-N: sources scoring >= 75% of the best, capped at 5,
 *           with a final fallback to the top 5 retrieved sources.
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF) so only the two target nodes change.
 *
 * Idempotent: re-running detects the markers and exits 0.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// ---- Edit 1: fff006buildprompt -- score sources from the included context -

const OLD_LIMITED =
  "  if (c <= MAX_PER_SOURCE) limited.push(r);\n}";

const NEW_LIMITED =
  OLD_LIMITED +
  "\n// [source-relevance] best score per source from the included context\n" +
  "{\n" +
  "  const _ss = new Map();\n" +
  "  for (const _r of limited) {\n" +
  "    const _src = (_r.payload && _r.payload.source) ? _r.payload.source : 'unknown';\n" +
  "    let _v = Number(_r._vecScore);\n" +
  "    if (!Number.isFinite(_v)) _v = Number(_r.score);\n" +
  "    if (!Number.isFinite(_v)) _v = 0;\n" +
  "    if (!_ss.has(_src) || _v > _ss.get(_src)) _ss.set(_src, _v);\n" +
  "  }\n" +
  "  msg.retrieved_sources_scored = Array.from(_ss.entries()).map(function (e) { return { source: e[0], score: e[1] }; }).sort(function (a, b) { return b.score - a.score; });\n" +
  "}";

// ---- Edit 2: fff008formatresponse -- pick + emit relevant sources ----------

const SELECTION_BLOCK =
  "// [source-relevance] surface the most relevant sources for the UI pill/drawer\n" +
  "if (typeof answer === 'string') {\n" +
  "  const _um = answer.match(/<used>([\\s\\S]*?)<\\/used>/i);\n" +
  "  if (_um) {\n" +
  "    msg._usedCited = _um[1].split(',').map(function (s) { return s.trim(); }).filter(Boolean);\n" +
  "    answer = answer.replace(/\\s*<used>[\\s\\S]*?<\\/used>\\s*$/i, '').trimEnd();\n" +
  "  }\n" +
  "}\n" +
  "let _sourcesOut;\n" +
  "if (Array.isArray(msg.direct_sources) && msg.direct_sources.length) {\n" +
  "  _sourcesOut = msg.direct_sources.map(function (s) { return { source: s }; });\n" +
  "} else {\n" +
  "  const _scored = Array.isArray(msg.retrieved_sources_scored) ? msg.retrieved_sources_scored : [];\n" +
  "  let _picked = [];\n" +
  "  if (Array.isArray(msg._usedCited) && msg._usedCited.length && _scored.length) {\n" +
  "    const _allow = new Set(msg._usedCited.map(function (s) { return s.toLowerCase(); }));\n" +
  "    _picked = _scored.filter(function (x) { return _allow.has((x.source || '').toLowerCase()); }).map(function (x) { return x.source; });\n" +
  "  }\n" +
  "  if (!_picked.length && _scored.length) {\n" +
  "    const _best = _scored[0].score || 0;\n" +
  "    const _thresh = _best > 0 ? _best * 0.75 : -Infinity;\n" +
  "    _picked = _scored.filter(function (x) { return (x.score || 0) >= _thresh; }).slice(0, 5).map(function (x) { return x.source; });\n" +
  "    if (!_picked.length) _picked = _scored.slice(0, 5).map(function (x) { return x.source; });\n" +
  "  }\n" +
  "  _sourcesOut = _picked.length ? _picked.map(function (s) { return { source: s }; }) : undefined;\n" +
  "}\n";

const OLD_PAYLOAD =
  "msg.payload = {\n" +
  "    answer,\n" +
  '    model: msg.model || "unknown",\n' +
  "    sources: Array.isArray(msg.direct_sources) ? msg.direct_sources.map(s => ({ source: s })) : undefined,\n" +
  "    token_usage: Object.keys(tokenUsage).length ? tokenUsage : undefined\n" +
  "};";

const NEW_PAYLOAD =
  SELECTION_BLOCK +
  "msg.payload = {\n" +
  "    answer,\n" +
  '    model: msg.model || "unknown",\n' +
  "    sources: _sourcesOut,\n" +
  "    token_usage: Object.keys(tokenUsage).length ? tokenUsage : undefined\n" +
  "};";

// ---- driver ---------------------------------------------------------------

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function replaceOnce(source, oldStr, newStr, label, results) {
  const occ = source.split(oldStr).length - 1;
  if (occ === 0) {
    results.push({ label, status: "anchor-missing" });
    return source;
  }
  if (occ > 1) {
    results.push({ label, status: "ambiguous(" + occ + ")" });
    return source;
  }
  results.push({ label, status: "patched" });
  return source.split(oldStr).join(newStr);
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  const format = flows.find((n) => n && n.id === "fff008formatresponse");
  if (!build || !format) {
    console.error("ERROR: build-prompt or format-response node not found.");
    process.exit(2);
  }

  if (build.func.includes("retrieved_sources_scored") && format.func.includes("_sourcesOut")) {
    console.log("Already patched (sources passthrough present). Nothing to do.");
    return;
  }

  const results = [];
  build.func = replaceOnce(build.func, OLD_LIMITED, NEW_LIMITED, "buildprompt: score sources", results);
  format.func = replaceOnce(format.func, OLD_PAYLOAD, NEW_PAYLOAD, "formatresponse: select + emit sources", results);

  const bad = results.filter((r) => r.status !== "patched");
  if (bad.length) {
    console.error("ERROR: aborting without writing. Problem anchors:");
    for (const r of bad) console.error(`  - ${r.label}: ${r.status}`);
    process.exit(3);
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  for (const r of results) console.log(`  ${r.status.padEnd(8)} ${r.label}`);
  console.log("Done. Restored structured sources passthrough + relevance ranking.");
}

main();

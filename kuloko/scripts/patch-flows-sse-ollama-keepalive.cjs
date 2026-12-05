#!/usr/bin/env node
/**
 * During long Ollama /api/generate calls the SSE stream is silent for minutes.
 * Proxies and the BFF body socket timeout (660s inactivity) can drop the connection
 * before format response emits answer+done. Write SSE comment keepalives every 20s.
 *
 * Idempotent via [sse-ollama-keepalive] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[sse-ollama-keepalive]";

const BUILD_NODE_ID = "fff006buildprompt";
const FORMAT_NODE_ID = "fff008formatresponse";

const KEEPALIVE_FN =
  "function startSseKeepalive(msg) { // " +
  MARKER +
  "\n" +
  "  if (!msg.streamMode || !msg.res || !msg.res._res || msg._sseKeepalive) return;\n" +
  "  msg._sseKeepalive = setInterval(function() {\n" +
  "    try { msg.res._res.write(': keepalive\\n\\n'); } catch (e) {\n" +
  "      clearInterval(msg._sseKeepalive);\n" +
  "      msg._sseKeepalive = null;\n" +
  "    }\n" +
  "  }, 20000);\n" +
  "}\n";

const DASHBOARD_GENERATE_OLD =
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'generating',model:MODEL,mode:'dashboard',ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
  "  }\n" +
  "  return [msg, null];\n" +
  "}\n" +
  "\n" +
  "let ragPrompt;";

const DASHBOARD_GENERATE_NEW =
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'generating',model:MODEL,mode:'dashboard',ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
  "  }\n" +
  "  startSseKeepalive(msg); // " +
  MARKER +
  "\n" +
  "  return [msg, null];\n" +
  "}\n" +
  "\n" +
  "let ragPrompt;";

const DEFAULT_GENERATE_OLD =
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'generating',model:MODEL,mode:mode,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
  "}\n" +
  "return [msg, null];";

const DEFAULT_GENERATE_NEW =
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'generating',model:MODEL,mode:mode,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
  "}\n" +
  "startSseKeepalive(msg); // " +
  MARKER +
  "\n" +
  "return [msg, null];";

const FORMAT_INSERT_OLD =
  "const p = (typeof msg.payload === 'object' && msg.payload !== null) ? msg.payload : {};\n" +
  "// [dashboard-preserve-format]";

const FORMAT_INSERT_NEW =
  "if (msg._sseKeepalive) { // " +
  MARKER +
  " clear\n" +
  "  clearInterval(msg._sseKeepalive);\n" +
  "  msg._sseKeepalive = null;\n" +
  "}\n" +
  "const p = (typeof msg.payload === 'object' && msg.payload !== null) ? msg.payload : {};\n" +
  "// [dashboard-preserve-format]";

function patchBuildPrompt(func) {
  if (func.includes(MARKER)) return func;
  let next = KEEPALIVE_FN + func;
  if (!next.includes(DASHBOARD_GENERATE_OLD)) {
    throw new Error("fff006 dashboard generating anchor missing");
  }
  next = next.replace(DASHBOARD_GENERATE_OLD, DASHBOARD_GENERATE_NEW);
  if (!next.includes(DEFAULT_GENERATE_OLD)) {
    throw new Error("fff006 default generating anchor missing");
  }
  next = next.replace(DEFAULT_GENERATE_OLD, DEFAULT_GENERATE_NEW);
  return next;
}

function patchFormatResponse(func) {
  if (func.includes(MARKER + " clear")) return func;
  if (!func.includes(FORMAT_INSERT_OLD)) {
    throw new Error("fff008formatresponse anchor missing");
  }
  return func.replace(FORMAT_INSERT_OLD, FORMAT_INSERT_NEW);
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const build = flows.find((n) => n && n.id === BUILD_NODE_ID);
  const format = flows.find((n) => n && n.id === FORMAT_NODE_ID);
  if (!build || !format) throw new Error("missing build prompt or format response node");

  const nextBuild = patchBuildPrompt(build.func);
  const nextFormat = patchFormatResponse(format.func);
  let changed = false;

  if (nextBuild !== build.func) {
    build.func = nextBuild;
    changed = true;
    console.log("  updated fff006buildprompt (SSE keepalive during Ollama)");
  }
  if (nextFormat !== format.func) {
    format.func = nextFormat;
    changed = true;
    console.log("  updated fff008formatresponse (clear SSE keepalive)");
  }

  if (!changed) {
    console.log("[patch-flows-sse-ollama-keepalive] already patched.");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-sse-ollama-keepalive] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-sse-ollama-keepalive] FAILED:", err.message);
  process.exit(1);
}

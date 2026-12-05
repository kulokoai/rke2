#!/usr/bin/env node
/**
 * Hybrid/Qdrant steps set msg.url for HTTP request nodes. If left set, fff007
 * Ollama generate POSTs to Qdrant instead of Ollama (no /api/generate in logs).
 * Clear url/method before building the Ollama payload. [clear-url-before-generate]
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[clear-url-before-generate]";

const DASH_IF =
  "  if (msg.streamMode && msg.res && msg.res._res) {\n";
const DASH_OLD =
  "  msg.payload = { model: MODEL, stream: false, format: 'json', options: genOpts, prompt: dashboardPrompt }; // [dashboard-reliability] json\n" +
  DASH_IF;
const DASH_OLD_BROKEN =
  "  msg.payload = { model: MODEL, stream: false, format: 'json', options: genOpts, prompt: dashboardPrompt }; // [dashboard-reliability] json\n  delete msg.url;\n  delete msg.method; // [clear-url-before-generate]  if (msg.streamMode && msg.res && msg.res._res) {\n";
const DASH_OLD_BROKEN2 =
  "  msg.payload = { model: MODEL, stream: false, format: 'json', options: genOpts, prompt: dashboardPrompt }; // [dashboard-reliability] json\n  delete msg.url;\n  delete msg.method;\n" +
  DASH_IF;
const DASH_OLD_NO_MARKER =
  "  delete msg.url;\n  delete msg.method;\n  msg.payload = { model: MODEL, stream: false, format: 'json', options: genOpts, prompt: dashboardPrompt }; // [dashboard-reliability] json\n" +
  DASH_IF;
const DASH_NEW =
  "  delete msg.url;\n  delete msg.method; // " +
  MARKER +
  "\n  msg.payload = { model: MODEL, stream: false, format: 'json', options: genOpts, prompt: dashboardPrompt }; // [dashboard-reliability] json\n" +
  DASH_IF;

const CHAT_OLD =
  "msg.payload = { model: MODEL, stream: false, options: genOpts, prompt: ragPrompt };\n";
const CHAT_NEW =
  "delete msg.url; // " +
  MARKER +
  "\ndelete msg.method;\n" +
  "msg.payload = { model: MODEL, stream: false, options: genOpts, prompt: ragPrompt };\n";

const BUILD_ENTRY_OLD = "delete msg.headers;\nconst rawResult =";
const BUILD_ENTRY_NEW =
  "delete msg.headers;\ndelete msg.url; // " +
  MARKER +
  " entry\ndelete msg.method;\nconst rawResult =";

const PARSE_HYBRID_TAIL =
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:pts.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n}\nreturn msg;";
const PARSE_HYBRID_NEW =
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:pts.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n}\ndelete msg.url; // " +
  MARKER +
  " hybrid\ndelete msg.method;\nreturn msg;";

function patchBuildPrompt(func) {
  let next = func;
  let changed = false;

  if (next.includes(BUILD_ENTRY_OLD) && !next.includes(MARKER + " entry")) {
    next = next.replace(BUILD_ENTRY_OLD, BUILD_ENTRY_NEW);
    changed = true;
  }

  if (next.includes(DASH_OLD_BROKEN)) {
    next = next.replace(DASH_OLD_BROKEN, DASH_NEW);
    changed = true;
  } else if (next.includes(DASH_OLD_BROKEN2)) {
    next = next.replace(DASH_OLD_BROKEN2, DASH_NEW);
    changed = true;
  } else if (next.includes(DASH_OLD_NO_MARKER)) {
    next = next.replace(DASH_OLD_NO_MARKER, DASH_NEW);
    changed = true;
  } else if (next.includes(DASH_OLD) && !next.includes(MARKER)) {
    next = next.replace(DASH_OLD, DASH_NEW);
    changed = true;
  }

  if (next.includes(CHAT_OLD) && !next.includes(MARKER)) {
    next = next.replace(CHAT_OLD, CHAT_NEW);
    changed = true;
  }

  if (!changed) return null;
  return next;
}

function patchParseHybrid(func) {
  if (func.includes(MARKER + " hybrid")) return null;
  if (!func.includes(PARSE_HYBRID_TAIL)) return null;
  return func.replace(PARSE_HYBRID_TAIL, PARSE_HYBRID_NEW);
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!build) throw new Error("missing fff006buildprompt");
  const parseHybrid = flows.find((n) => n && n.id === "fff005parsehybrid");

  let any = false;
  const buildPatched = patchBuildPrompt(build.func);
  if (buildPatched) {
    build.func = buildPatched;
    any = true;
  }
  if (parseHybrid) {
    const parsePatched = patchParseHybrid(parseHybrid.func);
    if (parsePatched) {
      parseHybrid.func = parsePatched;
      any = true;
    }
  }

  if (!any) {
    console.log("[patch-flows-clear-url-before-generate] already patched.");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-clear-url-before-generate] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-clear-url-before-generate] FAILED:", err.message);
  process.exit(1);
}

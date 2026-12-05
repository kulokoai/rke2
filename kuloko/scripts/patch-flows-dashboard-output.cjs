#!/usr/bin/env node
/**
 * Port dashboard output_format handling from flows.json into appliance/ragtiny.json.
 * Without this, UI "Dashboard" output sends output_format=dashboard but Node-RED
 * still runs the default chat prompt and returns prose ("Based on the..."), which
 * the UI cannot JSON-parse as a dashboard.
 *
 * Idempotent via [dashboard-output] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const RAGTINY_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const FLOWS_PATH = path.resolve(__dirname, "..", "flows.json");
const MARKER = "[dashboard-output]";

function findNode(flows, id) {
  return flows.find((n) => n && n.id === id);
}

function extractDashboardFormatPrefix(flowsFunc) {
  const start = flowsFunc.indexOf("const isDashboard = msg.output_format === 'dashboard';");
  const end = flowsFunc.indexOf("\n\nlet answer = '';");
  if (start < 0 || end < 0 || end <= start) {
    throw new Error("Could not extract dashboard format-response block from flows.json");
  }
  return flowsFunc.slice(start, end);
}

function sanitizeDashboardGenerateBlock(block) {
  return block.replace(
    "msg.requestTimeout = 120000;",
    "msg.requestTimeout = parseInt((env.get('QUERY_TIMEOUT_GENERATE_MS') || '600000').toString(), 10);"
  );
}

function patchExtractQuery(func) {
  if (func.includes(MARKER)) return null;

  if (!func.includes("msg.query_opts = {};")) {
    console.warn("  skip fff002extractquery: anchor missing");
    return null;
  }

  let next = func.replace(
    "msg.query_opts = {};",
    "msg.query_opts = {};\nmsg.output_format = 'default'; // " + MARKER
  );

  next = next.replace(
    "  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n} else {",
    "  const of = (inPayload.output_format || inPayload.outputFormat || '').toString().toLowerCase();\n  if (of === 'dashboard') msg.output_format = 'dashboard';\n  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n} else {"
  );

  next = next.replace(
    "  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n}\n\nmsg.query = (msg.query || '').toString().trim()",
    "  msg.output_format = 'default';\n  msg.query_opts.vector_store = 'general';\n  msg.query_opts.chat_model = '14b';\n}\n\nif (msg.output_format === 'dashboard') {\n  const preStrip = (msg.query || '').toString();\n  const stripped = preStrip.replace(/\\n+You are a dashboard generator\\.[\\s\\S]*$/i, '').trim();\n  if (stripped !== preStrip.trim()) node.warn('" +
      MARKER +
      " stripped legacy dashboard schema block before embedding');\n  msg.query = stripped;\n}\n\nmsg.query = (msg.query || '').toString().trim()"
  );

  return next;
}

function patchHybridTopK(func) {
  if (func.includes(MARKER + " isDashboard")) return null;
  if (!func.includes("const opts = msg.query_opts || {};")) return null;

  let next = func.replace(
    "const opts = msg.query_opts || {};\n// [single-stack]",
    "const opts = msg.query_opts || {};\nconst isDashboard = msg.output_format === 'dashboard'; // " +
      MARKER +
      "\n// [single-stack]"
  );

  next = next.replace(
    "const topK = reqTopK || envTopK;",
    "let topK = reqTopK || envTopK;\nif (isDashboard && topK < 60) topK = 60;"
  );

  return next;
}

function patchBuildPrompt(func, flowsBuildFunc) {
  if (func.includes(MARKER + " dashboard branch")) return null;

  let next = func.replace(
    "const isBillingTotal = /(how much|total|sum|overall|combined|grand total)/.test(qLower) && /(bill|billed|billing|invoice|amount|due)/.test(qLower);",
    "const isDashboard = msg.output_format === 'dashboard'; // " +
      MARKER +
      "\nconst isBillingTotal = !isDashboard && /(how much|total|sum|overall|combined|grand total)/.test(qLower) && /(bill|billed|billing|invoice|amount|due)/.test(qLower);"
  );

  if (!next.includes(MARKER + " genOpts")) {
    next = next.replace(
      "if (cm === '14b') {\n  genOpts.num_predict = Math.max(numPredict, 360);\n  genOpts.temperature = 0.25;\n  genOpts.top_p = 0.9;\n  genOpts.repeat_penalty = 1.05;\n}\n\nif (isBillingTotal) {",
      "if (cm === '14b') {\n  genOpts.num_predict = Math.max(numPredict, 360);\n  genOpts.temperature = 0.25;\n  genOpts.top_p = 0.9;\n  genOpts.repeat_penalty = 1.05;\n}\n\nif (isDashboard) { // " +
        MARKER +
        " genOpts\n  maxCtxChars = Math.min(maxCtxChars, 10000);\n  genOpts.temperature = 0.2;\n  genOpts.num_predict = 1500;\n  genOpts.num_ctx = Math.max(genOpts.num_ctx || 0, 6144);\n}\n\nif (isBillingTotal) {"
    );
  }

  if (!next.includes("if (isDashboard && results.length === 0)")) {
    next = next.replace(
      "if (!isBillingTotal && results.length === 0) {",
      "if (!isBillingTotal && !isDashboard && results.length === 0) {\n  msg.direct_answer = 'No matching documents.';\n  return [null, msg];\n}\nif (isDashboard && results.length === 0) { // " +
        MARKER +
        "\n  msg.direct_answer = JSON.stringify({ type: 'dashboard', id: 'dash-empty', title: 'No matching documents', executiveSummary: 'No documents in the index matched this question.', widgets: [{ id: 'w-empty', type: 'text', title: 'No data', content: 'No matching documents were found for this dashboard request.' }], layout: { type: 'grid', columns: 1 } });\n  msg.dashboard_id = 'dash-empty';\n  return [null, msg];\n}\nif (!isBillingTotal && results.length === 0) {"
    );
  }

  next = next.replace(
    "if (!msg._hybridSparseQuery && !isBillingTotal && results.length > 0) {",
    "if (!msg._hybridSparseQuery && !isDashboard && !isBillingTotal && results.length > 0) {"
  );

  const ragPromptIdx = flowsBuildFunc.indexOf("let ragPrompt;");
  const searchRegion = ragPromptIdx >= 0 ? flowsBuildFunc.slice(0, ragPromptIdx) : flowsBuildFunc;
  const dashStart = searchRegion.lastIndexOf("if (isDashboard) {");
  if (dashStart < 0) {
    console.warn("  skip fff006buildprompt: dashboard branch not found in flows.json");
    return null;
  }
  const dashEnd = flowsBuildFunc.indexOf("return [msg, null];", dashStart);
  if (dashEnd < 0) {
    console.warn("  skip fff006buildprompt: dashboard branch end not found in flows.json");
    return null;
  }
  let dashBranch = flowsBuildFunc.slice(dashStart, dashEnd + "return [msg, null];".length);
  dashBranch = sanitizeDashboardGenerateBlock(dashBranch);
  if (!dashBranch.trimEnd().endsWith("}")) {
    dashBranch += "\n}";
  }

  next = next.replace(
    "\nlet ragPrompt;\nif (cm === 'deepseek-coder-v2') {",
    "\n" + dashBranch + "\n\nlet ragPrompt;\nif (cm === 'deepseek-coder-v2') {"
  );

  return next;
}

function patchFormatResponse(func, flowsFormatFunc) {
  if (func.includes("const isDashboard = msg.output_format === 'dashboard';")) return null;
  const dashboardPrefix = extractDashboardFormatPrefix(flowsFormatFunc);
  return dashboardPrefix + "\n\n" + func;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const ragtiny = JSON.parse(fs.readFileSync(RAGTINY_PATH, "utf8"));
  let changed = 0;

  const flowsBuild = findNode(flows, "fff006buildprompt");
  const flowsFormat = findNode(flows, "fff008formatresponse");
  if (!flowsBuild || !flowsFormat) {
    console.error("patch-flows-dashboard-output: flows.json missing query nodes");
    process.exit(1);
  }

  const extract = findNode(ragtiny, "fff002extractquery");
  if (extract) {
    const patched = patchExtractQuery(extract.func);
    if (patched) {
      extract.func = patched;
      changed++;
      console.log("  updated fff002extractquery");
    }
  }

  for (const id of ["fff004cbuildhybridquery", "fff004buildqdrantsearch"]) {
    const node = findNode(ragtiny, id);
    if (!node) continue;
    const patched = patchHybridTopK(node.func);
    if (patched) {
      node.func = patched;
      changed++;
      console.log(`  updated ${id}`);
      break;
    }
  }

  const build = findNode(ragtiny, "fff006buildprompt");
  if (build) {
    const patched = patchBuildPrompt(build.func, flowsBuild.func);
    if (patched) {
      build.func = patched;
      changed++;
      console.log("  updated fff006buildprompt");
    }
  }

  const format = findNode(ragtiny, "fff008formatresponse");
  if (format) {
    const patched = patchFormatResponse(format.func, flowsFormat.func);
    if (patched) {
      format.func = patched;
      changed++;
      console.log("  updated fff008formatresponse");
    }
  }

  if (changed === 0) {
    console.log("patch-flows-dashboard-output: already patched, no changes");
    return;
  }

  fs.writeFileSync(RAGTINY_PATH, JSON.stringify(ragtiny, null, 4) + "\n", "utf8");
  console.log(`patch-flows-dashboard-output: updated ragtiny.json (${changed} change(s))`);
}

main();

#!/usr/bin/env node
/**
 * Dashboard + list-intent flow repairs (idempotent):
 * - Fix corrupted listPredict parse line if present
 * - Ensure Ollama format: 'json' on dashboard generate payload
 * - Optional QUERY_NUM_PREDICT_DASHBOARD for dashboard num_predict (default 512)
 * - Chart-compact prompt when user asks for pie/bar chart
 * - Allow dashboard generation with empty retrieval ctx (figures in user question)
 *
 * Markers: [dashboard-reliability]
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[dashboard-reliability]";

const LIST_PREDICT_BROKEN =
  "const listPredict = parseInt((env.get('QUERY_NUM_PREDICT_LIST') || '400').toString(), 10) || .toString(), 10) || 400;";
const LIST_PREDICT_FIXED =
  "const listPredict = parseInt((env.get('QUERY_NUM_PREDICT_LIST') || '400').toString(), 10) || 400;";

const DASH_PAYLOAD_OLD =
  "msg.payload = { model: MODEL, stream: false, options: genOpts, prompt: dashboardPrompt };";
const DASH_PAYLOAD_NEW =
  "msg.payload = { model: MODEL, stream: false, format: 'json', options: genOpts, prompt: dashboardPrompt }; // " +
  MARKER +
  " json";

const GEN_OPTS_OLD =
  "if (isDashboard) { // [dashboard-output] genOpts\n" +
  "  maxCtxChars = Math.min(maxCtxChars, 12000);\n" +
  "  genOpts.temperature = 0.2;\n" +
  "  genOpts.num_predict = 1500;\n" +
  "  genOpts.num_ctx = Math.max(genOpts.num_ctx || 0, 6144);\n" +
  "}";

const GEN_OPTS_NEW =
  "if (isDashboard) { // [dashboard-output] genOpts\n" +
  "  maxCtxChars = Math.min(maxCtxChars, 12000);\n" +
  "  genOpts.temperature = 0.2;\n" +
  "  genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD') || '512').toString(), 10) || 512; // " +
  MARKER +
  "\n" +
  "  genOpts.num_ctx = Math.max(genOpts.num_ctx || 0, 6144);\n" +
  "}";

const GEN_OPTS_800 =
  "  genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD') || '800').toString(), 10) || 800; // " +
  MARKER;

const GEN_OPTS_512 =
  "  genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD') || '512').toString(), 10) || 512; // " +
  MARKER;

const CTX_BLOCK_OLD =
  'const ctx = chunks.join("\\n\\n---\\n\\n");\\n' +
  "if (!ctx) {\\n" +
  "  if (cmEarly === 'deepseek-coder-v2' && hasInlineContext) {\\n" +
  "    ctx = '';\\n" +
  "  } else {\\n" +
  "    msg.direct_answer = 'No matching documents.';\\n" +
  "    return [null, msg];\\n" +
  "  }\\n" +
  "}";

const CTX_BLOCK_NEW =
  'let ctx = chunks.join("\\n\\n---\\n\\n"); // ' +
  MARKER +
  " empty-ctx\\n" +
  "if (!ctx) {\\n" +
  "  if (isDashboard || (cmEarly === 'deepseek-coder-v2' && hasInlineContext)) {\\n" +
  "    ctx = '';\\n" +
  "  } else {\\n" +
  "    msg.direct_answer = 'No matching documents.';\\n" +
  "    return [null, msg];\\n" +
  "  }\\n" +
  "}";

const CHART_COMPACT_ANCHOR = "  msg.dashboard_id = dashId;";
const CHART_COMPACT_OLD =
  CHART_COMPACT_ANCHOR +
  "\\n  msg.requestTimeout = parseInt((env.get('QUERY_TIMEOUT_GENERATE_MS') || '600000').toString(), 10);\\n  let dashboardPrompt = [";

const CHART_COMPACT_NEW =
  CHART_COMPACT_ANCHOR +
  "\\n  msg.requestTimeout = parseInt((env.get('QUERY_TIMEOUT_GENERATE_MS') || '600000').toString(), 10);\\n  const isChartDashboard = /(pie\\\\s*chart|bar\\\\s*chart|pie-chart|bar-chart|as a pie|as a bar|in a pie|in a bar)/i.test(qLower); // " +
  MARKER +
  " chart-compact\\n  let dashboardPrompt;\\n  if (isChartDashboard) {\\n    genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD_CHART') || '1200').toString(), 10) || 1200;\\n    dashboardPrompt = [\\n      'You are a dashboard generator for an on-prem RAG appliance.',\\n      'Output STRICT JSON ONLY. No markdown or code fences.',\\n      'Build ONE chart widget from categories and numeric values in the context and/or user question.',\\n      'Use chartType pie, bar, line, area, doughnut, or radar as requested.',\\n      'Schema: { type: dashboard, id: \\\"' + dashId + '\\\", title, executiveSummary (1 sentence), widgets: [{ id, type: chart, chartType, title, data: [{ category, value }], xKey: category, yKey: value }], layout: { type: grid, columns: 1 } }',\\n      'Top-level id MUST be \\\"' + dashId + '\\\".',\\n      'Context:',\\n      ctx,\\n      '',\\n      'User question: ' + msg.query,\\n      '',\\n      'Return ONLY the JSON object now.'\\n    ].join('\\\\n');\\n  } else {\\n    dashboardPrompt = [";

const CHART_RULE_OLD =
  "    '- For chart widgets, \"data\" is an array of objects, \"xKey\" and \"yKey\" must exist on those objects, and chartType must be one of: bar, line, pie, area, doughnut, radar.',";
const CHART_RULE_NEW =
  "    '- For chart widgets, \"data\" is an array of objects, \"xKey\" and \"yKey\" must exist on those objects, and chartType must be one of: bar, line, pie, area, doughnut, radar.',\n" +
  "    '- When the user asks for a specific chart type (pie, bar, etc.), use that chartType on the primary chart widget.', // " +
  MARKER +
  "\n";

const DASHBOARD_INTENT_OLD =
  "const isDashboard = msg.output_format === 'dashboard'; // [dashboard-output]\n" +
  "const isBillingTotal = !isDashboard && /(how much|total|sum|overall|combined|grand total)/.test(qLower) && /(bill|billed|billing|invoice|amount|due)/.test(qLower);";
const DASHBOARD_INTENT_NEW =
  "const hasDashboardIntent = /(\\bdashboard\\b|pie\\s*chart|bar\\s*chart|line\\s*chart|area\\s*chart|doughnut\\s*chart|radar\\s*chart|pie-chart|bar-chart|as a pie|as a bar|in a pie|in a bar)/i.test(qLower); // " +
  MARKER +
  " intent\n" +
  "const isDashboard = msg.output_format === 'dashboard' || hasDashboardIntent; // [dashboard-output]\n" +
  "if (isDashboard) msg.output_format = 'dashboard'; // " +
  MARKER +
  " intent\n" +
  "const isBillingTotal = !isDashboard && /(how much|total|sum|overall|combined|grand total)/.test(qLower) && /(bill|billed|billing|invoice|amount|due)/.test(qLower);";

function patchBuildPrompt(func) {
  let next = func;
  let changed = false;

  if (next.includes(LIST_PREDICT_BROKEN)) {
    next = next.replace(LIST_PREDICT_BROKEN, LIST_PREDICT_FIXED);
    changed = true;
  }

  if (next.includes(DASHBOARD_INTENT_OLD) && !next.includes(MARKER + " intent")) {
    next = next.replace(DASHBOARD_INTENT_OLD, DASHBOARD_INTENT_NEW);
    changed = true;
  }

  if (next.includes(DASH_PAYLOAD_OLD)) {
    next = next.replace(DASH_PAYLOAD_OLD, DASH_PAYLOAD_NEW);
    changed = true;
  } else if (!next.includes(MARKER + " json") && next.includes("prompt: dashboardPrompt")) {
    next = next.replace(
      /msg\.payload = \{ model: MODEL, stream: false, options: genOpts, prompt: dashboardPrompt \};/,
      DASH_PAYLOAD_NEW
    );
    changed = true;
  }

  if (next.includes(GEN_OPTS_OLD)) {
    next = next.replace(GEN_OPTS_OLD, GEN_OPTS_NEW);
    changed = true;
  } else if (next.includes(GEN_OPTS_800)) {
    next = next.replace(GEN_OPTS_800, GEN_OPTS_512);
    changed = true;
  }

  if (next.includes(CTX_BLOCK_OLD) && !next.includes(MARKER + " empty-ctx")) {
    next = next.replace(CTX_BLOCK_OLD, CTX_BLOCK_NEW);
    changed = true;
  }

  if (next.includes(CHART_COMPACT_OLD) && !next.includes(MARKER + " chart-compact")) {
    next = next.replace(CHART_COMPACT_OLD, CHART_COMPACT_NEW);
    changed = true;
  }

  if (next.includes(CHART_RULE_OLD) && !next.includes(MARKER + " chart-rule")) {
    next = next.replace(CHART_RULE_OLD, CHART_RULE_NEW);
    changed = true;
  }

  if (!changed) return null;
  return next;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!build) throw new Error("missing fff006buildprompt");

  const patched = patchBuildPrompt(build.func);
  if (!patched) {
    console.log("[patch-flows-dashboard-reliability] already patched.");
    return;
  }

  build.func = patched;
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-dashboard-reliability] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-dashboard-reliability] FAILED:", err.message);
  process.exit(1);
}

#!/usr/bin/env node
/**
 * Keep tiny pie/doughnut dashboard requests compact, but allow data-rich
 * bar/line/area chart requests enough context and output budget.
 * Idempotent via [dashboard-reliability] chart-compact-ctx markers.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[dashboard-reliability] chart-compact-ctx";

const EARLY_DECL =
  "const isChartDashboard = isDashboard && " +
  "/(pie\\s*chart|bar\\s*chart|line\\s*chart|area\\s*chart|doughnut\\s*chart|radar\\s*chart|pie-chart|bar-chart|as a pie|as a bar|in a pie|in a bar)/i.test(qLower); " +
  "// " +
  MARKER +
  "\n" +
  "const isCompactChartDashboard = isDashboard && " +
  "/(pie\\s*chart|doughnut\\s*chart|pie-chart|as a pie|in a pie)/i.test(qLower); " +
  "// [dashboard-reliability] data-rich-chart" +
  "\n";

const LIST_ANCHOR = "const isListQuery = !isDashboard && !isBillingTotal &&";

const EARLY_DECL_OLD =
  "const isChartDashboard = isDashboard && " +
  "/(pie\\s*chart|bar\\s*chart|pie-chart|bar-chart|as a pie|as a bar|in a pie|in a bar)/i.test(qLower); " +
  "// " +
  MARKER +
  "\n";

const PER_SOURCE_ANCHOR =
  "if (isListQuery) { maxPerSourceLimit = Math.max(maxPerSourceLimit, 12); } // [query-list-intent] ctx\n";

const CHART_CTX =
  "if (isCompactChartDashboard) {\n" +
  "  maxCtxChars = Math.min(maxCtxChars, 2500);\n" +
  "  maxPerSourceLimit = Math.min(maxPerSourceLimit, 2);\n" +
  "} else if (isChartDashboard) {\n" +
  "  maxCtxChars = Math.min(maxCtxChars, parseInt((env.get('QUERY_MAX_CTX_CHARS') || '12000').toString(), 10) || 12000);\n" +
  "  maxPerSourceLimit = Math.max(maxPerSourceLimit, 12);\n" +
  "} // " +
  MARKER +
  "\n";

const CHART_CTX_OLD =
  "if (isChartDashboard) {\n" +
  "  maxCtxChars = Math.min(maxCtxChars, 2500);\n" +
  "  maxPerSourceLimit = Math.min(maxPerSourceLimit, 2);\n" +
  "} // " +
  MARKER +
  "\n";

const INNER_DECL =
  "  const isChartDashboard = /(pie\\s*chart|bar\\s*chart|pie-chart|bar-chart|as a pie|as a bar|in a pie|in a bar)/i.test(qLower); // [dashboard-reliability] chart-compact\n";

const GEN_ANCHOR =
  "  genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD') || '512').toString(), 10) || 512; // [dashboard-reliability]\n" +
  "  genOpts.num_ctx = Math.max(genOpts.num_ctx || 0, 6144);\n" +
  "}";

const GEN_WITH_CHART =
  "  genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD') || '512').toString(), 10) || 512; // [dashboard-reliability]\n" +
  "  if (isChartDashboard) {\n" +
  "    genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD_CHART') || '1200').toString(), 10) || 1200;\n" +
  "  } // " +
  MARKER +
  " predict\n" +
  "  genOpts.num_ctx = Math.max(genOpts.num_ctx || 0, isCompactChartDashboard ? 4096 : 8192);\n" +
  "}";

const GEN_WITH_CHART_OLD =
  "  genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD') || '512').toString(), 10) || 512; // [dashboard-reliability]\n" +
  "  if (isChartDashboard) {\n" +
  "    genOpts.num_predict = Math.min(genOpts.num_predict, parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD_CHART') || '1200').toString(), 10) || 1200);\n" +
  "  } // " +
  MARKER +
  " predict\n" +
  "  genOpts.num_ctx = Math.max(genOpts.num_ctx || 0, isChartDashboard ? 4096 : 6144);\n" +
  "}";

const DUP_CAP =
  "    genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD_CHART') || '1200').toString(), 10) || 1200;\n";

function patchBuildPrompt(func) {
  let next = func;
  let changed = false;

  if (!next.includes("const isChartDashboard = isDashboard &&") && next.includes(LIST_ANCHOR)) {
    const idx = next.indexOf(LIST_ANCHOR);
    const end = next.indexOf("\n", idx);
    next = next.slice(0, end + 1) + EARLY_DECL + next.slice(end + 1);
    changed = true;
  } else if (next.includes(EARLY_DECL_OLD) && !next.includes("isCompactChartDashboard")) {
    next = next.replace(EARLY_DECL_OLD, EARLY_DECL);
    changed = true;
  }

  if (next.includes(CHART_CTX_OLD)) {
    next = next.replace(CHART_CTX_OLD, CHART_CTX);
    changed = true;
  } else if (!next.includes("isCompactChartDashboard") && next.includes(PER_SOURCE_ANCHOR)) {
    next = next.replace(PER_SOURCE_ANCHOR, PER_SOURCE_ANCHOR + CHART_CTX);
    changed = true;
  }

  if (next.includes(INNER_DECL)) {
    next = next.replace(INNER_DECL, "");
    changed = true;
  }

  if (!next.includes(MARKER + " predict") && next.includes(GEN_ANCHOR)) {
    next = next.replace(GEN_ANCHOR, GEN_WITH_CHART);
    changed = true;
  } else if (next.includes(GEN_WITH_CHART_OLD)) {
    next = next.replace(GEN_WITH_CHART_OLD, GEN_WITH_CHART);
    changed = true;
  }

  const capCount = next.split(DUP_CAP).length - 1;
  if (capCount > 1) {
    next = next.replace(DUP_CAP, "");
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
    console.log("[patch-flows-chart-compact-ctx] already patched.");
    return;
  }

  build.func = patched;
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-chart-compact-ctx] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-chart-compact-ctx] FAILED:", err.message);
  process.exit(1);
}

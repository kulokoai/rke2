#!/usr/bin/env node
/**
 * Chat query UX: emit "generating" before heavy prompt assembly, cap context for
 * normal (non-list) chat, set generate timeout, fix chart-compact genOpts block.
 * Idempotent via [query-generate-early] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[query-generate-early]";

const CTX_DEFAULT_OLD =
  'let maxCtxChars = parseInt((env.get("QUERY_MAX_CTX_CHARS") || "16000").toString(), 10) || 16000;';
const CTX_DEFAULT_NEW =
  'let maxCtxChars = parseInt((env.get("QUERY_MAX_CTX_CHARS") || "8000").toString(), 10) || 8000;';

const CHART_PREDICT_BROKEN =
  "  if (isChartDashboard) {\n  } // [dashboard-reliability] chart-compact-ctx predict\n";
const CHART_PREDICT_FIXED =
  "  if (isChartDashboard) {\n" +
  "    genOpts.num_predict = parseInt((env.get('QUERY_NUM_PREDICT_DASHBOARD_CHART') || '1200').toString(), 10) || 1200;\n" +
  "  } // [dashboard-reliability] chart-compact-ctx predict\n";

const INSERT_AFTER =
  "    return [null, msg];\n  }\n}\n\nconst MAX_PER_SOURCE = parseInt((env.get(\"QUERY_MAX_PER_SOURCE\") || \"4\").toString(), 10) || 4;";

const INSERT_BLOCK =
  "    return [null, msg];\n  }\n}\n\n" +
  "// " +
  MARKER +
  " SSE + tighter chat context\n" +
  "if (!isDashboard && !isBillingTotal && results.length > 0 && msg.streamMode && msg.res && msg.res._res) {\n" +
  "  try {\n" +
  "    msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'generating',model:MODEL,mode:(cm === 'deepseek-coder-v2' ? 'code' : 'default'),ts:Date.now()}) + '\\n\\n');\n" +
  "  } catch (e) {}\n" +
  "}\n" +
  "if (!isDashboard && !isBillingTotal && !msg.requestTimeout) {\n" +
  "  msg.requestTimeout = parseInt((env.get('QUERY_TIMEOUT_GENERATE_MS') || '600000').toString(), 10);\n" +
  "}\n" +
  "if (!isDashboard && !isListQuery) {\n" +
  "  maxCtxChars = Math.min(maxCtxChars, parseInt((env.get('QUERY_MAX_CTX_CHARS') || '8000').toString(), 10) || 8000);\n" +
  "  if (cm === '14b') genOpts.num_ctx = Math.min(genOpts.num_ctx || 8192, 4096);\n" +
  "}\n\n" +
  "const MAX_PER_SOURCE = parseInt((env.get(\"QUERY_MAX_PER_SOURCE\") || \"4\").toString(), 10) || 4;";

function patchBuildPrompt(func) {
  let next = func;
  let changed = false;

  if (next.includes(CTX_DEFAULT_OLD)) {
    next = next.replace(CTX_DEFAULT_OLD, CTX_DEFAULT_NEW);
    changed = true;
  }

  if (next.includes(CHART_PREDICT_BROKEN)) {
    next = next.replace(CHART_PREDICT_BROKEN, CHART_PREDICT_FIXED);
    changed = true;
  }

  if (!next.includes(MARKER) && next.includes(INSERT_AFTER)) {
    next = next.replace(INSERT_AFTER, INSERT_BLOCK);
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
    console.log("[patch-flows-query-generate-early] already patched.");
    return;
  }

  build.func = patched;
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-query-generate-early] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-query-generate-early] FAILED:", err.message);
  process.exit(1);
}

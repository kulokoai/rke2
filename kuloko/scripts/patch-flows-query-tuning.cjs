#!/usr/bin/env node
/**
 * Patch appliance/ragtiny.json so /query generation limits read from Node-RED
 * env vars (set by auto/deploy.sh from auto/custom.conf).
 *
 * Patches fff006buildprompt:
 *   OLLAMA_NUM_CTX, QUERY_NUM_PREDICT, QUERY_NUM_PREDICT_CODE,
 *   QUERY_MAX_CTX_CHARS, QUERY_MAX_PER_SOURCE, QUERY_TEMPERATURE,
 *   QUERY_TEMPERATURE_CODE
 *
 * Run after patch-flows-streaming-ragtiny.cjs (build prompt must exist).
 * Idempotent via [query-tuning] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[query-tuning]";
const BUILD_NODE_ID = "fff006buildprompt";

const GENOPTS_OLD =
  "let maxCtxChars = 16000;\n" +
  "const genOpts = { temperature: 0.1, num_predict: 200, num_ctx: 8192 };\n" +
  "if (cm === 'deepseek-coder-v2') {\n" +
  "  genOpts.num_predict = 1024;\n" +
  "  genOpts.temperature = 0.2;\n" +
  "  genOpts.num_ctx = 8192;\n" +
  "}";

const GENOPTS_NEW =
  "// [query-tuning] generation + RAG context limits (see auto/custom.conf.example)\n" +
  "const numCtx = parseInt((env.get(\"OLLAMA_NUM_CTX\") || \"8192\").toString(), 10) || 8192;\n" +
  "const numPredict = parseInt((env.get(\"QUERY_NUM_PREDICT\") || \"200\").toString(), 10) || 200;\n" +
  "const numPredictCode = parseInt((env.get(\"QUERY_NUM_PREDICT_CODE\") || \"1024\").toString(), 10) || 1024;\n" +
  "const queryTemp = parseFloat((env.get(\"QUERY_TEMPERATURE\") || \"0.1\").toString()) || 0.1;\n" +
  "const queryTempCode = parseFloat((env.get(\"QUERY_TEMPERATURE_CODE\") || \"0.2\").toString()) || 0.2;\n" +
  "let maxCtxChars = parseInt((env.get(\"QUERY_MAX_CTX_CHARS\") || \"16000\").toString(), 10) || 16000;\n" +
  "const genOpts = { temperature: queryTemp, num_predict: numPredict, num_ctx: numCtx };\n" +
  "if (cm === 'deepseek-coder-v2') {\n" +
  "  genOpts.num_predict = numPredictCode;\n" +
  "  genOpts.temperature = queryTempCode;\n" +
  "  genOpts.num_ctx = numCtx;\n" +
  "}";

const MAX_PER_SOURCE_OLD = "const MAX_PER_SOURCE = 4;";
const MAX_PER_SOURCE_NEW =
  "const MAX_PER_SOURCE = parseInt((env.get(\"QUERY_MAX_PER_SOURCE\") || \"4\").toString(), 10) || 4;";

function patchBuildPrompt(func) {
  if (func.includes(MARKER)) return func;

  let out = func;
  if (out.includes(GENOPTS_OLD)) {
    out = out.replace(GENOPTS_OLD, GENOPTS_NEW);
  } else {
    throw new Error("build prompt genOpts block not found; upstream patch changed?");
  }

  if (out.includes(MAX_PER_SOURCE_OLD)) {
    out = out.replace(MAX_PER_SOURCE_OLD, MAX_PER_SOURCE_NEW);
  } else if (!out.includes("QUERY_MAX_PER_SOURCE")) {
    throw new Error("build prompt MAX_PER_SOURCE anchor not found");
  }

  return out;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);
  const build = flows.find((n) => n && n.id === BUILD_NODE_ID);
  if (!build) throw new Error(`missing ${BUILD_NODE_ID}`);

  build.func = patchBuildPrompt(build.func);

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-query-tuning] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-query-tuning] patched appliance/ragtiny.json");
  console.log("  - fff006buildprompt: env-driven num_ctx, num_predict, context cap");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-query-tuning] FAILED:", err.message);
  process.exit(1);
}

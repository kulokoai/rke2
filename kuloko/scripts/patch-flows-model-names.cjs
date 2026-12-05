#!/usr/bin/env node
/**
 * Patch appliance/ragtiny.json so Ollama model names read from Node-RED env.
 *
 * Env: OLLAMA_EMBED_MODEL, OLLAMA_CHAT_MODEL_GENERAL, OLLAMA_CHAT_MODEL_PHI4,
 * OLLAMA_CHAT_MODEL_CODE
 *
 * Must run after patch-flows-streaming-ragtiny.cjs (which resets extract query).
 * Idempotent via [model-names] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[model-names]";

const EXTRACT_ANCHORS = [
  'msg.payload = { model: "nomic-embed-text:137m-v1.5-fp16", prompt: msg.query };',
  'msg.payload = { model: "nomic-embed-text", prompt: msg.query };'
];

const EXTRACT_REPLACEMENT =
  "const embedModel = (env.get(\"OLLAMA_EMBED_MODEL\") || \"nomic-embed-text:137m-v1.5-fp16\").toString();\n" +
  "msg.payload = { model: embedModel, prompt: msg.query };";

const BUILD_OLD =
  'let MODEL = "qwen2.5:14b-instruct-q4_K_M";\n' +
  "const cm = (opts.chat_model || '').toString().toLowerCase();\n" +
  'if (cm === \'14b\') MODEL = "qwen2.5:14b-instruct-q4_K_M";\n' +
  'else if (cm === \'deepseek-coder-v2\') MODEL = "deepseek-coder-v2:16b-lite-instruct-q4_K_M";';

const BUILD_NEW =
  "// [model-names] Ollama chat model tags from env\n" +
  'const chatGeneral = (env.get("OLLAMA_CHAT_MODEL_GENERAL") || "qwen2.5:14b-instruct-q4_K_M").toString();\n' +
  'const chatPhi4 = (env.get("OLLAMA_CHAT_MODEL_PHI4") || "phi4:14b-q4_K_M").toString();\n' +
  'const chatCode = (env.get("OLLAMA_CHAT_MODEL_CODE") || "qwen2.5-coder:14b-instruct-q5_K_M").toString();\n' +
  "let MODEL = chatGeneral;\n" +
  "const cm = (opts.chat_model || '').toString().toLowerCase();\n" +
  "if (cm === '14b' || cm === chatGeneral.toLowerCase() || cm === 'qwen' || cm === 'qwen2.5' || cm === 'qwen2.5:14b-instruct-q4_k_m') MODEL = chatGeneral;\n" +
  "else if (cm === 'phi4' || cm === 'phi4:14b' || cm === chatPhi4.toLowerCase() || cm === 'phi4:14b-q4_k_m') MODEL = chatPhi4;\n" +
  "else if (cm === 'deepseek-coder-v2') MODEL = chatCode;";

const EMBED_MODEL_LITERALS = [
  'model: "nomic-embed-text:137m-v1.5-fp16"',
  'model: "nomic-embed-text"'
];

function patchExtractQuery(func) {
  if (func.includes("embedModel")) return func;
  if (func.includes("OLLAMA_EMBED_MODEL") && func.includes("prompt: msg.query")) return func;
  for (const anchor of EXTRACT_ANCHORS) {
    if (func.includes(anchor)) {
      return func.replace(anchor, EXTRACT_REPLACEMENT);
    }
  }
  throw new Error("extract query embed payload anchor not found");
}

function patchBuildPrompt(func) {
  if (func.includes("chatGeneral") && func.includes("let MODEL = chatGeneral")) {
    let out = func;
    if (!out.includes('const chatPhi4 = (env.get("OLLAMA_CHAT_MODEL_PHI4")')) {
      out = out.replace(
        'const chatCode = (env.get("OLLAMA_CHAT_MODEL_CODE")',
        'const chatPhi4 = (env.get("OLLAMA_CHAT_MODEL_PHI4") || "phi4:14b-q4_K_M").toString();\nconst chatCode = (env.get("OLLAMA_CHAT_MODEL_CODE")'
      );
    }
    const oldGeneralOnly =
      "if (cm === '14b') MODEL = chatGeneral;\n" +
      "else if (cm === 'deepseek-coder-v2') MODEL = chatCode;";
    const newSelectable =
      "if (cm === '14b' || cm === chatGeneral.toLowerCase() || cm === 'qwen' || cm === 'qwen2.5' || cm === 'qwen2.5:14b-instruct-q4_k_m') MODEL = chatGeneral;\n" +
      "else if (cm === 'phi4' || cm === 'phi4:14b' || cm === chatPhi4.toLowerCase() || cm === 'phi4:14b-q4_k_m') MODEL = chatPhi4;\n" +
      "else if (cm === 'deepseek-coder-v2') MODEL = chatCode;";
    if (out.includes(oldGeneralOnly)) {
      out = out.replace(oldGeneralOnly, newSelectable);
    }
    if (!out.includes(MARKER)) {
      const anchor = 'const chatGeneral = (env.get("OLLAMA_CHAT_MODEL_GENERAL")';
      if (out.includes(anchor)) {
        out = out.replace(anchor, "// [model-names] Ollama chat model tags from env\n" + anchor);
      }
    }
    return out;
  }
  if (!func.includes(BUILD_OLD)) {
    throw new Error("build prompt MODEL block not found");
  }
  return func.replace(BUILD_OLD, BUILD_NEW);
}

function patchExtractSelectedModel(func) {
  if (!func || func.includes("[model-select] preserve chat_model")) return func;
  const oldSingle =
    "  // [single-stack] general index + Qwen only\n" +
    "  const of = (inPayload.output_format || inPayload.outputFormat || '').toString().toLowerCase();\n" +
    "  if (of === 'dashboard') msg.output_format = 'dashboard';\n" +
    "  msg.query_opts.vector_store = 'general';\n" +
    "  msg.query_opts.chat_model = '14b';";
  const newSingle =
    "  // [single-stack] general index + selected chat model\n" +
    "  const of = (inPayload.output_format || inPayload.outputFormat || '').toString().toLowerCase();\n" +
    "  if (of === 'dashboard') msg.output_format = 'dashboard';\n" +
    "  msg.query_opts.vector_store = 'general';\n" +
    "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString(); // [model-select] preserve chat_model\n" +
    "  msg.query_opts.chat_model = cm || 'qwen2.5:14b-instruct-q4_K_M';";
  if (func.includes(oldSingle)) return func.replace(oldSingle, newSingle);
  const oldLine = "  msg.query_opts.chat_model = '14b';";
  if (func.includes(oldLine)) {
    return func.replace(
      oldLine,
      "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString(); // [model-select] preserve chat_model\n" +
        "  msg.query_opts.chat_model = cm || 'qwen2.5:14b-instruct-q4_K_M';"
    );
  }
  return func;
}

function patchEmbedPayloadLiterals(func) {
  if (!func.includes("embedModel") && EMBED_MODEL_LITERALS.some((lit) => func.includes(lit))) {
    for (const lit of EMBED_MODEL_LITERALS) {
      func = func.replace(
        new RegExp(lit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
        'model: (env.get("OLLAMA_EMBED_MODEL") || "nomic-embed-text:137m-v1.5-fp16").toString()'
      );
    }
  }
  return func;
}

function patchEmbedErrorMessage(func) {
  return func.replace(
    /Check nomic-embed-text[^']* is pulled/g,
    'Check OLLAMA_EMBED_MODEL is pulled'
  );
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);

  const extract = flows.find((n) => n && n.id === "fff002extractquery");
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  const qdrantBuild = flows.find((n) => n && n.id === "fff004buildqdrantsearch");
  if (!extract || !build) throw new Error("missing extract query or build prompt node");

  extract.func = patchExtractQuery(extract.func);
  extract.func = patchExtractSelectedModel(extract.func);
  build.func = patchBuildPrompt(build.func);
  if (qdrantBuild) qdrantBuild.func = patchEmbedErrorMessage(qdrantBuild.func);

  for (const node of flows) {
    if (!node || node.type !== "function" || typeof node.func !== "string") continue;
    node.func = patchEmbedPayloadLiterals(node.func);
  }

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-model-names] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-model-names] patched appliance/ragtiny.json");
  console.log("  - fff002extractquery, fff006buildprompt, ingest embed payloads");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-model-names] FAILED:", err.message);
  process.exit(1);
}

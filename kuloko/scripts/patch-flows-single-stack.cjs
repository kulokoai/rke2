#!/usr/bin/env node
/**
 * Single-stack RAG: one collection (rag-docs), user-selectable general chat
 * models, one pending queue. Disables code-index routing while keeping the
 * general ingest pipeline intact.
 *
 * Idempotent via [single-stack] marker on patched nodes.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[single-stack]";

function findNode(flows, id) {
  return flows.find((node) => node && node.id === id);
}

function patchUploadRoute(node) {
  if (!node || node.func.includes(MARKER)) return false;
  const anchor =
    "const targetIsCode = isCode || isCodeExt;\n\nconst pendingDir = targetIsCode ? '/mnt/data/shared/rag-files/pending-code' : '/mnt/data/shared/rag-files/pending';";
  if (!node.func.includes(anchor)) return false;
  node.func = node.func.replace(
    anchor,
    "// [single-stack] all uploads use the general pending queue\n" +
      "const targetIsCode = false;\n\nconst pendingDir = '/mnt/data/shared/rag-files/pending';"
  );
  node.name = "route landing (general)";
  return true;
}

function patchExtractQuery(node) {
  if (!node) return false;
  if (node.func.includes("[single-stack] general index + selected chat model")) return false;
  if (node.func.includes(MARKER)) {
    const current =
      "  // [single-stack] general index + Qwen only\n" +
      "  msg.query_opts.vector_store = 'general';\n" +
      "  msg.query_opts.chat_model = '14b';";
    const selected =
      "  // [single-stack] general index + selected chat model\n" +
      "  msg.query_opts.vector_store = 'general';\n" +
      "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString();\n" +
      "  msg.query_opts.chat_model = cm || 'qwen2.5:14b-instruct-q4_K_M';";
    if (!node.func.includes(current)) return false;
    node.func = node.func.replace(current, selected);
    return true;
  }
  const old =
    "  const vs = (inPayload.vector_store || inPayload.vectorStore || 'general').toString().toLowerCase();\n" +
    "  msg.query_opts.vector_store = (vs === 'code') ? 'code' : 'general';\n" +
    "  if (vs === 'code') {\n" +
    "    msg.query_opts.chat_model = 'deepseek-coder-v2';\n" +
    "  } else {\n" +
    "    msg.query_opts.chat_model = '14b';\n" +
    "  }\n" +
    "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString().toLowerCase();\n" +
    "  if (cm === '14b' || cm === 'deepseek-coder-v2') msg.query_opts.chat_model = cm;";
  const replacement =
    "  // [single-stack] general index + selected chat model\n" +
    "  msg.query_opts.vector_store = 'general';\n" +
    "  const cm = (inPayload.chat_model || inPayload.chatModel || '').toString();\n" +
    "  msg.query_opts.chat_model = cm || 'qwen2.5:14b-instruct-q4_K_M';";
  if (!node.func.includes(old)) return false;
  node.func = node.func.replace(old, replacement);
  return true;
}

function patchQdrantCollection(node) {
  if (!node || node.func.includes(MARKER)) return false;
  let changed = false;
  if (node.func.includes("msg.qdrant_collection = (opts.vector_store === 'code') ? 'rag-code' : 'rag-docs';")) {
    node.func = node.func.replace(
      "msg.qdrant_collection = (opts.vector_store === 'code') ? 'rag-code' : 'rag-docs';",
      "// [single-stack]\nmsg.qdrant_collection = 'rag-docs';"
    );
    changed = true;
  }
  if (node.func.includes("const collection = (opts.vector_store === 'code') ? 'rag-code' : 'rag-docs';")) {
    node.func = node.func.replace(
      "const collection = (opts.vector_store === 'code') ? 'rag-code' : 'rag-docs';",
      "// [single-stack]\nconst collection = 'rag-docs';"
    );
    changed = true;
  }
  return changed;
}

function patchKickPoll(node) {
  if (!node || node.func.includes(MARKER)) return false;
  if (!Array.isArray(node.wires) || !node.wires[0]) return false;
  const before = JSON.stringify(node.wires[0]);
  node.wires[0] = node.wires[0].filter((id) => id !== "code002ls");
  return before !== JSON.stringify(node.wires[0]);
}

function patchCodePoll(node) {
  if (!node || node.func.includes(MARKER)) return false;
  if (node.type !== "inject") return false;
  node.repeat = "";
  node.crontab = "";
  node.once = false;
  node.func = "// [single-stack] code ingest poll disabled\nreturn null;";
  node.name = "Poll pending-code/ (disabled)";
  return true;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  if (patchUploadRoute(findNode(flows, "ooo006postlanding"))) {
    changed++;
    console.log("  - ooo006postlanding: general pending only");
  }

  if (patchExtractQuery(findNode(flows, "fff002extractquery"))) {
    changed++;
    console.log("  - fff002extractquery: general + selected chat model");
  }

  for (const id of ["fff004buildqdrantsearch", "fff004cbuildhybridquery"]) {
    if (patchQdrantCollection(findNode(flows, id))) {
      changed++;
      console.log(`  - ${id}: rag-docs only`);
    }
  }

  if (patchKickPoll(findNode(flows, "ingest001kickpoll"))) {
    changed++;
    console.log("  - ingest001kickpoll: stop kicking code poll");
  }

  if (patchCodePoll(findNode(flows, "code001inject"))) {
    changed++;
    console.log("  - code001inject: disabled");
  }

  if (changed === 0) {
    console.log("[patch-flows-single-stack] already applied or anchors missing");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`[patch-flows-single-stack] OK (${changed} change(s))`);
}

main();

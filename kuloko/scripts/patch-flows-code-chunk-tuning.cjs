#!/usr/bin/env node
/**
 * Patch code-aware chunking (code008chunk) to read chunk sizes from Node-RED env.
 *
 * Env: INGEST_CODE_CHUNK_MAX_CHARS, INGEST_CODE_CHUNK_OVERLAP_CHARS,
 *      INGEST_CODE_CHUNK_DUAL_MAX_CHARS
 *
 * Idempotent via [code-chunk-tuning] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const NODE_ID = "code008chunk";
const MARKER = "[code-chunk-tuning]";

const OLD_BLOCK =
  "const MAX = 3000;\nconst OVERLAP = 400;\nconst blocks = text.split";

const NEW_BLOCK =
  "// [code-chunk-tuning] env-driven code chunk sizes\n" +
  "const MAX = parseInt((env.get(\"INGEST_CODE_CHUNK_MAX_CHARS\") || \"3000\").toString(), 10) || 3000;\n" +
  "const OVERLAP = parseInt((env.get(\"INGEST_CODE_CHUNK_OVERLAP_CHARS\") || \"400\").toString(), 10) || 400;\n" +
  "const codeDualMax = parseInt((env.get(\"INGEST_CODE_CHUNK_DUAL_MAX_CHARS\") || \"12000\").toString(), 10) || 12000;\n" +
  "const blocks = text.split";

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const node = flows.find((n) => n && n.id === NODE_ID);
  if (!node) throw new Error(`missing ${NODE_ID}`);

  if (node.func.includes(MARKER)) {
    console.log("[patch-flows-code-chunk-tuning] no changes (already patched).");
    return;
  }
  if (!node.func.includes(OLD_BLOCK)) {
    throw new Error("code chunk anchor not found; upstream flow changed?");
  }

  let func = node.func.replace(OLD_BLOCK, NEW_BLOCK);
  func = func.split("text.length <= 12000").join("text.length <= codeDualMax");

  node.func = func;
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-code-chunk-tuning] patched code-aware chunking node");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-code-chunk-tuning] FAILED:", err.message);
  process.exit(1);
}

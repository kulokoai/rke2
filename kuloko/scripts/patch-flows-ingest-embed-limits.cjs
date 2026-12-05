#!/usr/bin/env node
/**
 * Patch appliance/ragtiny.json so ingest embed truncation uses Node-RED env.
 * Replaces hardcoded `const EMBED_MAX_CHARS = 6000` in function nodes.
 * Ingest batch accumulators are owned by patch-flows-ingest-throughput.cjs.
 *
 * Idempotent — skips nodes already using INGEST_EMBED_MAX_CHARS.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "INGEST_EMBED_MAX_CHARS";
const OLD = "const EMBED_MAX_CHARS = 6000;";
const NEW =
  "const EMBED_MAX_CHARS = parseInt((env.get(\"INGEST_EMBED_MAX_CHARS\") || \"6000\").toString(), 10) || 6000;";

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const node of flows) {
    if (!node || node.type !== "function" || typeof node.func !== "string") continue;
    if (!node.func.includes(OLD)) continue;
    if (node.func.includes(MARKER)) continue;
    node.func = node.func.split(OLD).join(NEW);
    changed += 1;
    console.log(`  ${node.id} (${node.name || "function"}): EMBED_MAX_CHARS -> env`);
  }

  if (changed === 0) {
    console.log("[patch-flows-ingest-embed-limits] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log(`[patch-flows-ingest-embed-limits] patched ${changed} node(s)`);
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-ingest-embed-limits] FAILED:", err.message);
  process.exit(1);
}

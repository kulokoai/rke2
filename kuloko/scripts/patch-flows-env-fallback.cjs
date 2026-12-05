#!/usr/bin/env node
/**
 * Node-RED env.get() can return undefined even when k8s env vars are set.
 * Fall back to process.env for callback/token telemetry secrets and BFF URL.
 * Idempotent via [env-fallback] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[env-fallback]";

const REPLACEMENTS = [
  [
    "const secret = env.get('INGESTION_CALLBACK_SECRET');",
    "const secret = env.get('INGESTION_CALLBACK_SECRET') || process.env.INGESTION_CALLBACK_SECRET;"
  ],
  [
    "const bffBase = (env.get('BFF_CALLBACK_URL') || 'http://rag-ui.rag.svc.cluster.local:3000').replace(/\\/$/, '');",
    "const bffBase = (env.get('BFF_CALLBACK_URL') || process.env.BFF_CALLBACK_URL || 'http://rag-ui.rag.svc.cluster.local:3000').replace(/\\/$/, '');"
  ]
];

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const node of flows) {
    if (node.type !== "function" || typeof node.func !== "string") continue;
    if (node.func.includes(MARKER)) continue;
    if (!node.func.includes("INGESTION_CALLBACK_SECRET") && !node.func.includes("BFF_CALLBACK_URL")) {
      continue;
    }

    let func = node.func;
    for (const [from, to] of REPLACEMENTS) {
      if (func.includes(from)) {
        func = func.replaceAll(from, to);
      }
    }
    if (func === node.func) continue;
    node.func = `// ${MARKER}\n` + func;
    changed += 1;
  }

  if (changed === 0) {
    console.log("[patch-flows-env-fallback] already applied or no targets");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`[patch-flows-env-fallback] OK (${changed} nodes patched)`);
}

main();

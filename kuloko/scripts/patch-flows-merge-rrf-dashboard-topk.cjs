#!/usr/bin/env node
/**
 * Dashboard retrieval: RRF merge must not slice below dashboard topK floor (60).
 * Idempotent via [merge-rrf-dashboard-topk] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[merge-rrf-dashboard-topk]";

const OLD =
  "const reqTopK = parts[0]?.query_opts?.top_k;\n" +
  "const topK = (Number.isFinite(reqTopK) && reqTopK > 0) ? Math.min(Math.max(reqTopK, 30), 300) : 150;\n" +
  "msg.payload = { result: merged.slice(0, topK) };";

const NEW =
  "const reqTopK = parts[0]?.query_opts?.top_k;\n" +
  "const dashOut = parts[0] && parts[0].output_format === 'dashboard';\n" +
  "let topK = (Number.isFinite(reqTopK) && reqTopK > 0) ? Math.min(Math.max(reqTopK, 30), 300) : 150;\n" +
  "if (dashOut && topK < 60) topK = 60; // " +
  MARKER +
  "\n" +
  "msg.payload = { result: merged.slice(0, topK) };";

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const merge = flows.find((n) => n && n.id === "fff005_merge_rrf");
  if (!merge) throw new Error("missing fff005_merge_rrf");

  if (merge.func.includes(MARKER)) {
    console.log("[patch-flows-merge-rrf-dashboard-topk] already patched.");
    return;
  }
  if (!merge.func.includes(OLD)) {
    throw new Error("merge RRF topK anchor not found");
  }

  merge.func = merge.func.replace(OLD, NEW);
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-merge-rrf-dashboard-topk] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-merge-rrf-dashboard-topk] FAILED:", err.message);
  process.exit(1);
}

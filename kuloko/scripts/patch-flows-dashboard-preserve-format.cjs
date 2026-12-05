#!/usr/bin/env node
/**
 * Preserve msg.output_format through hybrid RRF join so Dashboard mode is not
 * lost before fff006buildprompt (which otherwise runs default chat).
 *
 * Idempotent via [dashboard-preserve-format] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[dashboard-preserve-format]";

const MERGE_ANCHOR =
  "if (parts[0] && parts[0].req) msg.req = parts[0].req;\nif (msg.streamMode && msg.res && msg.res._res) {";

const MERGE_INSERT =
  "if (parts[0] && parts[0].req) msg.req = parts[0].req;\n" +
  "// " +
  MARKER +
  "\n" +
  "if (parts[0] && parts[0].output_format) msg.output_format = parts[0].output_format;\n" +
  "if (msg.streamMode && msg.res && msg.res._res) {";

const FORMAT_ANCHOR =
  "func\": \"const isDashboard = msg.output_format === 'dashboard';\\n\\nif (isDashboard) {";

function patchMerge(func) {
  if (func.includes(MARKER)) return func;
  if (!func.includes(MERGE_ANCHOR)) {
    console.warn("  skip fff005_merge_rrf: anchor missing");
    return func;
  }
  return func.replace(MERGE_ANCHOR, MERGE_INSERT);
}

function patchFormatResponse(func) {
  if (func.includes(MARKER)) return func;
  const dashboardStart = "const isDashboard = msg.output_format === 'dashboard';";
  if (!func.includes(dashboardStart)) {
    console.warn("  skip fff008formatresponse: dashboard anchor missing");
    return func;
  }
  if (func.includes("const p = (typeof msg.payload === 'object'")) {
    return func.replace(
      dashboardStart,
      "const p = (typeof msg.payload === 'object' && msg.payload !== null) ? msg.payload : {};\n// " +
        MARKER +
        "\n" +
        dashboardStart
    );
  }
  return func;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  const merge = flows.find((n) => n && n.id === "fff005_merge_rrf");
  if (merge) {
    const next = patchMerge(merge.func);
    if (next !== merge.func) {
      merge.func = next;
      changed++;
      console.log("  updated fff005_merge_rrf");
    }
  }

  const format = flows.find((n) => n && n.id === "fff008formatresponse");
  if (format) {
    const next = patchFormatResponse(format.func);
    if (next !== format.func) {
      format.func = next;
      changed++;
      console.log("  updated fff008formatresponse");
    }
  }

  if (changed === 0) {
    console.log("patch-flows-dashboard-preserve-format: already patched or anchors missing");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-dashboard-preserve-format: updated ragtiny.json (${changed} change(s))`);
}

main();

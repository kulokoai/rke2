#!/usr/bin/env node
/**
 * Keep the build-prompt context separator valid JavaScript.
 *
 * A previous flow rewrite produced chunks.join("<literal newlines>"), which
 * Node-RED rejects with "SyntaxError: Invalid or unexpected token" before the
 * query can emit the generating stage. [buildprompt-separator]
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[buildprompt-separator]";

const BAD_SEPARATOR =
  'chunks.join("\n\n---\n\n"); // [dashboard-reliability] empty-ctx';
const GOOD_SEPARATOR =
  'chunks.join("\\n\\n---\\n\\n"); // [dashboard-reliability] empty-ctx // ' +
  MARKER;
const GOOD_SEPARATOR_NO_MARKER =
  'chunks.join("\\n\\n---\\n\\n"); // [dashboard-reliability] empty-ctx';

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!build) throw new Error("missing fff006buildprompt");

  if (build.func.includes(MARKER)) {
    console.log("[patch-flows-buildprompt-separator] already patched.");
    return;
  }

  if (build.func.includes(BAD_SEPARATOR)) {
    build.func = build.func.replace(BAD_SEPARATOR, GOOD_SEPARATOR);
  } else if (build.func.includes(GOOD_SEPARATOR_NO_MARKER)) {
    build.func = build.func.replace(GOOD_SEPARATOR_NO_MARKER, GOOD_SEPARATOR);
  } else {
    throw new Error("build prompt separator anchor not found");
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-buildprompt-separator] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-buildprompt-separator] FAILED:", err.message);
  process.exit(1);
}

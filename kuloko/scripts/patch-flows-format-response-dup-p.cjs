#!/usr/bin/env node
/**
 * fff008formatresponse had duplicate `const p` (dashboard-preserve-format patch +
 * original chat block) — invalid JS for chat answers after generate.
 * Idempotent via [format-response-dup-p] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[format-response-dup-p]";

const TOP_OLD =
  "const p = (typeof msg.payload === 'object' && msg.payload !== null) ? msg.payload : {};\n// [dashboard-preserve-format]";
const TOP_NEW =
  "let p = (typeof msg.payload === 'object' && msg.payload !== null) ? msg.payload : {};\n// [dashboard-preserve-format]\n// " +
  MARKER +
  "\n";

const CHAT_OLD =
  "return msg;\n}\n\nconst p = (typeof msg.payload === 'object' && msg.payload !== null) ? msg.payload : {};\nlet answer = '';";
const CHAT_NEW =
  "return msg;\n}\n\np = (typeof msg.payload === 'object' && msg.payload !== null) ? msg.payload : {};\nlet answer = '';";

function patchFormat(func) {
  if (func.includes(MARKER)) return null;
  if (!func.includes(TOP_OLD) || !func.includes(CHAT_OLD)) {
    throw new Error("fff008formatresponse anchors missing");
  }
  return func.replace(TOP_OLD, TOP_NEW).replace(CHAT_OLD, CHAT_NEW);
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const format = flows.find((n) => n && n.id === "fff008formatresponse");
  if (!format) throw new Error("missing fff008formatresponse");

  const patched = patchFormat(format.func);
  if (!patched) {
    console.log("[patch-flows-format-response-dup-p] already patched.");
    return;
  }

  format.func = patched;
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-format-response-dup-p] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-format-response-dup-p] FAILED:", err.message);
  process.exit(1);
}

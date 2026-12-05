#!/usr/bin/env node
/**
 * Align cb_emit HTTP timeout with rag-ui SQLite busy_timeout (30s) plus headroom.
 * Without this, callbacks drop with "Callback dropped after 5 attempts: timeout"
 * while the BFF waits on SQLite write locks.
 *
 * Idempotent via [callback-timeout-45s] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[callback-timeout-45s]";

const OLD_TIMEOUT = "req.setTimeout(10000, () => { fail('timeout'); req.destroy(); });";
const NEW_TIMEOUT =
  "    // [callback-timeout-45s] match rag-ui SQLite busy window under ingest load\n" +
  "    req.setTimeout(45000, () => { fail('timeout'); req.destroy(); });";

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const node = flows.find((n) => n && n.id === "cb_emit");
  if (!node || typeof node.func !== "string") {
    throw new Error("cb_emit node not found");
  }

  if (node.func.includes(MARKER)) {
    console.log("[patch-flows-callback-timeout] no changes (already patched).");
    return;
  }

  if (!node.func.includes(OLD_TIMEOUT)) {
    if (node.func.includes("req.setTimeout(45000")) {
      console.log("[patch-flows-callback-timeout] timeout already 45s.");
      return;
    }
    throw new Error("cb_emit timeout anchor not found");
  }

  node.func = node.func.replace(OLD_TIMEOUT, NEW_TIMEOUT);
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-callback-timeout] patched cb_emit to 45s");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-callback-timeout] FAILED:", err.message);
  process.exit(1);
}

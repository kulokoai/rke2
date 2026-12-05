#!/usr/bin/env node
/**
 * Harden Node-RED ingestion callbacks.
 *
 * The callback emitter can be called many times during split-PDF ingestion.
 * Always drain HTTP responses and enforce a per-request timeout so sockets do
 * not pile up and starve later callbacks.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[callback-reliability]";

const OLD_BLOCK =
  "    const req = lib.request({\n" +
  "      method: 'POST',\n" +
  "      hostname: url.hostname,\n" +
  "      port: url.port || (url.protocol === 'https:' ? 443 : 80),\n" +
  "      path: url.pathname,\n" +
  "      headers: {\n" +
  "        'Content-Type': 'application/json',\n" +
  "        'Content-Length': Buffer.byteLength(body),\n" +
  "        'X-Signature': sig,\n" +
  "        'X-Ingestion-Source': 'node-red'\n" +
  "      }\n" +
  "    }, (res) => {\n" +
  "      if (res.statusCode === 204 || res.statusCode === 200) return;\n" +
  "      if (res.statusCode === 401) { node.error('Callback 401 — secret mismatch?'); return; }\n" +
  "      retry('upstream ' + res.statusCode);\n" +
  "    });\n" +
  "    req.on('error', (err) => retry(err.message));\n" +
  "    req.write(body);\n" +
  "    req.end();";

const NEW_BLOCK =
  "    // [callback-reliability] drain responses and bound callback socket lifetime\n" +
  "    let settled = false;\n" +
  "    function fail(reason) {\n" +
  "      if (settled) return;\n" +
  "      settled = true;\n" +
  "      retry(reason);\n" +
  "    }\n" +
  "    const req = lib.request({\n" +
  "      method: 'POST',\n" +
  "      hostname: url.hostname,\n" +
  "      port: url.port || (url.protocol === 'https:' ? 443 : 80),\n" +
  "      path: url.pathname,\n" +
  "      headers: {\n" +
  "        'Content-Type': 'application/json',\n" +
  "        'Content-Length': Buffer.byteLength(body),\n" +
  "        'X-Signature': sig,\n" +
  "        'X-Ingestion-Source': 'node-red'\n" +
  "      }\n" +
  "    }, (res) => {\n" +
  "      res.resume();\n" +
  "      if (res.statusCode === 204 || res.statusCode === 200) { settled = true; return; }\n" +
  "      if (res.statusCode === 401) { settled = true; node.error('Callback 401 — secret mismatch?'); return; }\n" +
  "      fail('upstream ' + res.statusCode);\n" +
  "    });\n" +
  "    req.setTimeout(10000, () => { fail('timeout'); req.destroy(); });\n" +
  "    req.on('error', (err) => fail(err && err.message ? err.message : String(err)));\n" +
  "    req.write(body);\n" +
  "    req.end();";

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const node = flows.find((n) => n && n.id === "cb_emit");
  if (!node || typeof node.func !== "string") {
    throw new Error("cb_emit node not found");
  }

  if (node.func.includes(MARKER)) {
    console.log("[patch-flows-callback-reliability] no changes (already patched).");
    return;
  }

  if (!node.func.includes(OLD_BLOCK)) {
    throw new Error("cb_emit HTTP request block anchor not found");
  }

  node.func = node.func.replace(OLD_BLOCK, NEW_BLOCK);
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-callback-reliability] patched cb_emit");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-callback-reliability] FAILED:", err.message);
  process.exit(1);
}

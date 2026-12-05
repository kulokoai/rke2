#!/usr/bin/env node
/**
 * Apply /query HTTP request timeouts from deploy env to ragtiny.json nodes.
 *
 * Env (milliseconds):
 *   QUERY_TIMEOUT_EMBED_MS     default 180000
 *   QUERY_TIMEOUT_QDRANT_MS    default 60000
 *   QUERY_TIMEOUT_GENERATE_MS  default 600000
 *
 * Run after patch-flows-streaming-ragtiny.cjs. Re-applies on every deploy so
 * custom.conf changes take effect without editing flow JSON by hand.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const TIMEOUTS = {
  fff003ollamaembed: process.env.QUERY_TIMEOUT_EMBED_MS || "180000",
  fff005qdrantsearch: process.env.QUERY_TIMEOUT_QDRANT_MS || "60000",
  fff005qdrantsearch_kw: process.env.QUERY_TIMEOUT_QDRANT_MS || "60000",
  fff007ollamagenerate: process.env.QUERY_TIMEOUT_GENERATE_MS || "600000"
};

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const [id, msRaw] of Object.entries(TIMEOUTS)) {
    const ms = parseInt(msRaw.toString(), 10);
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new Error(`invalid timeout for ${id}: ${msRaw}`);
    }
    const node = flows.find((n) => n && n.id === id);
    if (!node) continue;
    if (node.timeout === ms) continue;
    console.log(`  ${id}: timeout ${node.timeout ?? "unset"} -> ${ms}`);
    node.timeout = ms;
    changed += 1;
  }

  const embed = flows.find((n) => n && n.id === "fff003ollamaembed");
  if (embed) {
    embed.senderr = true;
    embed.wires = embed.wires || [[], []];
    if (!embed.wires[1]) embed.wires[1] = [];
    if (!embed.wires[1].includes("fff008formatresponse")) {
      embed.wires[1].push("fff008formatresponse");
    }
  }

  const gen = flows.find((n) => n && n.id === "fff007ollamagenerate");
  if (gen) {
    gen.senderr = true;
    gen.wires = gen.wires || [[], []];
    if (!gen.wires[1]) gen.wires[1] = [];
    if (!gen.wires[1].includes("fff008formatresponse")) {
      gen.wires[1].push("fff008formatresponse");
    }
  }

  if (changed === 0) {
    console.log("[patch-flows-http-timeouts] no changes (already at target timeouts).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log(`[patch-flows-http-timeouts] updated ${changed} node(s)`);
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-http-timeouts] FAILED:", err.message);
  process.exit(1);
}

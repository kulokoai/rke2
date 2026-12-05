#!/usr/bin/env node
/**
 * Remove tenant-specific vendor names from billing-total source filter.
 * Idempotent via [billing-generic-source] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[billing-generic-source]";
const OLD = "/(invoice|inv|remittance|statement|microzen|msi)/i";
const NEW =
  "/(invoice|inv|remittance|statement)/i; // " + MARKER;

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!build) throw new Error("missing fff006buildprompt");

  if (build.func.includes(MARKER) || !build.func.includes(OLD)) {
    console.log("[patch-flows-billing-generic-source] already patched or anchor missing.");
    return;
  }

  build.func = build.func.replace(OLD, NEW);
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-billing-generic-source] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-billing-generic-source] FAILED:", err.message);
  process.exit(1);
}

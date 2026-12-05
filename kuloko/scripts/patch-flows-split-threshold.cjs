#!/usr/bin/env node
/**
 * 32-page PDFs must split per-page before ingest (PDF_SPLIT_MIN_PAGES=25).
 * - Default fallback in flow code: 25 not 80
 * - Split when pages >= minPages (not > only)
 *
 * Idempotent via [split-threshold-25] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[split-threshold-25]";

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const node = flows.find((n) => n && n.id === "ppp001splitpdf");
  if (!node || typeof node.func !== "string") {
    throw new Error("ppp001splitpdf not found");
  }

  let func = node.func;
  if (func.includes(MARKER)) {
    console.log("[patch-flows-split-threshold] no changes (already patched).");
    return;
  }

  func = func.replace(
    /parseInt\(\(env\.get\("PDF_SPLIT_MIN_PAGES"\) \|\| "80"\)\.toString\(\), 10\) \|\| 80\)/,
    'parseInt((env.get("PDF_SPLIT_MIN_PAGES") || "25").toString(), 10) || 25)'
  );
  func = func.replace(/pages > minPages/g, "pages >= minPages");

  if (!func.includes("pages >= minPages")) {
    throw new Error("split threshold anchor not found");
  }

  node.func = func.includes(MARKER)
    ? func
    : func.replace(
        "const mode = (env.get(\"PDF_PAGE_SPLIT\")",
        `// ${MARKER}\nconst mode = (env.get("PDF_PAGE_SPLIT")`
      );
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-split-threshold] patched ppp001splitpdf");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-split-threshold] FAILED:", err.message);
  process.exit(1);
}

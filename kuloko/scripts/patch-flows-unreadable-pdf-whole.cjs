#!/usr/bin/env node
/**
 * An unreadable PDF is queued WHOLE, so the extractor reports its failure —
 * instead of being split into nothing and hanging at "processing" forever.
 *
 * THE DEFECT (seen with windows-client/testdata corrupt.pdf, 2026-10-06):
 * `conditional PDF split or queue` (ppp001splitpdf) asks `qpdf --show-npages`
 * how long the PDF is. For a damaged file ("can't find startxref", "unable to
 * find trailer dictionary") qpdf fails, and the catch branch chose to SPLIT.
 * `qpdf --split-pages` cannot split a file it cannot read either, so the split
 * produced ZERO page files (`propagated meta for corrupt.pdf-page-*.pdf`
 * matched nothing). Nothing reached `pending/`, nothing reached the
 * extractor, and therefore nothing ever reached `nf005failreport` — the node
 * that reports `extract_failed` and lets kuloko-api record a terminal state.
 * The document sat at "processing" indefinitely, and Kuloko Prep (which waits
 * for a terminal state by design) showed "Sent — waiting" forever.
 *
 * THE FIX: when qpdf cannot inspect the PDF, queue it whole. A readable-but-
 * odd PDF then extracts normally; an unreadable one fails in the extractor,
 * which already reports `extract_failed` -> kuloko-api moves it to failed/ and
 * records the terminal state. Splitting was only ever an optimisation for
 * LONG PDFs, and a file whose length cannot be read is not known to be long.
 *
 * Scope: this changes only the inspect-failed branch, in the default
 * "conditional" mode. PDF_PAGE_SPLIT=always still splits unconditionally (an
 * explicit operator choice, not the default).
 *
 * Idempotent: a second run reports "already applied" and writes nothing.
 * Writes a timestamped backup of appliance/ragtiny.json before changing it
 * (CLAUDE.md §7.4). Refuses — rather than guessing — if the node or the exact
 * branch it replaces is not found.
 *
 * Apply: node scripts/patch-flows-unreadable-pdf-whole.cjs
 *        then restart Node-RED (it re-seeds flows from ragtiny.json on start):
 *        docker compose -p kuloko restart node-red
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const SPLIT_NODE_ID = "ppp001splitpdf";
const MARKER = "[unreadable-pdf-whole]";

const BEFORE =
  '        node.warn("[pdf-conditional-split] pdf inspect failed, splitting: " + (e.message || e));\n' +
  "        doSplit = true;\n";

const AFTER =
  `        // ${MARKER} qpdf cannot read it, so it cannot split it either: a split\n` +
  "        // here produced zero pages and the document hung at \"processing\".\n" +
  "        // Queue it whole; the extractor reports any failure (extract_failed).\n" +
  `        node.warn("${MARKER} pdf unreadable by qpdf, queuing whole: " + (e.message || e));\n` +
  "        doSplit = false;\n";

function main() {
  const raw = fs.readFileSync(FLOWS_PATH, "utf8");
  const flows = JSON.parse(raw);
  const node = flows.find((n) => n.id === SPLIT_NODE_ID);
  if (!node || typeof node.func !== "string") {
    console.error(`patch-flows-unreadable-pdf-whole: node ${SPLIT_NODE_ID} not found — nothing changed`);
    process.exit(1);
  }
  if (node.func.includes(MARKER)) {
    console.log("patch-flows-unreadable-pdf-whole: already applied — nothing changed");
    return;
  }
  const count = node.func.split(BEFORE).length - 1;
  if (count !== 1) {
    console.error(
      `patch-flows-unreadable-pdf-whole: expected exactly one inspect-failed branch, found ${count} — ` +
        "the node has changed shape; nothing changed. Re-read the node before patching."
    );
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${FLOWS_PATH}.bak-unreadable-pdf-whole-${stamp}`;
  fs.writeFileSync(backup, raw);

  node.func = node.func.replace(BEFORE, AFTER);
  // ragtiny.json stores non-ASCII as \uXXXX escapes; JSON.stringify would
  // write the raw characters and churn every unrelated line that has one.
  // Re-escape so the diff is exactly this patch.
  const out = JSON.stringify(flows, null, 4).replace(
    /[\u007f-￿]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")
  );
  fs.writeFileSync(FLOWS_PATH, out + "\n", "utf8");
  console.log(`patch-flows-unreadable-pdf-whole: applied (backup: ${path.basename(backup)})`);
  console.log("  Restart Node-RED to load it: docker compose -p kuloko restart node-red");
}

main();

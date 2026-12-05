#!/usr/bin/env node
/**
 * WP-UX3-alpha — hollow documents terminate as no_content, not finalized.
 *
 * A document whose extracted markdown is nothing but image/figure placeholders
 * produced no retrievable text, yet reported "Indexed - N chunks, searchable".
 * This adds ONE condition to "extract + chunk" (0ef066d25335f7f2), beside the
 * existing !text.trim() branch, setting the same msg._ingestSkipEmpty flag — so
 * the skip route, the skipped_empty terminal status, the no_content event,
 * WP-UX1's locked wording and UX1-zeta's filter are all inherited unchanged.
 * No UI change, no second predicate.
 *
 * The placeholder string is OURS. Docling runs image_export_mode = EMBEDDED and
 * emits '![Image](data:image/png;base64,...)'; the substitution immediately
 * above the inserted block rewrites the data URI to '[image omitted]'. The
 * check must therefore sit AFTER that substitution — which is also why the
 * match is deterministic rather than a heuristic on someone else's output.
 *
 * The block mirrors the two-pass OCR structure exactly: on the fast pass a
 * placeholder-only result routes to the OCR retry, and only an OCR pass that is
 * still placeholder-only is called hollow. Without that, this would
 * short-circuit the retry for any all-figure document over
 * DOCLING_OCR_RETRY_MIN_CHARS.
 *
 * MUST run after patch-flows-ingest-skip-empty.cjs (whose branch it sits below).
 *
 * Idempotent via the [ux3-hollow] marker. Timestamped backup.
 * Deploy: docker compose -p kuloko restart node-red
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const EXTRACT_CHUNK_NODE_ID = "0ef066d25335f7f2";
const MARKER = "[ux3-hollow]";

// The substitution line the detector must follow. Matched literally so the
// script fails loudly if patch-flows-ingest-skip-empty.cjs or the chunk-headings
// patch ever move it.
const ANCHOR =
  'text = text.replace(/data:image\\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\\r\\n]+/g, "[image omitted]");';

const DETECTOR = `
// ${MARKER} every non-empty line IS a placeholder => nothing retrievable.
// The short form above is ours (Docling emits the picture inline under
// image_export_mode=EMBEDDED), so this match is exact, not heuristic. The
// <!-- ... --> forms are docling-core's own markers, carried defensively for
// the day image_export_mode or the enrichment flags change. A chunk holding a
// placeholder AND prose never matches: the test is anchored per line.
function ux3IsPlaceholderOnly(s) {
    const lines = s.split("\\n").map(l => l.trim()).filter(Boolean);
    if (!lines.length) return false;
    return lines.every(l =>
        /^!\\[[^\\]]*\\]\\(\\[image omitted\\]\\)$/.test(l) ||
        /^<!--\\s*image\\s*-->$/.test(l) ||
        /^<!--\\s*formula-not-decoded\\s*-->$/.test(l));
}
if (ux3IsPlaceholderOnly(text)) {
    if (twoPass && attempt !== "ocr") {
        return routeOcrRetry("placeholder-only text on fast pass");
    }
    // ${MARKER} OCR ran and still found nothing but figures: not a failure,
    // and not searchable content either. Same terminal path as a blank page.
    node.warn("${MARKER} no extractable text, image placeholders only: " + filename);
    msg._ingestSkipEmpty = true;
    return [null, null, msg];
}
`;

function main() {
  if (!fs.existsSync(FLOWS_PATH)) {
    console.error("patch-flows-ux3-hollow: missing", FLOWS_PATH);
    process.exit(1);
  }

  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const extract = flows.find((n) => n && n.id === EXTRACT_CHUNK_NODE_ID);

  if (!extract || typeof extract.func !== "string") {
    console.error(
      "patch-flows-ux3-hollow: extract+chunk node", EXTRACT_CHUNK_NODE_ID, "not found"
    );
    process.exit(1);
  }

  if (extract.func.includes(MARKER)) {
    console.log("patch-flows-ux3-hollow: already patched, no changes");
    return;
  }

  if (!extract.func.includes("msg._ingestSkipEmpty")) {
    console.error(
      "patch-flows-ux3-hollow: skip-empty branch absent — run " +
        "patch-flows-ingest-skip-empty.cjs first"
    );
    process.exit(1);
  }

  const at = extract.func.indexOf(ANCHOR);
  if (at === -1) {
    console.error(
      "patch-flows-ux3-hollow: data-URI substitution line not found; the node " +
        "changed shape and the detector would land in the wrong place"
    );
    process.exit(1);
  }
  if (extract.func.indexOf(ANCHOR, at + 1) !== -1) {
    console.error("patch-flows-ux3-hollow: substitution line appears more than once");
    process.exit(1);
  }

  const cut = at + ANCHOR.length;
  extract.func = extract.func.slice(0, cut) + "\n" + DETECTOR + extract.func.slice(cut);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const bak = `${FLOWS_PATH}.bak-ux3-hollow-${stamp}`;
  fs.copyFileSync(FLOWS_PATH, bak);
  console.log(`  backup: ${path.basename(bak)}`);

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-ux3-hollow: patched ${EXTRACT_CHUNK_NODE_ID} (${MARKER}).`);
}

main();

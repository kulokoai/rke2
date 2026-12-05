#!/usr/bin/env node
/**
 * Mixed PDF ingest: figure-heavy / multi-page docs must not index as one thin chunk.
 *
 * 1. pi apply — reject PyMuPDF fast-path when img_coverage is high or extracted
 *    text is thin vs page count (falls through to Docling).
 * 2. extract + chunk — page-aware Docling OCR retry (not just flat 80-char floor).
 *
 * Env (auto/16-node-red.yaml, auto/17b-pre-ingest.yaml):
 *   PRE_INGEST_FASTPATH_MAX_IMG_COVERAGE=0.15
 *   PRE_INGEST_FASTPATH_MIN_CHARS_PER_PAGE=400
 *   DOCLING_OCR_RETRY_MIN_CHARS_PER_PAGE=400
 *   PDF_SPLIT_MIN_PAGES=25
 *
 * Idempotent via [mixed-pdf-ingest] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const EXTRACT_CHUNK_NODE_ID = "0ef066d25335f7f2";
const PI_APPLY_NODE_ID = "preingest_apply";
const MARKER = "[mixed-pdf-ingest]";

const OCR_RETRY_BLOCK = `const minChars = parseInt((env.get("DOCLING_OCR_RETRY_MIN_CHARS") || "80").toString(), 10);
const minCharsPerPage = parseInt((env.get("DOCLING_OCR_RETRY_MIN_CHARS_PER_PAGE") || "400").toString(), 10);
const profilePages = parseInt(((msg._preProfile && msg._preProfile.pages) || 0).toString(), 10);
function ocrRetryMinTotal() {
  if (profilePages > 1) return Math.max(minChars, profilePages * minCharsPerPage);
  return minChars;
}`;

const OCR_RETRY_CHECK = `const ocrMin = ocrRetryMinTotal();
if (twoPass && attempt !== "ocr" && text.trim().length < ocrMin) {
    return routeOcrRetry("thin text (" + text.trim().length + " < " + ocrMin + ", pages=" + profilePages + ") on fast pass");
}`;

const PI_APPLY_FASTPATH_GUARD = `  const maxImgCov = parseFloat((env.get("PRE_INGEST_FASTPATH_MAX_IMG_COVERAGE") || "0.15").toString());
  const minPerPage = parseInt((env.get("PRE_INGEST_FASTPATH_MIN_CHARS_PER_PAGE") || "400").toString(), 10);
  const imgCov = (resp.signals && resp.signals.img_coverage != null) ? Number(resp.signals.img_coverage) : 0;
  const profilePages = parseInt((resp.pages || 0).toString(), 10);
  const minTotalForPages = profilePages > 1 ? Math.max(FP_MIN, profilePages * minPerPage) : FP_MIN;
  if (md && md.trim().length >= FP_MIN && imgCov < maxImgCov && md.trim().length >= minTotalForPages) {`;

function patchExtractChunk(func) {
  if (func.includes(MARKER)) {
    console.log("  extract+chunk: already patched");
    return func;
  }
  let next = func;
  next = next.replace(
    /const minChars = parseInt\(\(env\.get\("DOCLING_OCR_RETRY_MIN_CHARS"\)[^;]+;\nconst twoPass/,
    `${OCR_RETRY_BLOCK}\nconst twoPass`
  );
  next = next.replace(
    /if \(twoPass && attempt !== "ocr" && text\.trim\(\)\.length < minChars\) \{\n    return routeOcrRetry\("thin text \("[^)]+\)[^}]+\}\n/,
    `${OCR_RETRY_CHECK}\n`
  );
  if (!next.includes("ocrRetryMinTotal")) {
    throw new Error("extract+chunk: could not apply OCR retry patch");
  }
  return next.replace(
    'msg.source_file = filename;',
    `${MARKER}\nmsg.source_file = filename;`
  );
}

function patchPiApply(func) {
  if (func.includes(MARKER)) {
    console.log("  pi apply: already patched");
    return func;
  }
  let next = func.replace(
    /if \(md && md\.trim\(\)\.length >= FP_MIN\) \{/,
    `${PI_APPLY_FASTPATH_GUARD}`
  );
  if (!next.includes("minTotalForPages")) {
    throw new Error("pi apply: could not apply fast-path guard");
  }
  return next.replace(
    "// [pre-ingest] restore raw bytes",
    `// ${MARKER}\n// [pre-ingest] restore raw bytes`
  );
}

function main() {
  const raw = fs.readFileSync(FLOWS_PATH, "utf8");
  const flows = JSON.parse(raw);
  let changed = 0;

  for (const node of flows) {
    if (node.id === EXTRACT_CHUNK_NODE_ID && node.type === "function") {
      const patched = patchExtractChunk(node.func);
      if (patched !== node.func) {
        node.func = patched;
        changed++;
        console.log("  patched extract + chunk (+ OCR retry)");
      }
    }
    if (node.id === PI_APPLY_NODE_ID && node.type === "function") {
      const patched = patchPiApply(node.func);
      if (patched !== node.func) {
        node.func = patched;
        changed++;
        console.log("  patched pi apply (fast-path guards)");
      }
    }
  }

  if (changed === 0) {
    console.log("patch-flows-mixed-pdf-ingest: no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-mixed-pdf-ingest: updated ${changed} node(s) in ragtiny.json`);
}

main();

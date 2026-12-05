#!/usr/bin/env node
/**
 * Phase 1 ingest-latency fixes in appliance/ragtiny.json (see also the
 * matching sidecar change in pre-ingest/server.py):
 *
 * 1. preingest_apply ("pi apply"): allow the pre-ingest FAST-PATH for
 *    multi-page born-digital PDFs BELOW the page-split threshold.
 *    Previously any profilePages > 1 was forced to Docling "for per-page
 *    indexing" — but the flow only page-splits PDFs at >= PDF_SPLIT_MIN_PAGES
 *    (default 25); smaller PDFs are ingested whole either way, so the gate
 *    only added a full Docling convert (+ status polling, + possible OCR
 *    retry) with zero indexing benefit. The per-page thin-text quality guard
 *    (minPerPage chars/page) is preserved.
 *
 * 2. extract + chunk ("extract + chunk (+ OCR retry)"): skip the THIN-TEXT
 *    OCR retry when the pre-ingest profiler positively said needs_ocr=false
 *    (born-digital). A second full Docling OCR pass cannot recover more text
 *    from a born-digital document; sparse pages (title/graphic pages) were
 *    paying a 2x Docling cost for nothing. The retry still fires when: the
 *    profiler said needs_ocr, the profile is absent (sidecar down), or the
 *    fast pass returned NO text at all (conservative empty-text case).
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// ---- Edit 1: pi apply — page gate tied to the split threshold --------------

const OLD_GATE =
  "  const profilePages = parseInt((resp.pages || 0).toString(), 10);\n" +
  "  const minTotalForPages = profilePages > 1 ? Math.max(FP_MIN, profilePages * minPerPage) : FP_MIN;\n" +
  '  if (profilePages > 1) {\n' +
  '    node.warn("[pre-ingest] multi-page PDF -> docling (split required for per-page indexing): " + (msg.filename || "?"));\n' +
  "  } else if (md && md.trim().length >= FP_MIN && imgCov < maxImgCov && md.trim().length >= minTotalForPages) {";

const NEW_GATE =
  "  const profilePages = parseInt((resp.pages || 0).toString(), 10);\n" +
  "  const minTotalForPages = profilePages > 1 ? Math.max(FP_MIN, profilePages * minPerPage) : FP_MIN;\n" +
  "  // [fastpath-multipage] PDFs below the split threshold are ingested whole\n" +
  "  // either way (no per-page indexing), so born-digital ones may fast-path.\n" +
  '  const splitMinPages = Math.max(1, parseInt((env.get("PDF_SPLIT_MIN_PAGES") || "25").toString(), 10) || 25);\n' +
  "  if (profilePages >= splitMinPages) {\n" +
  '    node.warn("[pre-ingest] large multi-page PDF (" + profilePages + " pages >= split threshold " + splitMinPages + ") -> docling: " + (msg.filename || "?"));\n' +
  "  } else if (md && md.trim().length >= FP_MIN && imgCov < maxImgCov && md.trim().length >= minTotalForPages) {";

// ---- Edit 2: extract + chunk — trust the profiler for the thin-text retry --

const OLD_THIN =
  "const ocrMin = ocrRetryMinTotal();\n" +
  'if (twoPass && attempt !== "ocr" && text.trim().length < ocrMin) {\n' +
  '    return routeOcrRetry("thin text (" + text.trim().length + " < " + ocrMin + ", pages=" + profilePages + ") on fast pass");\n' +
  "}";

const NEW_THIN =
  "const ocrMin = ocrRetryMinTotal();\n" +
  "// [ocr-trust-profiler] the pre-ingest profiler positively classified this\n" +
  "// document as born-digital; a second Docling pass with OCR cannot recover\n" +
  "// more text, so don't pay 2x Docling for legitimately sparse pages. The\n" +
  "// retry still runs when the profile is absent or said needs_ocr.\n" +
  "const profiledBornDigital = !!(msg._preProfile && msg._preProfile.ok && msg._preProfile.needs_ocr === false);\n" +
  'if (twoPass && attempt !== "ocr" && text.trim().length < ocrMin) {\n' +
  "    if (profiledBornDigital) {\n" +
  '        node.warn("[ocr-trust-profiler] thin text (" + text.trim().length + " < " + ocrMin + ") but profiler says born-digital; skipping OCR retry: " + filename);\n' +
  "    } else {\n" +
  '        return routeOcrRetry("thin text (" + text.trim().length + " < " + ocrMin + ", pages=" + profilePages + ") on fast pass");\n' +
  "    }\n" +
  "}";

// ---- Edit 3: pi build req — don't profile non-PDFs --------------------------
// The pre-ingest sidecar profiles with PyMuPDF; non-PDF files (csv/txt/md)
// always fail profiling and fall through to Docling anyway, so the profile
// POST is a wasted round-trip per file. Skip straight to Docling for them.

const OLD_BUILDREQ =
  'if (!PRE_ENABLED || attempt === "ocr" || !Buffer.isBuffer(msg.payload)) {\n' +
  "  return [null, msg];                                  // out1: skip profiling\n" +
  "}";

const NEW_BUILDREQ =
  "// [fastpath-multipage] non-PDFs cannot be profiled (PyMuPDF); skip the call\n" +
  'const _isPdf = ((msg.filename || "").toString().toLowerCase().endsWith(".pdf"));\n' +
  'if (!PRE_ENABLED || attempt === "ocr" || !Buffer.isBuffer(msg.payload) || !_isPdf) {\n' +
  "  return [null, msg];                                  // out1: skip profiling\n" +
  "}";

// ---- driver ---------------------------------------------------------------

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function replaceOnce(node, oldStr, newStr, label, results) {
  const occ = node.func.split(oldStr).length - 1;
  if (occ !== 1) {
    results.push({ label, status: occ === 0 ? "anchor-missing" : `ambiguous(${occ})` });
    return;
  }
  node.func = node.func.split(oldStr).join(newStr);
  results.push({ label, status: "patched" });
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const apply = flows.find((n) => n && n.id === "preingest_apply");
  const chunk = flows.find((n) => n && n.id === "0ef066d25335f7f2");
  const buildreq = flows.find((n) => n && n.id === "preingest_buildreq");
  if (!apply || !chunk || !buildreq) {
    console.error("ERROR: preingest_apply, extract+chunk, or preingest_buildreq node not found.");
    process.exit(2);
  }

  if (
    apply.func.includes("[fastpath-multipage]") &&
    chunk.func.includes("[ocr-trust-profiler]") &&
    buildreq.func.includes("[fastpath-multipage]")
  ) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  const results = [];
  if (!apply.func.includes("[fastpath-multipage]")) {
    replaceOnce(apply, OLD_GATE, NEW_GATE, "pi apply: multi-page fast-path gate", results);
  }
  if (!chunk.func.includes("[ocr-trust-profiler]")) {
    replaceOnce(chunk, OLD_THIN, NEW_THIN, "extract+chunk: profiler-gated OCR retry", results);
  }
  if (!buildreq.func.includes("[fastpath-multipage]")) {
    replaceOnce(buildreq, OLD_BUILDREQ, NEW_BUILDREQ, "pi build req: skip profiling non-PDFs", results);
  }

  const bad = results.filter((r) => r.status !== "patched");
  if (bad.length) {
    console.error("ERROR: aborting without writing. Problem anchors:");
    for (const r of bad) console.error(`  - ${r.label}: ${r.status}`);
    process.exit(3);
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  for (const r of results) console.log(`  ${r.status.padEnd(8)} ${r.label}`);
  console.log("Done. Phase 1 fast-path + OCR-trust edits applied.");
}

main();

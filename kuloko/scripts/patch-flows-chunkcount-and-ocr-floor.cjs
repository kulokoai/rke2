#!/usr/bin/env node
/**
 * Chunk-count reporting + OCR retry floor in appliance/ragtiny.json.
 *
 * [chunkcount-real] cb_set_indexed reported chunkCount via
 * cumulativeChunkCount(trackId, 1) — a hardcoded 1 per indexed callback — so
 * every non-split document showed "1 chunks" in the Documents UI regardless
 * of how many chunks were actually upserted to Qdrant. The finalize node
 * (eee001checklast) knows the real per-file chunk total (rec.count, from the
 * split node's parts.count); it now stamps that on the moved message as
 * _fileChunkCount and cb_set_indexed uses it.
 *
 * [ocr-floor] The [ocr-trust-profiler] optimization skips the thin-text OCR
 * retry whenever the pre-ingest profiler classified the PDF as born-digital.
 * Correct for legitimately sparse pages, wrong for chart/graphic-heavy
 * reports: they carry a text layer (so needs_ocr=false) but most content
 * lives in rendered images, and the fast pass extracts almost nothing.
 * Result: a multi-page report indexed as one thin chunk and answers pulled
 * from unrelated documents. Now an absolute floor applies — when extracted
 * text is below DOCLING_OCR_FLOOR_CHARS (default 300) plus 80 chars/page for
 * multi-page docs, the OCR retry runs even for born-digital PDFs.
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// ---- Edit 1: eee001checklast — stamp real chunk total on the moved msg ------

const OLD_CHECKLAST =
  "      out.document_id = rec.document_id || msg.document_id;";

const NEW_CHECKLAST =
  "      out.document_id = rec.document_id || msg.document_id;\n" +
  "      out._fileChunkCount = rec.count; // [chunkcount-real] total chunks for THIS file";

// ---- Edit 2: cb_set_indexed — use the real chunk total ----------------------

const OLD_INDEXED =
  "let totalChunks = cumulativeChunkCount(trackId, 1);";

const NEW_INDEXED =
  "// [chunkcount-real] finalize stamps the file's true chunk total; the old\n" +
  "// hardcoded 1 made every non-split document display \"1 chunks\" in the UI.\n" +
  "const _pageChunks = Number(msg._fileChunkCount) || (msg.parts && Number(msg.parts.count)) || 1;\n" +
  "let totalChunks = cumulativeChunkCount(trackId, _pageChunks);";

// ---- Edit 3: extract + chunk — absolute OCR floor ---------------------------

const OLD_EXTRACT =
  'const profiledBornDigital = !!(msg._preProfile && msg._preProfile.ok && msg._preProfile.needs_ocr === false);\n' +
  'if (twoPass && attempt !== "ocr" && text.trim().length < ocrMin) {\n' +
  '    if (profiledBornDigital) {\n' +
  '        node.warn("[ocr-trust-profiler] thin text (" + text.trim().length + " < " + ocrMin + ") but profiler says born-digital; skipping OCR retry: " + filename);\n' +
  '    } else {\n' +
  '        return routeOcrRetry("thin text (" + text.trim().length + " < " + ocrMin + ", pages=" + profilePages + ") on fast pass");\n' +
  '    }\n' +
  '}';

const NEW_EXTRACT =
  'const profiledBornDigital = !!(msg._preProfile && msg._preProfile.ok && msg._preProfile.needs_ocr === false);\n' +
  '// [ocr-floor] born-digital PDFs full of charts/graphics have a text layer\n' +
  '// (needs_ocr=false) but near-zero extractable text; below this absolute\n' +
  '// floor the OCR retry runs regardless of the profiler verdict.\n' +
  'const ocrFloorBase = parseInt((env.get("DOCLING_OCR_FLOOR_CHARS") || "300").toString(), 10) || 300;\n' +
  'const ocrFloor = profilePages > 1 ? Math.max(ocrFloorBase, profilePages * 80) : ocrFloorBase;\n' +
  'if (twoPass && attempt !== "ocr" && text.trim().length < ocrMin) {\n' +
  '    if (profiledBornDigital && text.trim().length >= ocrFloor) {\n' +
  '        node.warn("[ocr-trust-profiler] thin text (" + text.trim().length + " < " + ocrMin + ") but profiler says born-digital; skipping OCR retry: " + filename);\n' +
  '    } else {\n' +
  '        return routeOcrRetry("thin text (" + text.trim().length + " < " + ocrMin + ", floor=" + ocrFloor + ", pages=" + profilePages + ") on fast pass");\n' +
  '    }\n' +
  '}';

// ---- driver ------------------------------------------------------------------

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function applyEdit(node, label, oldStr, newStr, marker) {
  if (node.func.includes(marker)) {
    console.log(`  skip     ${label}: already patched`);
    return false;
  }
  const occ = node.func.split(oldStr).length - 1;
  if (occ !== 1) {
    console.error(`ERROR: ${label} anchor ${occ === 0 ? "missing" : "ambiguous"}; aborting without writing.`);
    process.exit(3);
  }
  node.func = node.func.split(oldStr).join(newStr);
  console.log(`  patched  ${label}`);
  return true;
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const checklast = flows.find((n) => n && n.id === "eee001checklast");
  const cbIndexed = flows.find((n) => n && n.id === "cb_set_indexed");
  const extract = flows.find((n) => n && n.id === "0ef066d25335f7f2");
  if (!checklast || !cbIndexed || !extract) {
    console.error("ERROR: checklast, cb_set_indexed, or extract+chunk node not found; aborting.");
    process.exit(2);
  }

  let changed = false;
  changed = applyEdit(checklast, "eee001checklast (stamp _fileChunkCount)", OLD_CHECKLAST, NEW_CHECKLAST, "[chunkcount-real]") || changed;
  changed = applyEdit(cbIndexed, "cb_set_indexed (real chunk total)", OLD_INDEXED, NEW_INDEXED, "[chunkcount-real]") || changed;
  changed = applyEdit(extract, "extract+chunk (OCR floor)", OLD_EXTRACT, NEW_EXTRACT, "[ocr-floor]") || changed;

  if (!changed) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  console.log("Done. Chunk-count reporting + OCR floor applied.");
}

main();

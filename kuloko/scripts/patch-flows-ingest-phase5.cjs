#!/usr/bin/env node
/**
 * Phase 5 (backlog) ingest fix in appliance/ragtiny.json — direct text/tabular
 * chunk lane so CSV/TSV/TXT/MD skip Docling entirely.
 *
 * [p5-direct-lane] Non-PDF plain-text formats gained nothing from the Docling
 * convert (+ task polling + result fetch): Docling just re-serializes them to
 * markdown at the cost of 2-3 HTTP round-trips and a busy converter slot per
 * file. The pre-ingest router (preingest_buildreq) gets a THIRD output that
 * short-circuits csv/tsv/txt/md/markdown files to a new in-process chunker
 * node (directlane001chunk):
 *
 *   - csv/tsv: schema chunk (columns + row count) + whole-table markdown chunk
 *     (when <= 8000 chars) + 5-row key=value batch chunks — restores the
 *     rt_tabular_chunker behavior from the legacy flow, which produced far
 *     better retrieval for tabular questions than Docling's flat markdown.
 *   - txt/md: paragraph chunker identical to the Docling-result chunker in
 *     "extract + chunk" (1800-char chunks, 200 overlap, dual full+fragments
 *     for small files).
 *
 * Chunks emit in the exact shape "extract + chunk" produces ({t, full, type?})
 * into the SAME downstream nodes (split chunks / debug / cb_set_embedding), so
 * embedding, sparse/BM25, Qdrant upsert, callbacks, token telemetry, and the
 * finalize/file-move behavior are unchanged. Empty files route through the
 * existing [ingest-skip-empty] path. Office formats (docx/pptx/xlsx) and PDFs
 * keep the Docling path. Env kill-switch: DIRECT_TEXT_LANE=0.
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const LANE_NODE_ID = "directlane001chunk";

// ---- Edit 1: preingest_buildreq — route direct-lane extensions to out2 ------

const OLD_BUILDREQ_HEAD =
  '// [pre-ingest] set up the profile POST, or skip straight to build-multipart.\n' +
  'const PRE_ENABLED = (env.get("PRE_INGEST_ENABLED") || "1").toString() !== "0";\n' +
  'const attempt = (msg._doclingOcrAttempt || "fast").toString();';

const NEW_BUILDREQ_HEAD =
  '// [pre-ingest] set up the profile POST, or skip straight to build-multipart.\n' +
  'const PRE_ENABLED = (env.get("PRE_INGEST_ENABLED") || "1").toString() !== "0";\n' +
  'const attempt = (msg._doclingOcrAttempt || "fast").toString();\n' +
  "// [p5-direct-lane] plain-text/tabular formats gain nothing from Docling;\n" +
  "// chunk them in-process (out2) instead of spending 2-3 HTTP round-trips\n" +
  "// per file on a converter that just re-serializes them to markdown.\n" +
  "const _dlExt = ((msg.filename || \"\").toString().split(\".\").pop() || \"\").toLowerCase();\n" +
  'const _dlLaneOn = (env.get("DIRECT_TEXT_LANE") || "1").toString() !== "0";\n' +
  'if (_dlLaneOn && Buffer.isBuffer(msg.payload) && ["csv", "tsv", "txt", "md", "markdown"].indexOf(_dlExt) !== -1) {\n' +
  "  return [null, null, msg];                            // out2: direct chunk lane\n" +
  "}";

// ---- New node: direct chunk (tabular/text) -----------------------------------

const LANE_FUNC = [
  "// [p5-direct-lane] In-process chunker for csv/tsv/txt/md — skips Docling.",
  "// Output 0 emits msg.payload = [{t, full, type?}] in the exact shape the",
  "// \"extract + chunk\" node produces, so the embed/sparse/upsert/callback",
  "// chain downstream is unchanged. Output 1 routes empties/errors into the",
  "// existing [ingest-skip-empty] / failure path.",
  "const filename = (msg.filename || \"\").toString().split(\"/\").pop();",
  "const ext = (filename.split(\".\").pop() || \"\").toLowerCase();",
  "const raw = Buffer.isBuffer(msg.payload) ? msg.payload.toString(\"utf8\") : String(msg.payload || \"\");",
  "msg.source_file = filename;",
  "",
  "function emitSkipEmpty(why) {",
  "  node.warn(\"[direct-lane] \" + why + \": \" + filename);",
  "  msg._ingestSkipEmpty = true;",
  "  return [null, msg];",
  "}",
  "",
  "if (!raw.trim()) return emitSkipEmpty(\"empty file\");",
  "",
  "const MAX = 1800;",
  "const OVERLAP = 200;",
  "const FULL_MAX = 8000;",
  "",
  "function pushWithOverlap(out, chunk) {",
  "  const c = chunk.trim();",
  "  if (!c) return;",
  "  if (!out.length) { out.push(c); return; }",
  "  const prev = out[out.length - 1];",
  "  const tail = prev.slice(Math.max(0, prev.length - OVERLAP));",
  "  out.push((tail + \"\\n\" + c).trim());",
  "}",
  "",
  "function chunkParagraphs(text) {",
  "  const blocks = text.split(/\\n\\n+/).map((b) => b.trim()).filter(Boolean);",
  "  const out = [];",
  "  let cur = \"\";",
  "  for (const b of blocks) {",
  "    const next = cur ? (cur + \"\\n\\n\" + b) : b;",
  "    if (next.length <= MAX) { cur = next; continue; }",
  "    if (cur) { pushWithOverlap(out, cur); cur = \"\"; }",
  "    if (b.length > MAX) {",
  "      for (let i = 0; i < b.length; i += (MAX - OVERLAP)) pushWithOverlap(out, b.slice(i, i + MAX));",
  "    } else { cur = b; }",
  "  }",
  "  if (cur) pushWithOverlap(out, cur);",
  "  return out;",
  "}",
  "",
  "let chunks = [];",
  "",
  "if (ext === \"csv\" || ext === \"tsv\") {",
  "  const sep = ext === \"tsv\" ? \"\\t\" : \",\";",
  "  const lines = raw.split(/\\r?\\n/).filter((l) => l.trim().length > 0);",
  "  if (!lines.length) return emitSkipEmpty(\"no data rows\");",
  "  const header = (lines[0] || \"\").split(sep).map((s) => s.trim());",
  "  const rows = lines.slice(1).map((line) => line.split(sep));",
  "  const totalRows = rows.length;",
  "  // 1. schema chunk: columns + row count (always) — anchors \"what is in this file?\" queries",
  "  chunks.push({",
  "    t: \"COLUMNS: \" + header.join(\", \") + \"\\nTOTAL ROWS: \" + totalRows + \"\\nFILE: \" + filename,",
  "    full: false,",
  "    type: \"tabular-schema\"",
  "  });",
  "  // 2. whole table as markdown when small enough — best context for aggregate questions",
  "  const fullTable = [",
  "    \"| \" + header.join(\" | \") + \" |\",",
  "    \"| \" + header.map(() => \"---\").join(\" | \") + \" |\",",
  "    ...rows.map((r) => \"| \" + r.join(\" | \") + \" |\")",
  "  ].join(\"\\n\");",
  "  if (fullTable.length <= FULL_MAX) {",
  "    chunks.push({ t: fullTable, full: true, type: \"tabular-full\" });",
  "  }",
  "  // 3. 5-row key=value batches — precise retrieval for row-level questions",
  "  const BATCH = 5;",
  "  for (let i = 0; i < rows.length; i += BATCH) {",
  "    const batch = rows.slice(i, i + BATCH).map((r, j) => {",
  "      const idx = i + j + 1;",
  "      return \"ROW \" + idx + \" of \" + totalRows + \": \" +",
  "        header.map((h, k) => h + \"=\" + ((r[k] || \"\").toString().trim())).join(\", \");",
  "    }).join(\"\\n\");",
  "    chunks.push({ t: batch, full: false, type: \"tabular-row\" });",
  "  }",
  "  node.warn(\"[direct-lane] tabular: \" + chunks.length + \" chunks from \" + filename + \" (\" + totalRows + \" rows)\");",
  "} else {",
  "  // txt / md / markdown — mirror the Docling-result paragraph chunker",
  "  const text = raw.replace(/\\r\\n/g, \"\\n\").replace(/\\n{3,}/g, \"\\n\\n\").trim();",
  "  if (!text) return emitSkipEmpty(\"empty after normalize\");",
  "  const fragments = chunkParagraphs(text).map((c) => ({ t: c, full: false }));",
  "  if (text.length <= FULL_MAX) {",
  "    chunks = [{ t: text, full: true }, ...fragments];",
  "    node.warn(\"[direct-lane] text dual: 1 full + \" + fragments.length + \" fragments from \" + filename + \" (\" + text.length + \" chars)\");",
  "  } else {",
  "    chunks = fragments;",
  "    node.warn(\"[direct-lane] text: \" + chunks.length + \" chunks from \" + filename + \" (\" + text.length + \" chars)\");",
  "  }",
  "}",
  "",
  "if (!chunks.length) return emitSkipEmpty(\"no chunks produced\");",
  "node.status({ fill: \"green\", shape: \"dot\", text: chunks.length + \" chunks (no docling)\" });",
  "msg.payload = chunks;",
  "return [msg, null];"
].join("\n");

// ---- driver ------------------------------------------------------------------

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const buildreq = flows.find((n) => n && n.id === "preingest_buildreq");
  const extractChunk = flows.find((n) => n && n.id === "0ef066d25335f7f2");
  const failRoute = flows.find((n) => n && n.id === "eee100routeingestfail");
  if (!buildreq || !extractChunk || !failRoute) {
    console.error("ERROR: preingest_buildreq, extract+chunk, or fail-route node not found.");
    process.exit(2);
  }

  const alreadyLane = flows.some((n) => n && n.id === LANE_NODE_ID);
  if (buildreq.func.includes("[p5-direct-lane]") && alreadyLane) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  if (!buildreq.func.includes("[p5-direct-lane]")) {
    const occ = buildreq.func.split(OLD_BUILDREQ_HEAD).length - 1;
    if (occ !== 1) {
      console.error(`ERROR: buildreq anchor ${occ === 0 ? "missing" : "ambiguous"}; aborting without writing.`);
      process.exit(3);
    }
    buildreq.func = buildreq.func.split(OLD_BUILDREQ_HEAD).join(NEW_BUILDREQ_HEAD);
    buildreq.outputs = 3;
    while (buildreq.wires.length < 3) buildreq.wires.push([]);
    buildreq.wires[2] = [LANE_NODE_ID];
    console.log("  patched  preingest_buildreq: out2 -> direct chunk lane");
  }

  if (!alreadyLane) {
    // Same success fan-out as "extract + chunk" output 0; same failure route.
    const successWires = extractChunk.wires[0].slice();
    const lane = {
      id: LANE_NODE_ID,
      type: "function",
      z: buildreq.z,
      name: "direct chunk (tabular/text)",
      func: LANE_FUNC,
      outputs: 2,
      timeout: "",
      noerr: 0,
      initialize: "",
      finalize: "",
      libs: [],
      x: buildreq.x + 200,
      y: buildreq.y + 80,
      wires: [successWires, ["eee100routeingestfail"]],
    };
    const idx = flows.indexOf(buildreq);
    flows.splice(idx + 1, 0, lane);
    console.log("  patched  directlane001chunk: added (csv/tsv/txt/md, no docling)");
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  console.log("Done. Phase 5 direct text/tabular lane applied.");
}

main();

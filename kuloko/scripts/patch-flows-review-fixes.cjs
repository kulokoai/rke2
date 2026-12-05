#!/usr/bin/env node
/**
 * Ingestion review fixes in appliance/ragtiny.json (found during the
 * end-to-end ingestion audit; see also the BFF-side split-sibling guard in
 * ui/src/lib/ingestion/landingRoute.ts).
 *
 * 1. [review-json-lane] route landing (general), .json branch:
 *    - Over-escaped strings: '\\n\\n' wrote LITERAL backslash-n text into the
 *      generated .flow.txt (one giant line, no paragraph structure for the
 *      chunker), and the stem regex /\\.json$/ matched a literal backslash so
 *      it never stripped the extension (file.json.flow.txt).
 *    - No meta sidecar was written for the renamed *.flow.txt, so every
 *      ingestion callback reported the NEW on-disk name, the BFF could not
 *      match it to the Document row (displayName is still file.json), and
 *      JSON uploads sat in "queued" forever. Now writes
 *      meta/<stem>.flow.txt.json with {documentId, parentDisplayName} so
 *      callbacks resolve and the UI shows the original filename.
 *
 * 2. [review-csv-quotes] direct chunk (tabular/text): the csv/tsv branch used
 *    naive line.split(sep), which shatters quoted fields ("1,000" or
 *    "Smith, John") across columns — corrupting schema and row chunks for any
 *    real-world CSV. Replaced with a quote-aware splitter (RFC-4180 style
 *    double-quote handling, "" escapes).
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// ---- Edit 1: ooo006postlanding — JSON branch fixes ---------------------------
// NOTE: the "\\n" sequences below are intentional 2x-escapes: the CURRENT flow
// text really contains backslash-backslash-n (the bug being fixed).

const OLD_JSON_BRANCH =
  "        const body = '# ' + title + '\\\\n\\\\n' + JSON.stringify(obj, null, 2) + '\\\\n';\n" +
  "        const stem = base.replace(/\\\\.json$/i, '');\n" +
  "        const target = pendingDir + '/' + stem + '.flow.txt';\n" +
  "        fs.mkdirSync(pendingDir, { recursive: true });\n" +
  "        fs.writeFileSync(target, body, 'utf8');\n" +
  "        node.warn('[upload] queued: ' + target);";

const NEW_JSON_BRANCH =
  "        // [review-json-lane] real newlines + working extension strip\n" +
  "        const body = '# ' + title + '\\n\\n' + JSON.stringify(obj, null, 2) + '\\n';\n" +
  "        const stem = base.replace(/\\.json$/i, '');\n" +
  "        const target = pendingDir + '/' + stem + '.flow.txt';\n" +
  "        fs.mkdirSync(pendingDir, { recursive: true });\n" +
  "        fs.writeFileSync(target, body, 'utf8');\n" +
  "        // [review-json-lane] meta sidecar: the on-disk name changes to\n" +
  "        // *.flow.txt, so without documentId + parentDisplayName the BFF can\n" +
  "        // never match ingestion callbacks back to the uploaded .json row.\n" +
  "        const jsonDocId = (msg.document_id || '').toString().trim();\n" +
  "        if (jsonDocId) {\n" +
  "          try {\n" +
  "            const metaDir = '/mnt/data/shared/rag-files/meta';\n" +
  "            fs.mkdirSync(metaDir, { recursive: true });\n" +
  "            fs.writeFileSync(\n" +
  "              metaDir + '/' + stem + '.flow.txt.json',\n" +
  "              JSON.stringify({ documentId: jsonDocId, parentDisplayName: base }),\n" +
  "              'utf8'\n" +
  "            );\n" +
  "          } catch (jsonMetaErr) {\n" +
  "            node.warn('[upload] flow.txt meta sidecar failed: ' + (jsonMetaErr && jsonMetaErr.message ? jsonMetaErr.message : jsonMetaErr));\n" +
  "          }\n" +
  "        }\n" +
  "        node.warn('[upload] queued: ' + target);";

// ---- Edit 2: directlane001chunk — quote-aware CSV/TSV splitting --------------

const OLD_CSV_SPLIT =
  '  const sep = ext === "tsv" ? "\\t" : ",";\n' +
  "  const lines = raw.split(/\\r?\\n/).filter((l) => l.trim().length > 0);\n" +
  '  if (!lines.length) return emitSkipEmpty("no data rows");\n' +
  '  const header = (lines[0] || "").split(sep).map((s) => s.trim());\n' +
  "  const rows = lines.slice(1).map((line) => line.split(sep));";

const NEW_CSV_SPLIT =
  '  const sep = ext === "tsv" ? "\\t" : ",";\n' +
  "  // [review-csv-quotes] RFC-4180-style field split: naive split(sep) breaks\n" +
  '  // quoted fields like "1,000" and "Smith, John" across columns.\n' +
  "  function splitDelimited(line) {\n" +
  "    const fields = [];\n" +
  '    let cur = "";\n' +
  "    let inQ = false;\n" +
  "    for (let i = 0; i < line.length; i++) {\n" +
  "      const ch = line[i];\n" +
  "      if (inQ) {\n" +
  "        if (ch === '\"') {\n" +
  "          if (line[i + 1] === '\"') { cur += '\"'; i++; }\n" +
  "          else inQ = false;\n" +
  "        } else cur += ch;\n" +
  '      } else if (ch === \'"\' && cur === "") {\n' +
  "        inQ = true;\n" +
  "      } else if (ch === sep) {\n" +
  "        fields.push(cur);\n" +
  '        cur = "";\n' +
  "      } else cur += ch;\n" +
  "    }\n" +
  "    fields.push(cur);\n" +
  "    return fields;\n" +
  "  }\n" +
  "  const lines = raw.split(/\\r?\\n/).filter((l) => l.trim().length > 0);\n" +
  '  if (!lines.length) return emitSkipEmpty("no data rows");\n' +
  '  const header = splitDelimited(lines[0] || "").map((s) => s.trim());\n' +
  "  const rows = lines.slice(1).map((line) => splitDelimited(line));";

// ---- driver ------------------------------------------------------------------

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

  const landing = flows.find((n) => n && n.id === "ooo006postlanding");
  const lane = flows.find((n) => n && n.id === "directlane001chunk");
  if (!landing || !lane) {
    console.error("ERROR: ooo006postlanding or directlane001chunk not found.");
    process.exit(2);
  }

  if (landing.func.includes("[review-json-lane]") && lane.func.includes("[review-csv-quotes]")) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  const results = [];
  if (!landing.func.includes("[review-json-lane]")) {
    replaceOnce(landing, OLD_JSON_BRANCH, NEW_JSON_BRANCH, "landing router: JSON lane fixes", results);
  }
  if (!lane.func.includes("[review-csv-quotes]")) {
    replaceOnce(lane, OLD_CSV_SPLIT, NEW_CSV_SPLIT, "direct lane: quote-aware CSV split", results);
  }

  const bad = results.filter((r) => r.status !== "patched");
  if (bad.length) {
    console.error("ERROR: aborting without writing. Problem anchors:");
    for (const r of bad) console.error(`  - ${r.label}: ${r.status}`);
    process.exit(3);
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  for (const r of results) console.log(`  ${r.status.padEnd(8)} ${r.label}`);
  console.log("Done. Review fixes applied.");
}

main();

#!/usr/bin/env node
/**
 * Split-PDF document tracking: write parent documentId meta before qpdf split,
 * propagate meta sidecars to each pending/*-page-NNN.pdf, and write meta when
 * a whole PDF is copied to pending without splitting.
 *
 * Without this, indexed callbacks use page filenames and never match the
 * upload Document row (vectorSourceKey = original PDF name).
 *
 * MUST run after patch-flows-pdf-conditional-split.cjs and
 * patch-flows-ingest-integrity.cjs in deploy.sh.
 *
 * Idempotent via [split-meta] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[split-meta]";

const WRITE_PARENT_META =
  "\n" +
  "function writeParentMeta(baseName, docId, splitPageCount) {\n" +
  "  if (!docId) return;\n" +
  "  try {\n" +
  "    const metaDir = '/mnt/data/shared/rag-files/meta';\n" +
  "    fs.mkdirSync(metaDir, { recursive: true });\n" +
  "    const payload = { documentId: docId, parentDisplayName: baseName };\n" +
  "    if (typeof splitPageCount === 'number' && splitPageCount > 0) {\n" +
  "      payload.splitPageCount = splitPageCount;\n" +
  "    }\n" +
  "    fs.writeFileSync(\n" +
  "      metaDir + '/' + baseName + '.json',\n" +
  "      JSON.stringify(payload),\n" +
  "      'utf8'\n" +
  "    );\n" +
  "  } catch (e) {\n" +
  "    node.warn('" + MARKER + " parent meta failed: ' + (e && e.message ? e.message : e));\n" +
  "  }\n" +
  "}\n";

const PDF_BRANCH_OLD =
  "if (lower.endsWith('.pdf') && !targetIsCode) {\n" +
  "    out1 = msg;\n" +
  "} else if (lower.endsWith('.json')) {";

const PDF_BRANCH_NEW =
  "if (lower.endsWith('.pdf') && !targetIsCode) {\n" +
  "    // " +
  MARKER +
  " parent meta before page split\n" +
  "    writeParentMeta(base, (msg.document_id || '').toString().trim());\n" +
  "    out1 = msg;\n" +
  "} else if (lower.endsWith('.json')) {";

const WHOLE_PDF_OLD =
  "        fs.copyFileSync(landingPath, `${pendingDir}/${baseName}`);\n" +
  "    } catch (e) {\n" +
  "        node.error(\"[pdf-conditional-split] copy whole pdf failed: \" + e.message);";

const WHOLE_PDF_NEW =
  "        fs.copyFileSync(landingPath, `${pendingDir}/${baseName}`);\n" +
  "        writeParentMeta(baseName, (msg.document_id || '').toString().trim());\n" +
  "    } catch (e) {\n" +
  "        node.error(\"[pdf-conditional-split] copy whole pdf failed: \" + e.message);";

const SPLIT_SUCCESS_OLD =
  "msg.payload = `SPLIT: ${base} -> *-page-###.pdf (original kept)`;\n" +
  "return msg;";

const SPLIT_SUCCESS_NEW =
  "msg.payload = `SPLIT: ${base} -> *-page-###.pdf (original kept)`;\n" +
  "// " +
  MARKER +
  " propagate parent documentId to each split page sidecar\n" +
  "try {\n" +
  "  const pendingDir = '/mnt/data/shared/rag-files/pending';\n" +
  "  const metaDir = '/mnt/data/shared/rag-files/meta';\n" +
  "  const parentMetaPath = metaDir + '/' + base + '.json';\n" +
  "  let parentMeta = null;\n" +
  "  if (fs.existsSync(parentMetaPath)) {\n" +
  "    parentMeta = JSON.parse(fs.readFileSync(parentMetaPath, 'utf8'));\n" +
  "  }\n" +
  "  const docId = (parentMeta && parentMeta.documentId) || (msg.document_id || '').toString().trim();\n" +
  "  if (docId) {\n" +
  "    fs.mkdirSync(metaDir, { recursive: true });\n" +
  "    const stem = base.replace(/\\\\.pdf$/i, '');\n" +
  "    const prefix = stem + '-page-';\n" +
  "    let splitPageCount = 0;\n" +
  "    for (const name of fs.readdirSync(pendingDir)) {\n" +
  "      if (!name.startsWith(prefix) || !name.toLowerCase().endsWith('.pdf')) continue;\n" +
  "      splitPageCount++;\n" +
  "    }\n" +
  "    if (splitPageCount > 0) {\n" +
  "      writeParentMeta(base, docId, splitPageCount);\n" +
  "    }\n" +
  "    const payload = JSON.stringify({\n" +
  "      documentId: docId,\n" +
  "      parentDisplayName: base,\n" +
  "      splitPageCount: splitPageCount > 0 ? splitPageCount : undefined\n" +
  "    });\n" +
  "    for (const name of fs.readdirSync(pendingDir)) {\n" +
  "      if (!name.startsWith(prefix) || !name.toLowerCase().endsWith('.pdf')) continue;\n" +
  "      fs.writeFileSync(metaDir + '/' + name + '.json', payload, 'utf8');\n" +
  "    }\n" +
  "    node.warn('" +
  MARKER +
  " propagated meta for ' + base + '-page-*.pdf');\n" +
  "  }\n" +
  "} catch (metaErr) {\n" +
  "  node.warn('" +
  MARKER +
  " page meta propagation failed: ' + (metaErr && metaErr.message ? metaErr.message : metaErr));\n" +
  "}\n" +
  "return msg;";

function ensureFsLib(node) {
  if (!node.libs) node.libs = [];
  if (!node.libs.some((l) => l.var === "fs")) {
    node.libs.push({ var: "fs", module: "fs" });
    return true;
  }
  return false;
}

function patchRouteLanding(node) {
  if (!node || !node.func || node.func.includes(MARKER)) return false;
  if (!node.func.includes(PDF_BRANCH_OLD)) {
    console.warn("  skip ooo006postlanding: PDF branch anchor missing");
    return false;
  }
  let func = node.func;
  if (!func.includes("function writeParentMeta")) {
    func = WRITE_PARENT_META + func;
  }
  func = func.replace(PDF_BRANCH_OLD, PDF_BRANCH_NEW);
  node.func = func;
  ensureFsLib(node);
  return true;
}

function patchSplitPdf(node) {
  if (!node || !node.func || node.func.includes("writeParentMeta(")) return false;
  if (!node.func.includes(WHOLE_PDF_OLD)) {
    console.warn("  skip ppp001splitpdf: whole PDF anchor missing");
    return false;
  }
  let func = node.func;
  if (!func.includes("function writeParentMeta")) {
    func = WRITE_PARENT_META + func;
  }
  func = func.replace(WHOLE_PDF_OLD, WHOLE_PDF_NEW);
  node.func = func;
  ensureFsLib(node);
  return true;
}

function patchSplitMsg(node) {
  if (!node || !node.func || node.func.includes(MARKER + " propagate")) return false;
  if (!node.func.includes(SPLIT_SUCCESS_OLD)) {
    console.warn("  skip ppp003splitmsg: success anchor missing");
    return false;
  }
  node.func = node.func.replace(SPLIT_SUCCESS_OLD, SPLIT_SUCCESS_NEW);
  ensureFsLib(node);
  return true;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  const route = flows.find((n) => n.id === "ooo006postlanding");
  if (patchRouteLanding(route)) {
    changed++;
    console.log("  updated ooo006postlanding (PDF parent meta)");
  }

  const split = flows.find((n) => n.id === "ppp001splitpdf");
  if (patchSplitPdf(split)) {
    changed++;
    console.log("  updated ppp001splitpdf (whole PDF meta)");
  }

  const splitMsg = flows.find((n) => n.id === "ppp003splitmsg");
  if (patchSplitMsg(splitMsg)) {
    changed++;
    console.log("  updated ppp003splitmsg (page meta propagation)");
  }

  if (changed === 0) {
    console.log("patch-flows-split-meta: already patched, no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-split-meta: updated ragtiny.json (${changed} change(s))`);
}

main();

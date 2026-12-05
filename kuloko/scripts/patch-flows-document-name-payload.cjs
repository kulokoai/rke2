#!/usr/bin/env node
"use strict";
/**
 * WP-AC1 (AC1-γ): every document chunk carries `document_name`.
 *
 * `document_name` is the chunk's governing document: its parent for a split
 * page (`<stem>-page-<n>.pdf` → `<stem>.pdf`), the file itself otherwise. That
 * is kuloko-api's governance.parent_of (`^(?P<stem>.+)-page-\d+(?P<ext>\.pdf)$`,
 * case-insensitive) written in JavaScript; tests/document_name_payload.test.cjs
 * pins the two to one table.
 *
 * Why: retrieval pushes the caller's hidden documents into each Qdrant request
 * on this field (backend/kuloko_api/retrieval.py, AC1-α). A split page's
 * `source` is the page's own name, so filtering on `source` alone would miss
 * every page of a hidden PDF. The field is not an access attribute: it never
 * changes after ingest, and Postgres still decides who sees what (C1-α).
 *
 * Patches node "build qdrant req" (aaa004buildqdrant) only. The rag-code twin is
 * outside the classification ladder and never searched by classified_retrieve.
 * Existing points get the field from `python -m kuloko_api.backfill_document_name`.
 *
 * Idempotent ([ac1-document-name]). Writes a timestamped backup before changing
 * anything (CLAUDE.md §7.4). Exports patch() for fixture tests.
 */
const fs = require("node:fs");
const path = require("node:path");

const MARKER = "[ac1-document-name]";
const BUILD = "aaa004buildqdrant";   // "build qdrant req"

const ANCHOR = "  if (docId) point.payload.doc_id = docId;\n";
const INSERT = `  if (docId) point.payload.doc_id = docId;
  // [ac1-document-name] WP-AC1: the governing document (parent of a split page,
  // else the file itself) = kuloko-api governance.parent_of. Retrieval pushes the
  // caller's hidden documents into Qdrant on this field.
  { const pm = /^(.+)-page-\\d+(\\.pdf)$/i.exec(src); point.payload.document_name = pm ? pm[1] + pm[2] : src; }
`;

function replaceOnce(text, from, to, what) {
  const parts = text.split(from);
  if (parts.length !== 2) {
    throw new Error(`patch-flows-document-name-payload: ${what} anchor not found exactly once; refusing to guess`);
  }
  return parts[0] + to + parts[1];
}

function patch(flows) {
  const node = flows.find(n => n.id === BUILD);
  if (!node) throw new Error(`patch-flows-document-name-payload: node not found: ${BUILD}`);
  if (typeof node.func !== "string") {
    throw new Error("patch-flows-document-name-payload: build qdrant req has no function body");
  }
  if (!node.func.includes(MARKER)) {
    node.func = replaceOnce(node.func, ANCHOR, INSERT, "build qdrant req doc_id");
  }
  return flows;
}

function patchFile(filename) {
  const raw = fs.readFileSync(filename, "utf8");
  const flows = JSON.parse(raw);
  const before = JSON.stringify(flows);
  patch(flows);
  if (before === JSON.stringify(flows)) return false;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(`${filename}.bak-document-name-${stamp}`, raw, { flag: "wx" });
  const output = JSON.stringify(flows, null, 4).replace(
    /[\u0080-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  fs.writeFileSync(filename, output + "\n");
  return true;
}

if (require.main === module) {
  const filename = process.argv[2] || path.resolve(__dirname, "..", "appliance", "ragtiny.json");
  console.log(`document name payload: ${patchFile(filename) ? "patched" : "already patched"}`);
}
module.exports = { patch, patchFile, MARKER, anchors: { ANCHOR, INSERT } };

#!/usr/bin/env node
/**
 * Wire Node-RED ingestion state callbacks (cb_emit + stage bridges) into
 * appliance/ragtiny.json. These exist in flows.json but were never ported to
 * the production flow, so Document.state never reaches "indexed" and usage
 * dashboards stay at zero after import.
 *
 * Idempotent via [document-tracking] marker on cb_emit.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const RAGTINY_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const FLOWS_PATH = path.resolve(__dirname, "..", "flows.json");
const MARKER = "[document-tracking]";
const PAYLOAD_MARKER = "[document-tracking-v2]";

const CB_EMIT_BODY_OLD =
  "const body = JSON.stringify({\n  displayName: cb.displayName,\n  documentId: cb.documentId || null,\n  stage: cb.stage,\n  attemptNumber: cb.attemptNumber || 1,\n  chunkCount: cb.chunkCount,\n  errorStage: cb.errorStage || null,\n  errorMessage: cb.errorMessage || null,\n  occurredAt: new Date().toISOString(),\n  triggeredBy: cb.triggeredBy || 'node-red'\n});";

const CB_EMIT_BODY_OLD2 =
  "const body = JSON.stringify({\n  displayName: cb.displayName,\n  stage: cb.stage,\n  attemptNumber: cb.attemptNumber || 1,\n  chunkCount: cb.chunkCount,\n  errorStage: cb.errorStage || null,\n  errorMessage: cb.errorMessage || null,\n  occurredAt: new Date().toISOString(),\n  triggeredBy: cb.triggeredBy || 'node-red'\n});";

const CB_EMIT_BODY_NEW =
  "// [document-tracking-v2] omit null fields so BFF Zod validation accepts the payload\n" +
  "const cbPayload = {\n" +
  "  displayName: cb.displayName,\n" +
  "  stage: cb.stage,\n" +
  "  attemptNumber: cb.attemptNumber || 1,\n" +
  "  occurredAt: new Date().toISOString(),\n" +
  "  triggeredBy: cb.triggeredBy || 'node-red'\n" +
  "};\n" +
  "if (cb.documentId) cbPayload.documentId = cb.documentId;\n" +
  "if (cb.chunkCount != null) cbPayload.chunkCount = cb.chunkCount;\n" +
  "if (cb.errorStage != null) cbPayload.errorStage = cb.errorStage;\n" +
  "if (cb.errorMessage != null) cbPayload.errorMessage = cb.errorMessage;\n" +
  "const body = JSON.stringify(cbPayload);";

const CALLBACK_NODE_IDS = [
  "cb_emit",
  "cb_set_queued",
  "cb_set_extracting",
  "cb_set_embedding",
  "cb_set_indexed",
  "cb_set_failed"
];

const WIRE_TARGETS = [
  { id: "f6ccd67155eac7a5", wire: "cb_set_queued" },
  { id: "code006validate", wire: "cb_set_queued" },
  { id: "0c52117d087235f8", wire: "cb_set_extracting" },
  { id: "0ef066d25335f7f2", wire: "cb_set_embedding", output: 0 },
  { id: "code008chunk", wire: "cb_set_embedding", output: 0 },
  { id: "eee005movedmsg", wire: "cb_set_indexed" },
  { id: "eee101prepfailed", wire: "cb_set_failed" }
];

const BRIDGE_DOC_ID_SNIPPET =
  "\n// [document-tracking] pass SQLite document id when available\n" +
  "{\n" +
  "  const docId = (msg.document_id || '').toString().trim();\n" +
  "  if (docId) msg.callback.documentId = docId;\n" +
  "}\n";

function findNode(flows, id) {
  return flows.find((node) => node.id === id);
}

function addWire(node, targetId, outputIndex = 0) {
  if (!node.wires) node.wires = [];
  while (node.wires.length <= outputIndex) node.wires.push([]);
  if (!node.wires[outputIndex]) node.wires[outputIndex] = [];
  if (node.wires[outputIndex].includes(targetId)) return false;
  node.wires[outputIndex].push(targetId);
  return true;
}

function patchCbEmit(node) {
  let changed = false;
  if (!node.func.includes(PAYLOAD_MARKER)) {
    if (node.func.includes(CB_EMIT_BODY_OLD)) {
      node.func = node.func.replace(CB_EMIT_BODY_OLD, CB_EMIT_BODY_NEW);
      changed = true;
    } else if (node.func.includes(CB_EMIT_BODY_OLD2)) {
      node.func = node.func.replace(CB_EMIT_BODY_OLD2, CB_EMIT_BODY_NEW);
      changed = true;
    }
  }
  if (!node.func.includes(MARKER)) {
    node.func = node.func.replace(
      "const body = JSON.stringify({\n  displayName: cb.displayName,\n  stage: cb.stage,",
      "// [document-tracking]\nconst body = JSON.stringify({\n  displayName: cb.displayName,\n  documentId: cb.documentId || null,\n  stage: cb.stage,"
    );
    changed = true;
  }
  if (
    node.func.includes("http://kuloko-ui:3000") &&
    node.func.includes("BFF_CALLBACK_URL")
  ) {
    node.func = node.func.replace(
      "const bffBase = (env.get('BFF_CALLBACK_URL') || 'http://kuloko-ui:3000').replace(/\\/$/, '');",
      "const bffBase = (env.get('BFF_CALLBACK_URL') || 'http://rag-ui.rag.svc.cluster.local:3000').replace(/\\/$/, '');"
    );
    changed = true;
  }
  return changed;
}

function patchBridge(node) {
  if (node.func.includes(MARKER)) return false;
  if (!node.func.includes("msg.callback = {")) return false;
  if (!node.func.trimEnd().endsWith("return msg;")) return false;
  node.func = node.func.replace(/return msg;$/, BRIDGE_DOC_ID_SNIPPET + "return msg;");
  return true;
}

function patchIndexedBridge(node) {
  if (!patchBridge(node)) return false;
  node.func = node.func.replace(
    "chunkCount: (msg.parts && typeof msg.parts.count === 'number') ? msg.parts.count : (msg.totalChunks || undefined)",
    "chunkCount: (msg.parts && typeof msg.parts.count === 'number') ? msg.parts.count : (msg.totalChunks || 1)"
  );
  return true;
}

function main() {
  const ragtiny = JSON.parse(fs.readFileSync(RAGTINY_PATH, "utf8"));
  const reference = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const id of CALLBACK_NODE_IDS) {
    if (findNode(ragtiny, id)) continue;
    const refNode = findNode(reference, id);
    if (!refNode) {
      console.warn(`  skip: ${id} not found in flows.json`);
      continue;
    }
    ragtiny.push(JSON.parse(JSON.stringify(refNode)));
    changed++;
    console.log(`  + ${id}`);
  }

  const cbEmit = findNode(ragtiny, "cb_emit");
  if (cbEmit && patchCbEmit(cbEmit)) {
    changed++;
    console.log("  ~ cb_emit: callback payload + BFF default URL");
  }

  for (const id of ["cb_set_queued", "cb_set_extracting", "cb_set_embedding", "cb_set_failed"]) {
    const node = findNode(ragtiny, id);
    if (node && patchBridge(node)) {
      changed++;
      console.log(`  ~ ${id}: documentId bridge`);
    }
  }

  const indexedBridge = findNode(ragtiny, "cb_set_indexed");
  if (indexedBridge && patchIndexedBridge(indexedBridge)) {
    changed++;
    console.log("  ~ cb_set_indexed: documentId + chunkCount fallback");
  }

  for (const target of WIRE_TARGETS) {
    const node = findNode(ragtiny, target.id);
    if (!node) {
      console.warn(`  skip wire: ${target.id} not found`);
      continue;
    }
    if (addWire(node, target.wire, target.output ?? 0)) {
      changed++;
      console.log(`  wire ${target.id} -> ${target.wire}`);
    }
  }

  if (changed === 0) {
    console.log("[patch-flows-document-tracking] already applied");
    return;
  }

  fs.writeFileSync(RAGTINY_PATH, JSON.stringify(ragtiny, null, 4) + "\n");
  console.log(`[patch-flows-document-tracking] OK (${changed} change(s))`);
}

main();

#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const RAGTINY_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[document-tracking-v2]";

const REPLACEMENTS = [
  {
    old:
      "const body = JSON.stringify({\n  displayName: cb.displayName,\n  documentId: cb.documentId || null,\n  stage: cb.stage,\n  attemptNumber: cb.attemptNumber || 1,\n  chunkCount: cb.chunkCount,\n  errorStage: cb.errorStage || null,\n  errorMessage: cb.errorMessage || null,\n  occurredAt: new Date().toISOString(),\n  triggeredBy: cb.triggeredBy || 'node-red'\n});",
    new:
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
      "const body = JSON.stringify(cbPayload);"
  },
  {
    old:
      "const body = JSON.stringify({\n  displayName: cb.displayName,\n  stage: cb.stage,\n  attemptNumber: cb.attemptNumber || 1,\n  chunkCount: cb.chunkCount,\n  errorStage: cb.errorStage || null,\n  errorMessage: cb.errorMessage || null,\n  occurredAt: new Date().toISOString(),\n  triggeredBy: cb.triggeredBy || 'node-red'\n});",
    new:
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
      "const body = JSON.stringify(cbPayload);"
  }
];

const flows = JSON.parse(fs.readFileSync(RAGTINY_PATH, "utf8"));
const cbEmit = flows.find((node) => node.id === "cb_emit");
if (!cbEmit) {
  console.error("[patch-cb-emit-payload] cb_emit not found");
  process.exit(1);
}
if (cbEmit.func.includes(MARKER)) {
  console.log("[patch-cb-emit-payload] already applied");
  process.exit(0);
}

let patched = false;
for (const { old, new: replacement } of REPLACEMENTS) {
  if (cbEmit.func.includes(old)) {
    cbEmit.func = cbEmit.func.replace(old, replacement);
    patched = true;
    break;
  }
}

if (!patched) {
  console.error("[patch-cb-emit-payload] no matching cb_emit body anchor");
  process.exit(1);
}

fs.writeFileSync(RAGTINY_PATH, JSON.stringify(flows, null, 4) + "\n");
console.log("[patch-cb-emit-payload] OK");

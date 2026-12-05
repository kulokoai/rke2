#!/usr/bin/env node
/**
 * Docling failure diagnostics in appliance/ragtiny.json.
 *
 * [docling-fail-detail] When a Docling task reports task_status=failure, the
 * flow routed straight to "fail batch files" with a generic "Docling task
 * failed" reason — the status body carries no error detail, so operators had
 * nothing to diagnose with (observed: split pages failing repeatedly with no
 * visible cause). docling-serve exposes the real conversion error on the
 * task's /v1/result body.
 *
 * This patch inserts a 3-node failure-detail chain between the status switch
 * and "fail batch files":
 *
 *   switch(failure) -> dlfail001url (build GET /v1/result/<task_id>)
 *                   -> dlfail002http (http request, errors pass through)
 *                   -> dlfail003extract (distill reason -> _ingestFailReason)
 *                   -> ingest001failbatch
 *
 * The distilled reason flows into errorMessage on the failed-file callback,
 * so the Documents tab shows WHY a file failed, and dlfail003extract warns it
 * to the debug sidebar. If the result fetch itself fails, the file still
 * routes to the failure path with the best available detail.
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const SWITCH_ID = "60fe313073feb66d"; // task_status switch (success/failure/else)
const FAIL_BATCH_ID = "ingest001failbatch";
const FAIL_DEBUG_ID = "rrr002failuredbg";

const URL_NODE_ID = "dlfail001url";
const HTTP_NODE_ID = "dlfail002http";
const EXTRACT_NODE_ID = "dlfail003extract";

const URL_FUNC = [
  "// [docling-fail-detail] fetch the failed task's result so the real error",
  "// reaches failed-file telemetry instead of a generic \"Docling task failed\".",
  "const doclingBase = (msg._doclingBase || env.get(\"DOCLING_BASE_URL\") || \"http://docling.rag.svc.cluster.local:5001\").replace(/\\/$/, \"\");",
  "msg._dlStatusPayload = msg.payload; // keep the status body as fallback detail",
  "msg.method = \"GET\";",
  "msg.url = doclingBase + \"/v1/result/\" + msg.task_id;",
  "return msg;"
].join("\n");

const EXTRACT_FUNC = [
  "// [docling-fail-detail] distill the failure reason from the result body",
  "// (docling-serve reports conversion errors there), falling back to the",
  "// status payload, then to a generic message. The reason flows into",
  "// errorMessage on the failed-file callback so the Documents tab shows WHY.",
  "// A specific upstream reason (e.g. the poll-timeout message) is preserved.",
  "const existing = (msg._ingestFailReason || \"\").toString();",
  "if (existing && existing !== \"Docling task failed\") {",
  "  delete msg._dlStatusPayload;",
  "  node.warn(\"[docling-fail-detail] \" + (msg.source_file || msg.filename || \"?\") + \": \" + existing.slice(0, 300));",
  "  return msg;",
  "}",
  "const p = (msg.payload && typeof msg.payload === \"object\") ? msg.payload : {};",
  "let reason = \"\";",
  "if (p.error_message) reason = String(p.error_message);",
  "else if (p.error) reason = typeof p.error === \"string\" ? p.error : JSON.stringify(p.error);",
  "else if (Array.isArray(p.errors) && p.errors.length) reason = JSON.stringify(p.errors);",
  "else if (p.detail) reason = typeof p.detail === \"string\" ? p.detail : JSON.stringify(p.detail);",
  "if (!reason && p.document && Array.isArray(p.document.errors) && p.document.errors.length) {",
  "  reason = JSON.stringify(p.document.errors);",
  "}",
  "if (!reason && typeof msg.payload === \"string\" && msg.payload.trim()) {",
  "  reason = msg.payload.trim();",
  "}",
  "if (!reason && msg._dlStatusPayload) {",
  "  try {",
  "    const s = JSON.stringify(msg._dlStatusPayload);",
  "    if (s && s !== \"{}\") reason = \"status=\" + s;",
  "  } catch (e) {}",
  "}",
  "if (!reason) {",
  "  reason = \"no error detail from result endpoint (HTTP \" + (msg.statusCode || \"?\") + \")\";",
  "}",
  "msg._ingestFailReason = (\"Docling failed: \" + reason).slice(0, 500);",
  "delete msg._dlStatusPayload;",
  "node.warn(\"[docling-fail-detail] \" + (msg.source_file || msg.filename || msg.task_id || \"?\") + \": \" + msg._ingestFailReason.slice(0, 300));",
  "return msg;"
].join("\n");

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

  const statusSwitch = flows.find((n) => n && n.id === SWITCH_ID);
  const failBatch = flows.find((n) => n && n.id === FAIL_BATCH_ID);
  if (!statusSwitch || !failBatch) {
    console.error("ERROR: status switch or fail-batch node not found; aborting.");
    process.exit(2);
  }

  if (flows.some((n) => n && n.id === URL_NODE_ID)) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  const failureWires = statusSwitch.wires[1] || [];
  if (!failureWires.includes(FAIL_BATCH_ID)) {
    console.error("ERROR: switch failure output does not target fail-batch; aborting.");
    process.exit(3);
  }

  // failure output: keep the full-msg debug tap, reroute fail-batch through the
  // result-fetch chain.
  statusSwitch.wires[1] = failureWires
    .filter((id) => id !== FAIL_BATCH_ID)
    .concat([URL_NODE_ID]);

  const z = statusSwitch.z;
  const baseX = statusSwitch.x;
  const baseY = statusSwitch.y;

  const urlNode = {
    id: URL_NODE_ID,
    type: "function",
    z,
    name: "docling failure result URL",
    func: URL_FUNC,
    outputs: 1,
    timeout: "",
    noerr: 0,
    initialize: "",
    finalize: "",
    libs: [],
    x: baseX + 180,
    y: baseY + 120,
    wires: [[HTTP_NODE_ID]]
  };

  const httpNode = {
    id: HTTP_NODE_ID,
    type: "http request",
    z,
    name: "docling failure result",
    method: "use",
    ret: "obj",
    paytoqs: "ignore",
    url: "",
    tls: "",
    persist: false,
    proxy: "",
    insecureHTTPParser: false,
    authType: "",
    senderr: true,
    headers: [],
    x: baseX + 380,
    y: baseY + 120,
    wires: [[EXTRACT_NODE_ID]]
  };

  const extractNode = {
    id: EXTRACT_NODE_ID,
    type: "function",
    z,
    name: "extract docling failure detail",
    func: EXTRACT_FUNC,
    outputs: 1,
    timeout: "",
    noerr: 0,
    initialize: "",
    finalize: "",
    libs: [],
    x: baseX + 600,
    y: baseY + 120,
    wires: [[FAIL_BATCH_ID]]
  };

  const idx = flows.indexOf(statusSwitch);
  flows.splice(idx + 1, 0, urlNode, httpNode, extractNode);
  console.log("  patched  status switch failure -> result fetch -> fail batch");
  console.log("  added    dlfail001url / dlfail002http / dlfail003extract");

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  console.log("Done. Docling failure detail chain applied.");
}

main();

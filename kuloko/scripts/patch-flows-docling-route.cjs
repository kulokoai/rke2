#!/usr/bin/env node
/**
 * Route a share of Docling conversions to the CPU-only replica (docling-cpu).
 *
 * Docling-serve tasks are in-memory per pod, so convert/status/result for one
 * file MUST all hit the same backend. Instead of load-balancing one Service
 * (which would break task polling), the convert URL builder picks a base by
 * deterministic filename hash and pins it on msg._doclingBase; the status and
 * result builders reuse it. OCR retries recompute the same hash, so a file
 * always talks to the same backend.
 *
 * Work-aware assignment (composes with the two-pass OCR hybrid):
 *   - OCR passes (msg._doclingOcrAttempt === "ocr") ALWAYS run on the GPU
 *     pod — EasyOCR/layout is several times faster there.
 *   - Fast text-extraction passes are cheap on CPU, so DOCLING_CPU_SHARE%
 *     of them go to the CPU replica. A scanned PDF that lands on the CPU
 *     pod fails its fast pass quickly (little text) and its OCR retry is
 *     then forced to the GPU pod.
 *
 * Tunable via Node-RED container env (set by deploy.sh):
 *   DOCLING_BASE_URL       primary (GPU) base, default in-cluster service URL
 *   DOCLING_CPU_BASE_URL   CPU replica base; empty = feature off
 *   DOCLING_CPU_SHARE      0-100 percent of fast-pass conversions routed to
 *                          the CPU replica; 0 = all traffic to the GPU pod
 *                          (identical to the pre-patch behavior)
 *
 * Idempotent — safe to run from deploy.sh before seeding the ConfigMap.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const CONVERT_NODE_ID = "0c52117d087235f8"; // "function 4" — convert/file/async URL
const STATUS_NODE_ID = "1fb7fdfcb3a4aeeb";  // "function 6" — status/poll URL
const RESULT_NODE_ID = "d68bea7c31dee806";  // "inspect"    — result URL

const CONVERT_FUNC = `// [docling-route] pick a backend per file; tasks are pod-local so status/result must reuse it.
// OCR passes always run on the GPU pod (much faster); fast text-extraction
// passes are cheap, so DOCLING_CPU_SHARE% of them go to the CPU replica.
const primary = (env.get("DOCLING_BASE_URL") || "http://docling.rag.svc.cluster.local:5001").replace(/\\/$/, "");
const cpuBase = (env.get("DOCLING_CPU_BASE_URL") || "").toString().replace(/\\/$/, "");
const share = parseInt((env.get("DOCLING_CPU_SHARE") || "0").toString(), 10) || 0;
const attempt = (msg._doclingOcrAttempt || "fast").toString();
let base = primary;
if (cpuBase && share > 0 && attempt !== "ocr") {
  const name = (msg.filename || msg.filepath || "").toString();
  let h = 0;
  for (let i = 0; i < name.length; i++) h = ((h * 31) + name.charCodeAt(i)) >>> 0;
  if ((h % 100) < share) base = cpuBase;
}
msg._doclingBase = base;
msg.url = \`\${base}/v1/convert/file/async\`;
return msg;`;

const STATUS_FUNC = `// [docling-route] poll the same backend that accepted the convert task.
const doclingBase = (msg._doclingBase || env.get("DOCLING_BASE_URL") || "http://docling.rag.svc.cluster.local:5001").replace(/\\/$/, "");
msg.url = \`\${doclingBase}/v1/status/poll/\${msg.task_id}\`;
return msg;`;

const RESULT_FUNC = `// [docling-route] fetch the result from the backend that ran the task.
const doclingBase = (msg._doclingBase || env.get("DOCLING_BASE_URL") || "http://docling.rag.svc.cluster.local:5001").replace(/\\/$/, "");
msg.url = \`\${doclingBase}/v1/result/\${msg.task_id}\`;
node.warn("statusCode=" + msg.statusCode +
          " task_id=" + msg.task_id +
          " keys=" + JSON.stringify(Object.keys(msg.payload || {})));
return msg;`;

function main() {
  if (!fs.existsSync(FLOWS_PATH)) {
    console.error("patch-flows-docling-route: missing", FLOWS_PATH);
    process.exit(1);
  }

  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const byId = new Map(flows.map((n) => [n.id, n]));
  let changed = 0;

  const targets = [
    [CONVERT_NODE_ID, CONVERT_FUNC, "docling convert URL (routed)"],
    [STATUS_NODE_ID, STATUS_FUNC, "docling status URL (routed)"],
    [RESULT_NODE_ID, RESULT_FUNC, "docling result URL (routed)"]
  ];

  for (const [id, func, name] of targets) {
    const node = byId.get(id);
    if (!node) {
      console.error("patch-flows-docling-route: node not found:", id);
      process.exit(1);
    }
    if (node.func !== func) {
      node.func = func;
      changed += 1;
      console.log("  updated func", id);
    }
    if (node.name !== name) {
      node.name = name;
      changed += 1;
    }
  }

  if (changed === 0) {
    console.log("patch-flows-docling-route: already patched, no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-docling-route: updated ragtiny.json (${changed} change(s))`);
}

main();

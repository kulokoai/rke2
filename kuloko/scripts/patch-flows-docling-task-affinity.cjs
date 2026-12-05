#!/usr/bin/env node
/**
 * OAQ-3 scoped fix (approved by Mub 2026-07-07): Docling task affinity.
 *
 * The docling-route node ("function 4") picks a backend per file and stashes
 * it on the msg — its own comment says "tasks are pod-local so status/result
 * must reuse it" — but BOTH task-follow-up nodes rebuilt their URLs from
 * DOCLING_BASE_URL, so any convert submitted to the CPU replica
 * (DOCLING_CPU_SHARE hash-share and default OCR passes) was polled on the
 * wrong instance: 404 → task_status "unknown" → retried forever. Roughly
 * half the corpus, deterministically by filename, could never index.
 *
 * Fix: status-poll ("function 6") and result-fetch ("inspect") prefer
 * msg._doclingBase (set at submit time) and keep the env value strictly as a
 * fallback for msgs that never went through the router. No topology change.
 *
 * Idempotent, marker-guarded, timestamped backup (CLAUDE.md rule 1).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const STATUSPOLL_ID = "1fb7fdfcb3a4aeeb"; // "function 6" — builds /v1/status/poll URL
const RESULTFETCH_ID = "d68bea7c31dee806"; // "inspect"  — builds /v1/result URL

const ANCHOR =
  `const doclingBase = (env.get("DOCLING_BASE_URL") || "http://docling.rag.svc.cluster.local:5001").replace(/\\/$/, "");`;
const REPLACEMENT =
  `// [oaq3-task-affinity] tasks are pod-local: follow up on the SAME backend
const doclingBase = (msg._doclingBase || env.get("DOCLING_BASE_URL") || "http://docling.rag.svc.cluster.local:5001").toString().replace(/\\/$/, "");`;
const MARKER = "[oaq3-task-affinity]";

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const byId = Object.fromEntries(flows.map((n) => [n.id, n]));
let changed = 0;

for (const [id, label] of [
  [STATUSPOLL_ID, "status poll (function 6)"],
  [RESULTFETCH_ID, "result fetch (inspect)"],
]) {
  const n = byId[id];
  if (!n) {
    console.error(`patch-flows-docling-task-affinity: node not found: ${id} (${label})`);
    process.exit(1);
  }
  if ((n.func || "").includes(MARKER)) continue; // already patched
  if (!(n.func || "").includes(ANCHOR)) {
    console.error(
      `patch-flows-docling-task-affinity: anchor missing in ${label} — refusing partial patch`
    );
    process.exit(1);
  }
  n.func = n.func.replace(ANCHOR, REPLACEMENT);
  changed++;
  console.log(`  patched ${label}`);
}

if (changed === 0) {
  console.log("patch-flows-docling-task-affinity: already patched, no changes");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = `${FLOWS_PATH}.bak-docling-task-affinity-${stamp}`;
fs.copyFileSync(FLOWS_PATH, bak);
console.log(`  backup: ${path.basename(bak)}`);

fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
console.log(`patch-flows-docling-task-affinity: updated ragtiny.json (${changed} change(s))`);

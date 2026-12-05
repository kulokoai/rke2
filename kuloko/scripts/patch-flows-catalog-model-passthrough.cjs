#!/usr/bin/env node
/**
 * WP1a-4b — honour gateway-validated catalog model tags in generation.
 *
 * Gap found while wiring the two-model concurrency exit test: the WP1a-2
 * classified-query adapter collapsed chat_model to the legacy binary
 * ('deepseek-coder-v2' | '14b'), and "build prompt" mapped anything else to
 * the env default — so a query naming mistral generated on qwen, silently.
 * The kuloko-api gateway already validates chat_model against the caller's
 * allowed catalog set (403 + audit on refusal), so the flow can trust and
 * honour the tag verbatim.
 *
 * Ownership split (one patch script owns each node's canonical text):
 *   - the adapter passthrough lives in patch-flows-classified-query.cjs,
 *     which upserts that node's full definition — folding the change there
 *     keeps re-runs of that script from clobbering this one;
 *   - THIS script patches only Mike's "build prompt" (fff006buildprompt),
 *     string-replace style (the patch-flows-preingest.cjs pattern):
 *       1. a non-alias, non-empty chat_model becomes MODEL;
 *       2. catalog passthrough tags generate at num_ctx <= 4096 — the
 *          operating point every catalog vram_mb figure was measured at
 *          (docs/gpu-concurrency.md; the 70 GB deepseek-at-32k lesson).
 *          Legacy aliases keep their existing behaviour untouched.
 *
 * Idempotent — guarded by the [wp1a4b-model] marker in build prompt.
 * Timestamped backup. Deploy: docker compose -p kuloko restart node-red
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const BUILDPROMPT_ID = "fff006buildprompt"; // "build prompt"
const MARKER = "[wp1a4b-model]";

function mustReplace(src, from, to, what) {
  if (!src.includes(from)) {
    console.error("FATAL: anchor not found (" + what + ")");
    process.exit(1);
  }
  return src.replace(from, to);
}

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const buildprompt = flows.find((n) => n.id === BUILDPROMPT_ID);
if (!buildprompt) {
  console.error("FATAL: node not found: " + BUILDPROMPT_ID);
  process.exit(1);
}
if (buildprompt.func.includes(MARKER)) {
  console.log("Already patched ([wp1a4b-model] marker present) — nothing to do.");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = FLOWS_PATH + ".bak-catalog-model-passthrough-" + stamp;
fs.copyFileSync(FLOWS_PATH, bak);
console.log("backup: " + bak);

// 1) honour a validated full tag
buildprompt.func = mustReplace(
  buildprompt.func,
  "if (cm === '14b') MODEL = chatGeneral;\nelse if (cm === 'deepseek-coder-v2') MODEL = chatCode;\nmsg.model = MODEL;",
  "if (cm === '14b') MODEL = chatGeneral;\n" +
  "else if (cm === 'deepseek-coder-v2') MODEL = chatCode;\n" +
  "// [wp1a4b-model] any other non-empty value is a full catalog tag, already\n" +
  "// validated against the caller's allowed set by the kuloko-api gateway.\n" +
  "else if (opts.chat_model) MODEL = opts.chat_model.toString();\n" +
  "msg.model = MODEL;",
  "build-prompt model select"
);

// 2) catalog tags generate at the measured operating point
buildprompt.func = mustReplace(
  buildprompt.func,
  "  if (cm === '14b') genOpts.num_ctx = Math.min(genOpts.num_ctx || 8192, 4096);",
  "  // [wp1a4b-model] catalog passthrough tags hold their measured num_ctx\n" +
  "  // (vram_mb is only true at 4096 — docs/gpu-concurrency.md); the legacy\n" +
  "  // aliases keep their existing behaviour.\n" +
  "  if (cm === '14b' || (opts.chat_model && cm !== 'deepseek-coder-v2')) genOpts.num_ctx = Math.min(genOpts.num_ctx || 8192, 4096);",
  "build-prompt num_ctx cap"
);

if (!buildprompt.func.includes(MARKER)) {
  console.error("FATAL: post-check failed, marker missing after patch");
  process.exit(1);
}

fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4));
console.log("patched " + BUILDPROMPT_ID + " (" + MARKER + ").");
console.log("Deploy: docker compose -p kuloko restart node-red");

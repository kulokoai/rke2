#!/usr/bin/env node
/**
 * Model-aware context budget + conversation history in generation
 * (the Mistral "Not found in provided context" fix, 2026-07-08).
 *
 * Evidence (docs/open-architecture-questions.md OAQ-5 note + repro): the
 * same ~8,600-char handoff prompt is ~3,263 tokens for qwen but ~3,817 for
 * mistral (denser tokenizer on structured text). Past num_ctx Ollama
 * truncates SILENTLY (prompt_eval_count pins at num_ctx-1 and both models
 * fail); just under it the 7B's recall in confusable distractor content
 * already degrades. Conversation history, collected by the UI since WP6,
 * never reached generation on any path — it now does, charged against the
 * same budget.
 *
 * Edits to Mike's "build prompt" (string-replace, the preingest pattern):
 *   1. genOpts.num_ctx for catalog passthrough tags comes from the
 *      CATALOG's num_ctx (via the gateway handoff), not a hardcoded 4096.
 *   2. Retrieval context chars capped by the catalog's measured
 *      ctx_char_budget for the selected model, and reduced by the chars
 *      the history block consumes.
 *   3. The catalog-tag prompt branch (and the '14b' default branch) gain a
 *      clearly-fenced "Conversation so far" section ABOVE Context, marked
 *      reference-only so grounding rules still bind to Context.
 *
 * Depends on: patch-flows-classified-query.cjs (adapter passes num_ctx /
 * ctx_chars / history in query_opts) and the [wp1a4b-model] passthrough
 * patch (whose num_ctx line this script rewrites — that script is
 * marker-guarded and never re-applies, so single ownership holds).
 *
 * Idempotent — guarded by the [model-ctx-budget] marker. Timestamped
 * backup. Deploy: docker compose -p kuloko restart node-red
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const BUILDPROMPT_ID = "fff006buildprompt";
const MARKER = "[model-ctx-budget]";

function mustReplace(src, from, to, what) {
  if (!src.includes(from)) {
    console.error("FATAL: anchor not found (" + what + ")");
    process.exit(1);
  }
  return src.replace(from, to);
}

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const bp = flows.find((n) => n.id === BUILDPROMPT_ID);
if (!bp) {
  console.error("FATAL: node not found: " + BUILDPROMPT_ID);
  process.exit(1);
}
if (bp.func.includes(MARKER)) {
  console.log("Already patched ([model-ctx-budget] marker present) — nothing to do.");
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = FLOWS_PATH + ".bak-model-ctx-budget-" + stamp;
fs.copyFileSync(FLOWS_PATH, bak);
console.log("backup: " + bak);

let f = bp.func;

// 1) catalog num_ctx for passthrough tags (rewrites the wp1a4b cap line)
f = mustReplace(
  f,
  "  if (cm === '14b' || (opts.chat_model && cm !== 'deepseek-coder-v2')) genOpts.num_ctx = Math.min(genOpts.num_ctx || 8192, 4096);",
  "  if (cm === '14b') genOpts.num_ctx = Math.min(genOpts.num_ctx || 8192, 4096);\n" +
  "  // [model-ctx-budget] catalog tags run at the num_ctx their measured\n" +
  "  // figures hold at — from the catalog via the gateway, not hardcoded.\n" +
  "  else if (opts.chat_model && cm !== 'deepseek-coder-v2') genOpts.num_ctx = Math.min(genOpts.num_ctx || 8192, Number.parseInt(opts.num_ctx, 10) || 4096);",
  "num_ctx from catalog"
);

// 2) per-model context budget + history charge, after ALL existing
//    narrowing, right where the working cap is frozen
f = mustReplace(
  f,
  "const MAX_CTX_CHARS = maxCtxChars;",
  "// [model-ctx-budget] the selected model's measured retrieval budget\n" +
  "// (catalog ctx_char_budget) caps context chars; the history block is\n" +
  "// charged against the same budget so sources are never pushed past the\n" +
  "// model's window by conversation memory.\n" +
  "if (opts.ctx_chars) maxCtxChars = Math.min(maxCtxChars, Number.parseInt(opts.ctx_chars, 10) || maxCtxChars);\n" +
  "let histText = '';\n" +
  "if (!isDashboard) {\n" +
  "  const hTurns = Array.isArray(opts.history) ? opts.history.slice(-10) : [];\n" +
  "  const hParts = [];\n" +
  "  for (const t of hTurns) {\n" +
  "    if (!t || !t.content) continue;\n" +
  "    hParts.push((t.role === 'assistant' ? 'Assistant: ' : 'User: ') + String(t.content).slice(0, 800));\n" +
  "  }\n" +
  "  histText = hParts.join('\\n');\n" +
  "  if (histText.length > 2400) histText = histText.slice(-2400);\n" +
  "  if (histText) maxCtxChars = Math.max(1500, maxCtxChars - histText.length);\n" +
  "}\n" +
  "const HIST_BLOCK = histText ? 'Conversation so far (reference only - it is NOT source material):\\n' + histText + '\\n\\n' : '';\n" +
  "const MAX_CTX_CHARS = maxCtxChars;",
  "budget + history assembly"
);

// 3a) history section in the catalog-tag (else) prompt branch
f = mustReplace(
  f,
  "Sources: <comma-separated SOURCE filenames actually used>\\n\\nContext:\\n${ctx}",
  "Sources: <comma-separated SOURCE filenames actually used>\\n\\n${HIST_BLOCK}Context:\\n${ctx}",
  "history in catalog-tag prompt"
);

// 3b) history section in the '14b' default non-list branch
f = mustReplace(
  f,
  "- Do NOT use bullet points or headings unless the question asks for a list.\\n\\nContext:\\n${ctx}",
  "- Do NOT use bullet points or headings unless the question asks for a list.\\n\\n${HIST_BLOCK}Context:\\n${ctx}",
  "history in 14b prompt"
);

if (!f.includes(MARKER)) {
  console.error("FATAL: post-check failed, marker missing");
  process.exit(1);
}
bp.func = f;
fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4));
console.log("patched " + BUILDPROMPT_ID + " (" + MARKER + ").");
console.log("Deploy: docker compose -p kuloko restart node-red");

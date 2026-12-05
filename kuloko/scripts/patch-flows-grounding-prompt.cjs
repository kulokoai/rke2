#!/usr/bin/env node
/**
 * Grounding-prompt v2 for catalog-tag models (Nightjar fix, part 2).
 *
 * A/B-measured 2026-07-08 against the live distractor mix (stale marker
 * docs outranking the answer doc, needle-last): the added check-every-
 * snippet / quote-verbatim instructions flip mistral:7b from a
 * conservative "Not found in provided context" to the correct grounded
 * answer, 3/3 deterministic, and do not change qwen's behaviour. Small
 * models default to the escape hatch under confusable distractors; the
 * instruction makes the exhaustive-scan expectation explicit.
 *
 * Patches ONLY the catalog-tag (else) prompt branch in Mike's
 * "build prompt" — the legacy '14b'/'deepseek-coder-v2' alias branches
 * keep their existing prompts.
 *
 * Idempotent — guarded by [grounding-v2]. Timestamped backup.
 * Deploy: docker compose -p kuloko restart node-red
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const BUILDPROMPT_ID = "fff006buildprompt";
const MARKER = "[grounding-v2]";

const OLD_RULES =
  "You are answering questions using only the provided context snippets.\\n\\nRules:\\n- Use ONLY the provided context.\\n- Do not speculate or hedge.\\n- For total/sum questions, extract the relevant billed amounts from context and calculate the sum.\\n- Answer from the context when the information is present. Only say \\\"Not found in provided context\\\" when the answer truly cannot be determined from the context.\\n- Do NOT output placeholder labels like \\\"Line 1\\\" or \\\"Line 2\\\".";

const NEW_RULES =
  "You are answering questions using only the provided context snippets. /* " + MARKER + " */\\n\\nRules:\\n- Use ONLY the provided context.\\n- Check EVERY snippet from first to last before answering; the answer is often in a later snippet.\\n- If any snippet states the answer, quote it verbatim.\\n- Do not speculate or hedge.\\n- For total/sum questions, extract the relevant billed amounts from context and calculate the sum.\\n- Only say \\\"Not found in provided context\\\" after checking every snippet and finding nothing that answers the question.\\n- Do NOT output placeholder labels like \\\"Line 1\\\" or \\\"Line 2\\\".";

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const bp = flows.find((n) => n.id === BUILDPROMPT_ID);
if (!bp) {
  console.error("FATAL: node not found");
  process.exit(1);
}
if (bp.func.includes(MARKER)) {
  console.log("Already patched ([grounding-v2] marker present) — nothing to do.");
  process.exit(0);
}
if (!bp.func.includes(OLD_RULES)) {
  console.error("FATAL: anchor not found (catalog-tag prompt rules)");
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = FLOWS_PATH + ".bak-grounding-prompt-" + stamp;
fs.copyFileSync(FLOWS_PATH, bak);
console.log("backup: " + bak);

bp.func = bp.func.replace(OLD_RULES, NEW_RULES);
fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4));
console.log("patched " + BUILDPROMPT_ID + " (" + MARKER + ").");

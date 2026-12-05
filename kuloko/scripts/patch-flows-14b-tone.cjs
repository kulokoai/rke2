#!/usr/bin/env node
/**
 * Restore the softened-factual / conversational 14B tone in
 * appliance/ragtiny.json `fff006buildprompt`.
 *
 * This change was originally shipped against the old flows.json
 * (commit 08de76d) and was lost when the branch lineage was overwritten by a
 * force-push. It is re-applied here against the current single-stack flow,
 * whose build-prompt node has a different (env-driven) structure.
 *
 * Two surgical edits inside the function body:
 *   1. Generation options: add a 14B profile (num_predict floor 360,
 *      temperature 0.25, top_p 0.9, repeat_penalty 1.05) so replies have room
 *      to breathe and read naturally instead of clipped/robotic.
 *   2. RAG prompt: insert a 14B-specific conversational template between the
 *      deepseek-coder branch and the strict two-line fallback. The strict
 *      template is preserved as the fallback for any non-14b / non-code caller.
 *
 * The file is written with the same serialization it uses (4-space indent,
 * CRLF, ASCII-safe \\uXXXX escaping for non-ASCII), so only the target node's
 * func changes — minimal diff, original formatting preserved.
 *
 * Idempotent: re-running detects the conversational template and exits 0.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const TARGET_NODE_ID = "fff006buildprompt";

// ---- Edit 1: 14B generation options ---------------------------------------

const OLD_GENOPTS =
  "if (cm === 'deepseek-coder-v2') {\n" +
  "  genOpts.num_predict = numPredictCode;\n" +
  "  genOpts.temperature = queryTempCode;\n" +
  "  genOpts.num_ctx = numCtx;\n" +
  "}";

const NEW_GENOPTS =
  OLD_GENOPTS +
  "\nif (cm === '14b') {\n" +
  "  genOpts.num_predict = Math.max(numPredict, 360);\n" +
  "  genOpts.temperature = 0.25;\n" +
  "  genOpts.top_p = 0.9;\n" +
  "  genOpts.repeat_penalty = 1.05;\n" +
  "}";

// ---- Edit 2: conversational 14B prompt template ---------------------------
// `\\n` in this source becomes a literal backslash-n in the func body, exactly
// as the existing prompt templates encode their newlines.

const CONVERSATIONAL_TEMPLATE_14B =
  "`You are a knowledgeable assistant answering questions for a business user, grounded ONLY in the indexed document snippets below." +
  "\\n\\nHow to respond:" +
  "\\n- Lead with the direct answer in plain English, then add one or two short supporting sentences if the context warrants it." +
  "\\n- Use light connective phrasing such as \"Based on the data,\" or \"It looks like\" - keep it natural, not formal." +
  "\\n- Stay grounded: do not invent figures, dates, or names that are not in the context." +
  "\\n- If the context truly does not answer the question, say so in a single sentence and suggest what document the user could add." +
  "\\n- Keep the whole reply to roughly 3 to 5 sentences." +
  "\\n- Do NOT append a \"Sources:\" line - the user interface lists sources separately." +
  "\\n- Do NOT use bullet points or headings unless the question asks for a list." +
  "\\n\\nContext:\\n${ctx}\\n\\nQuestion: ${msg.query}\\n\\nAnswer:`";

// Unique anchor: the strict-template assignment in the existing `else` branch.
const OLD_PROMPT_ANCHOR =
  "} else {\n  ragPrompt = `You are answering questions using only the provided context snippets.";

const NEW_PROMPT_ANCHOR =
  "} else if (cm === '14b') {\n  ragPrompt = " +
  CONVERSATIONAL_TEMPLATE_14B +
  ";\n} else {\n  ragPrompt = `You are answering questions using only the provided context snippets.";

const CONVERSATIONAL_MARKER = "knowledgeable assistant answering questions for a business user";

function applyReplace(source, oldStr, newStr, label) {
  const occ = source.split(oldStr).length - 1;
  if (occ === 0) return { source, status: "anchor-missing", label };
  if (occ > 1) return { source, status: "anchor-ambiguous", label, occ };
  return { source: source.split(oldStr).join(newStr), status: "patched", label };
}

// Serialize matching the file's existing style: 4-space indent, ASCII-safe
// \uXXXX escaping for non-ASCII, CRLF line endings, trailing newline.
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
  const node = flows.find((n) => n && n.id === TARGET_NODE_ID);
  if (!node || typeof node.func !== "string") {
    console.error(`ERROR: node ${TARGET_NODE_ID} not found (or has no func).`);
    process.exit(2);
  }

  if (node.func.includes(CONVERSATIONAL_MARKER)) {
    console.log("Already patched (conversational 14B template present). Nothing to do.");
    return;
  }

  let body = node.func;
  const steps = [];
  let r = applyReplace(body, OLD_GENOPTS, NEW_GENOPTS, "14B genOpts profile");
  steps.push(r);
  body = r.source;
  r = applyReplace(body, OLD_PROMPT_ANCHOR, NEW_PROMPT_ANCHOR, "conversational prompt branch");
  steps.push(r);
  body = r.source;

  const bad = steps.filter((s) => s.status !== "patched");
  if (bad.length > 0) {
    console.error("ERROR: aborting without writing. Problem anchors:");
    for (const s of bad) console.error(`  - ${s.label}: ${s.status}${s.occ ? " (" + s.occ + " occurrences)" : ""}`);
    process.exit(3);
  }

  node.func = body;
  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));

  for (const s of steps) console.log(`  ${s.status.padEnd(8)} ${s.label}`);
  console.log(`Done. Restored conversational 14B tone in ${TARGET_NODE_ID}.`);
}

main();

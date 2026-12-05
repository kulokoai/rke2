#!/usr/bin/env node
/**
 * Patch appliance/ragtiny.json to carry conversation history through /query.
 *
 * What it does:
 * - fff002extractquery: reads `history` ([{role, content}, ...]) from the
 *   request payload, sanitizes it (max 6 messages, 800 chars each, 2400 chars
 *   total, newest kept first) and stores it on msg.query_opts.history.
 *   The embedding/retrieval input stays the raw current question.
 * - fff006buildprompt: renders the kept turns as a "Conversation so far"
 *   block just before the RAG context in both the general (qwen) and code
 *   (deepseek) prompt templates.
 *
 * MUST run after patch-flows-streaming-ragtiny.cjs: that script rewrites the
 * extract query function from scratch on every deploy, which would erase this
 * patch if the order were reversed. deploy.sh runs this one last.
 *
 * Idempotent via the [chat-history] marker in each patched function.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[chat-history]";

// ── extract query (fff002extractquery) ─────────────────────────────────────
// Anchor: the line that finalizes chat_model inside the object-payload branch.
const EXTRACT_ANCHOR =
  "  if (cm === '14b' || cm === 'deepseek-coder-v2') msg.query_opts.chat_model = cm;\n";

const EXTRACT_INSERT = [
  "  // [chat-history] sanitize prior turns sent by the UI",
  "  const histMaxMsgs = parseInt((env.get(\"CHAT_HISTORY_MAX_MESSAGES\") || \"6\").toString(), 10) || 6;",
  "  const histMaxPerMsg = parseInt((env.get(\"CHAT_HISTORY_MAX_CHARS_PER_MSG\") || \"800\").toString(), 10) || 800;",
  "  const histMaxTotal = parseInt((env.get(\"CHAT_HISTORY_TOTAL_CHARS\") || \"2400\").toString(), 10) || 2400;",
  "  const histIn = Array.isArray(inPayload.history) ? inPayload.history : [];",
  "  const histClean = [];",
  "  for (const h of histIn.slice(-histMaxMsgs)) {",
  "    if (!h || typeof h !== 'object') continue;",
  "    const role = h.role === 'assistant' ? 'assistant' : (h.role === 'user' ? 'user' : null);",
  "    const content = (h.content || '').toString().trim();",
  "    if (!role || !content) continue;",
  "    histClean.push({ role: role, content: content.slice(0, histMaxPerMsg) });",
  "  }",
  "  let histTotal = 0;",
  "  const histKept = [];",
  "  for (let i = histClean.length - 1; i >= 0; i--) {",
  "    if (histTotal + histClean[i].content.length > histMaxTotal) break;",
  "    histTotal += histClean[i].content.length;",
  "    histKept.unshift(histClean[i]);",
  "  }",
  "  if (histKept.length) msg.query_opts.history = histKept;",
  ""
].join("\n");

// ── build prompt (fff006buildprompt) ────────────────────────────────────────
// Anchor: the declaration right before the two prompt template assignments.
const PROMPT_ANCHOR = "let ragPrompt;\n";

const PROMPT_INSERT = [
  "// [chat-history] render prior turns ahead of the RAG context",
  "const histTurns = Array.isArray(opts.history) ? opts.history : [];",
  "let histBlock = '';",
  "if (histTurns.length) {",
  "  const histLines = histTurns.map(h => (h.role === 'assistant' ? 'Assistant: ' : 'User: ') + h.content);",
  "  histBlock = '\\n\\nConversation so far (use it only to resolve follow-up references like \"it\" or \"that\"; the context snippets remain the sole source of facts):\\n' + histLines.join('\\n');",
  "}",
  ""
].join("\n");

// Source text of the context section inside BOTH template literals
// (note: these are the literal characters backslash-n in the function source,
// not real newlines).
const CTX_SOURCE = "\\n\\nContext:\\n${ctx}";
const CTX_REPLACEMENT = "${histBlock}\\n\\nContext:\\n${ctx}";

function patchExtractQuery(func) {
  if (func.includes(MARKER)) {
    // Re-apply history sanitization when upstream patches reset hardcoded limits.
    const legacyBlock =
      /\/\/ \[chat-history\][\s\S]*?if \(histKept\.length\) msg\.query_opts\.history = histKept;\n/;
    if (legacyBlock.test(func)) {
      return func.replace(legacyBlock, EXTRACT_INSERT);
    }
    return func;
  }
  if (!func.includes(EXTRACT_ANCHOR)) {
    throw new Error("extract query anchor not found; upstream patch changed?");
  }
  return func.replace(EXTRACT_ANCHOR, EXTRACT_ANCHOR + EXTRACT_INSERT);
}

function patchBuildPrompt(func) {
  if (func.includes(MARKER)) return func;
  if (!func.includes(PROMPT_ANCHOR)) {
    throw new Error("build prompt anchor 'let ragPrompt;' not found");
  }
  const ctxCount = func.split(CTX_SOURCE).length - 1;
  if (ctxCount < 2) {
    throw new Error(
      `expected 2 '...Context:' template sections, found ${ctxCount}`
    );
  }
  let out = func.replace(PROMPT_ANCHOR, PROMPT_INSERT + PROMPT_ANCHOR);
  out = out.split(CTX_SOURCE).join(CTX_REPLACEMENT);
  return out;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);

  const extract = flows.find((n) => n && n.id === "fff002extractquery");
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!extract || !build) {
    throw new Error("missing fff002extractquery or fff006buildprompt node");
  }

  extract.func = patchExtractQuery(extract.func);
  build.func = patchBuildPrompt(build.func);

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-chat-history] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-chat-history] patched appliance/ragtiny.json");
  console.log("  - fff002extractquery: history sanitization (env: CHAT_HISTORY_*)");
  console.log("  - fff006buildprompt: 'Conversation so far' block before Context");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-chat-history] FAILED:", err.message);
  process.exit(1);
}

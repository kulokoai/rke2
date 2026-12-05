#!/usr/bin/env node
/**
 * List/table queries: use a list-friendly 14B prompt and higher num_predict.
 *
 * Idempotent via [query-list-intent] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[query-list-intent]";

const BILLING_LINE =
  "const isBillingTotal = !isDashboard && /(how much|total|sum|overall|combined|grand total)/.test(qLower) && /(bill|billed|billing|invoice|amount|due)/.test(qLower);\n";

const LIST_DETECT =
  BILLING_LINE +
  "const isListQuery = !isDashboard && !isBillingTotal && /(\\blist\\b|\\btable\\b|show me all|enumerate|each of|from\\s+[a-z]+\\s+to\\s+[a-z]+|genealogy|family tree|age at which|ages? at death|who begat|how many|can you name|name all|list all|name the)/i.test(qLower); // " +
  MARKER +
  "\n";

const LIST_REGEX_OLD =
  "const isListQuery = !isDashboard && !isBillingTotal && /(\\blist\\b|\\btable\\b|show me all|enumerate|each of|from\\s+[a-z]+\\s+to\\s+[a-z]+|genealogy|family tree|age at which|ages? at death|who begat)/i.test(qLower); // " +
  MARKER +
  "\n";

const PROMPT_14B_OLD =
  "} else if (cm === '14b') {\n" +
  "  ragPrompt = `You are a knowledgeable assistant answering questions for a business user, grounded ONLY in the indexed document snippets below.\\n\\nHow to respond:\\n- Lead with the direct answer in plain English, then add one or two short supporting sentences if the context warrants it.\\n- Use light connective phrasing such as \"Based on the data,\" or \"It looks like\" - keep it natural, not formal.\\n- Stay grounded: do not invent figures, dates, or names that are not in the context.\\n- If the context truly does not answer the question, say so in a single sentence and suggest what document the user could add.\\n- Keep the whole reply to roughly 3 to 5 sentences.\\n- Do NOT append a \"Sources:\" line - the user interface lists sources separately.\\n- Do NOT use bullet points or headings unless the question asks for a list.\\n\\nContext:\\n${ctx}\\n\\nQuestion: ${msg.query}\\n\\nAnswer:`;\n" +
  "} else {";

const PROMPT_14B_NEW =
  "} else if (cm === '14b') {\n" +
  "  if (isListQuery) { // " +
  MARKER +
  "\n" +
  "    const listPredict = parseInt((env.get('QUERY_NUM_PREDICT_LIST') || '400').toString(), 10) || 400;\n" +
  "    genOpts.num_predict = Math.max(genOpts.num_predict, listPredict);\n" +
  "    ragPrompt = `You are a knowledgeable assistant answering questions for a business user, grounded ONLY in the indexed document snippets below.\\n\\nHow to respond:\\n- The user asked for a list or table. Answer with a clear bulleted list or compact markdown table.\\n- Include every item the context supports, respecting any range or filters named in the question.\\n- For each row, include the facts requested (dates, amounts, ages, etc.) when present in the context.\\n- Stay grounded: do not invent names, dates, or numbers that are not in the context.\\n- If the context is incomplete, list what is available and note what is missing in one short sentence at the end.\\n- Do NOT append a \"Sources:\" line - the user interface lists sources separately.\\n\\nContext:\\n${ctx}\\n\\nQuestion: ${msg.query}\\n\\nAnswer:`;\n" +
  "  } else {\n" +
  "    ragPrompt = `You are a knowledgeable assistant answering questions for a business user, grounded ONLY in the indexed document snippets below.\\n\\nHow to respond:\\n- Lead with the direct answer in plain English, then add one or two short supporting sentences if the context warrants it.\\n- Use light connective phrasing such as \"Based on the data,\" or \"It looks like\" - keep it natural, not formal.\\n- Stay grounded: do not invent figures, dates, or names that are not in the context.\\n- If the context truly does not answer the question, say so in a single sentence and suggest what document the user could add.\\n- Keep the whole reply to roughly 3 to 5 sentences.\\n- Do NOT append a \"Sources:\" line - the user interface lists sources separately.\\n- Do NOT use bullet points or headings unless the question asks for a list.\\n\\nContext:\\n${ctx}\\n\\nQuestion: ${msg.query}\\n\\nAnswer:`;\n" +
  "  }\n" +
  "} else {";

function patchBuildPrompt(func) {
  let next = func;
  let changed = false;

  if (!next.includes(MARKER)) {
    if (!next.includes(BILLING_LINE.trim())) {
      throw new Error("build prompt isBillingTotal anchor not found");
    }
    next = next.replace(BILLING_LINE, LIST_DETECT);
    changed = true;
  } else if (next.includes(LIST_REGEX_OLD)) {
    next = next.replace(LIST_REGEX_OLD, LIST_DETECT);
    changed = true;
  }

  if (next.includes(PROMPT_14B_OLD)) {
    next = next.replace(PROMPT_14B_OLD, PROMPT_14B_NEW);
    changed = true;
  } else if (!next.includes(MARKER + "\n")) {
    throw new Error("14b ragPrompt anchor not found");
  }

  if (!next.includes(MARKER + " ctx")) {
    const ctxOld =
      "const MAX_PER_SOURCE = parseInt((env.get(\"QUERY_MAX_PER_SOURCE\") || \"4\").toString(), 10) || 4;\n" +
      "const MAX_CTX_CHARS = maxCtxChars;";
    const ctxNew =
      "const MAX_PER_SOURCE = parseInt((env.get(\"QUERY_MAX_PER_SOURCE\") || \"4\").toString(), 10) || 4;\n" +
      "if (isListQuery) { maxCtxChars = Math.min(maxCtxChars, 8000); } // " +
      MARKER +
      " ctx\n" +
      "let maxPerSourceLimit = MAX_PER_SOURCE;\n" +
      "if (isListQuery) { maxPerSourceLimit = Math.max(maxPerSourceLimit, 12); } // " +
      MARKER +
      " ctx\n" +
      "const MAX_CTX_CHARS = maxCtxChars;";
    if (!next.includes(ctxOld)) {
      throw new Error("MAX_PER_SOURCE anchor missing");
    }
    next = next.replace(ctxOld, ctxNew);
    next = next.replace("if (c <= MAX_PER_SOURCE) limited.push(r);", "if (c <= maxPerSourceLimit) limited.push(r);");
    changed = true;
  }

  if (next.includes("genOpts.num_predict = Math.max(genOpts.num_predict, listPredict);") &&
      !next.includes(MARKER + " timeout")) {
    next = next.replace(
      "    genOpts.num_predict = Math.max(genOpts.num_predict, listPredict);\n    ragPrompt = ",
      "    genOpts.num_predict = Math.max(genOpts.num_predict, listPredict);\n" +
        "    genOpts.num_ctx = Math.min(genOpts.num_ctx || 8192, 4096);\n" +
        "    msg.requestTimeout = parseInt((env.get('QUERY_TIMEOUT_GENERATE_MS') || '540000').toString(), 10); // " +
        MARKER +
        " timeout\n" +
        "    ragPrompt = "
    );
    changed = true;
  }

  if (!changed) return null;
  return next;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!build) throw new Error("missing fff006buildprompt");

  const patched = patchBuildPrompt(build.func);
  if (!patched) {
    console.log("[patch-flows-query-list-intent] already patched.");
    return;
  }

  build.func = patched;
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-query-list-intent] patched appliance/ragtiny.json");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-query-list-intent] FAILED:", err.message);
  process.exit(1);
}

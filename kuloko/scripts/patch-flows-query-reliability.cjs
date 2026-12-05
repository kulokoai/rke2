#!/usr/bin/env node
/**
 * Query reliability: wire Ollama generate errors to format response, and
 * skip LLM when hybrid retrieval has no sufficiently strong vector match
 * (keyword-only junk hits → instant "No matching documents.").
 *
 * Env (Node-RED, set by deploy.sh):
 *   QUERY_MIN_VECTOR_SCORE  default 0.35 — min cosine score from vector leg
 *
 * Run after patch-flows-query-tuning.cjs (build prompt genOpts must exist).
 * Idempotent via [query-relevance] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[query-relevance]";

const MERGE_FOREACH_OLD =
  "  pts.forEach((p, rank) => {\n" +
  "    const id = p.id;\n" +
  "    if (!scores.has(id)) scores.set(id, { point: p, rrf: 0 });\n" +
  "    scores.get(id).rrf += 1 / (K + rank + 1);\n" +
  "  });";

const MERGE_FOREACH_NEW =
  "  pts.forEach((p, rank) => {\n" +
  "    const id = p.id;\n" +
  "    if (!scores.has(id)) scores.set(id, { point: p, rrf: 0, vecScore: null });\n" +
  "    const entry = scores.get(id);\n" +
  "    entry.rrf += 1 / (K + rank + 1);\n" +
  "    // [query-relevance] track vector-leg cosine score (ignore keyword scores)\n" +
  "    if (i === 0) {\n" +
  "      const vs = Number(p.score);\n" +
  "      if (Number.isFinite(vs)) entry.vecScore = entry.vecScore == null ? vs : Math.max(entry.vecScore, vs);\n" +
  "    }\n" +
  "  });";

const MERGE_MAP_OLD =
  "const merged = [...scores.values()].sort((a, b) => b.rrf - a.rrf).map(x => x.point);";
const MERGE_MAP_NEW =
  "const merged = [...scores.values()].sort((a, b) => b.rrf - a.rrf).map(x => {\n" +
  "  const pt = x.point;\n" +
  "  pt._vecScore = x.vecScore;\n" +
  "  return pt;\n" +
  "});";

const GATE_ANCHOR =
  "if (!isBillingTotal && results.length === 0) {\n" +
  "  if (cmEarly === 'deepseek-coder-v2' && hasInlineContext) {\n" +
  "    node.warn('[query] code: no corpus hits — answering from inline workspace context');\n" +
  "  } else {\n" +
  "    msg.direct_answer = 'No matching documents.';\n" +
  "    return [null, msg];\n" +
  "  }\n" +
  "}\n";

const GATE_BLOCK =
  GATE_ANCHOR +
  "\n" +
  "// [query-relevance] skip LLM when only weak / keyword-only retrieval matched\n" +
  "if (!isBillingTotal && results.length > 0) {\n" +
  "  const minVec = parseFloat((env.get('QUERY_MIN_VECTOR_SCORE') || '0.35').toString()) || 0.35;\n" +
  "  let bestVec = null;\n" +
  "  for (const r of results) {\n" +
  "    const vs = Number(r._vecScore);\n" +
  "    if (Number.isFinite(vs) && (bestVec == null || vs > bestVec)) bestVec = vs;\n" +
  "  }\n" +
  "  if (bestVec == null || bestVec < minVec) {\n" +
  "    node.warn('[query] relevance gate: bestVec=' + (bestVec != null ? bestVec.toFixed(3) : 'none') + ' min=' + minVec + ' hits=' + results.length);\n" +
  "    msg.direct_answer = 'No matching documents.';\n" +
  "    return [null, msg];\n" +
  "  }\n" +
  "}\n";

function patchMerge(func) {
  if (func.includes(MARKER)) return func;
  let out = func;
  if (out.includes(MERGE_FOREACH_OLD)) {
    out = out.replace(MERGE_FOREACH_OLD, MERGE_FOREACH_NEW);
  } else if (!out.includes("vecScore")) {
    throw new Error("merge RRF forEach anchor not found");
  }
  if (out.includes(MERGE_MAP_OLD)) {
    out = out.replace(MERGE_MAP_OLD, MERGE_MAP_NEW);
  } else if (!out.includes("_vecScore")) {
    throw new Error("merge RRF map anchor not found");
  }
  return out;
}

function patchBuildPrompt(func) {
  if (func.includes(MARKER)) return func;
  if (!func.includes(GATE_ANCHOR)) {
    throw new Error("build prompt empty-results anchor not found");
  }
  return func.replace(GATE_ANCHOR, () => GATE_BLOCK);
}

function wireGenerateErrors(flows) {
  const gen = flows.find((n) => n && n.id === "fff007ollamagenerate");
  const formatId = "fff008formatresponse";
  if (!gen) return false;
  gen.senderr = true;
  gen.wires = gen.wires || [[], []];
  if (!gen.wires[1]) gen.wires[1] = [];
  if (!gen.wires[1].includes(formatId)) {
    gen.wires[1].push(formatId);
    return true;
  }
  return false;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);

  const merge = flows.find((n) => n && n.id === "fff005_merge_rrf");
  const build = flows.find((n) => n && n.id === "fff006buildprompt");
  if (!merge || !build) throw new Error("missing fff005_merge_rrf or fff006buildprompt");

  merge.func = patchMerge(merge.func);
  build.func = patchBuildPrompt(build.func);
  wireGenerateErrors(flows);

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-query-reliability] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-query-reliability] patched appliance/ragtiny.json");
  console.log("  - fff005_merge_rrf: vector-leg scores on merged points");
  console.log("  - fff006buildprompt: QUERY_MIN_VECTOR_SCORE relevance gate");
  console.log("  - fff007ollamagenerate: error wire → format response");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-query-reliability] FAILED:", err.message);
  process.exit(1);
}

#!/usr/bin/env node
/**
 * Token telemetry: capture Ollama token counts for query embed, inference
 * generate, and ingest embed batches; report ingest batches to BFF internal API.
 *
 * Categories:
 *   query     — query-time dense embedding (Ollama)
 *   inference — answer generation (Ollama /api/generate)
 *   ingestion — document embed batches (Ollama /api/embed)
 *
 * Idempotent via [token-telemetry] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[token-telemetry]";

const INGEST_BATCH_SNIPPET =
  "\n// [token-telemetry] attach ingest batch token estimate\n" +
  "function ttIngestBatch(densePayload, items) {\n" +
  "  let chars = 0;\n" +
  "  for (const it of (items || [])) chars += ((it.chunk_text || '').toString()).length;\n" +
  "  const ollama = Number((densePayload || {}).prompt_eval_count);\n" +
  "  if (Number.isFinite(ollama) && ollama > 0) {\n" +
  "    return { promptTokens: ollama, completionTokens: 0, totalTokens: ollama, estimated: false, model: (densePayload || {}).model || null, chunkCount: (items || []).length };\n" +
  "  }\n" +
  "  const est = Math.max(1, Math.ceil(chars / 4));\n" +
  "  return { promptTokens: est, completionTokens: 0, totalTokens: est, estimated: true, model: (densePayload || {}).model || null, chunkCount: (items || []).length };\n" +
  "}\n";

const SPARSE_MERGE_TAIL =
  "msg.sparse_embeddings = sparseList;\n" +
  "msg.payload = msg._denseOllamaPayload || {};\n" +
  INGEST_BATCH_SNIPPET +
  "{\n" +
  "  const items = msg._batchItemsMeta || [];\n" +
  "  const batch = ttIngestBatch(msg.payload, items);\n" +
  "  const meta = items[0] || {};\n" +
  "  batch.sourceFile = meta.source_file || msg.source_file || null;\n" +
  "  batch.documentId = meta.document_id || msg.document_id || null;\n" +
  "  msg._ingestTokenBatch = batch;\n" +
  "}\n" +
  "return msg;";

const SPARSE_PREP_BYPASS_OLD = "if (!enabled || !items.length) {\n  return [null, msg];\n}";
const SPARSE_PREP_BYPASS_NEW =
  "if (!enabled || !items.length) {\n" +
  INGEST_BATCH_SNIPPET +
  "  const batch = ttIngestBatch(msg._denseOllamaPayload || msg.payload, items);\n" +
  "  const meta = items[0] || {};\n" +
  "  batch.sourceFile = meta.source_file || msg.source_file || null;\n" +
  "  batch.documentId = meta.document_id || msg.document_id || null;\n" +
  "  msg._ingestTokenBatch = batch;\n" +
  "  return [null, msg];\n" +
  "}";

const QUERY_EMBED_ANCHOR = "msg._denseQueryEmbedding = emb;";
const QUERY_EMBED_INSERT =
  QUERY_EMBED_ANCHOR +
  "\n" +
  "// [token-telemetry] query embedding tokens\n" +
  "{\n" +
  "  const qText = (msg.query || '').toString();\n" +
  "  const ollamaPrompt = Number(p.prompt_eval_count);\n" +
  "  let promptTokens = Number.isFinite(ollamaPrompt) && ollamaPrompt > 0 ? ollamaPrompt : Math.max(1, Math.ceil(qText.length / 4));\n" +
  "  msg._tokenUsage = {\n" +
  "    query: {\n" +
  "      promptTokens,\n" +
  "      completionTokens: 0,\n" +
  "      totalTokens: promptTokens,\n" +
  "      estimated: !(Number.isFinite(ollamaPrompt) && ollamaPrompt > 0)\n" +
  "    }\n" +
  "  };\n" +
  "}";

const FORMAT_PAYLOAD_OLD =
  "msg.payload = {\n" +
  "    answer,\n" +
  "    model: msg.model || \"unknown\",\n" +
  "    sources: Array.isArray(msg.direct_sources) ? msg.direct_sources.map(s => ({ source: s })) : undefined\n" +
  "};";

const FORMAT_PAYLOAD_NEW =
  "// [token-telemetry] merge inference token counts from Ollama generate\n" +
  "let tokenUsage = msg._tokenUsage || {};\n" +
  "if (!msg.error && !msg.direct_answer) {\n" +
  "  const infPrompt = Number(p.prompt_eval_count);\n" +
  "  const infCompletion = Number(p.eval_count);\n" +
  "  if ((Number.isFinite(infPrompt) && infPrompt > 0) || (Number.isFinite(infCompletion) && infCompletion > 0)) {\n" +
  "    tokenUsage.inference = {\n" +
  "      promptTokens: Number.isFinite(infPrompt) ? infPrompt : 0,\n" +
  "      completionTokens: Number.isFinite(infCompletion) ? infCompletion : 0,\n" +
  "      totalTokens: (Number.isFinite(infPrompt) ? infPrompt : 0) + (Number.isFinite(infCompletion) ? infCompletion : 0),\n" +
  "      estimated: false\n" +
  "    };\n" +
  "  }\n" +
  "}\n" +
  "msg.payload = {\n" +
  "    answer,\n" +
  "    model: msg.model || \"unknown\",\n" +
  "    sources: Array.isArray(msg.direct_sources) ? msg.direct_sources.map(s => ({ source: s })) : undefined,\n" +
  "    token_usage: Object.keys(tokenUsage).length ? tokenUsage : undefined\n" +
  "};";

const VERIFY_EMIT_SNIPPET =
  "\n// [token-telemetry] report ingest embed batch tokens to BFF (best-effort)\n" +
  "(function ttEmitIngest(batch) {\n" +
  "  if (!batch || !batch.totalTokens) return;\n" +
  "  const secret = env.get('INGESTION_CALLBACK_SECRET');\n" +
  "  if (!secret) return;\n" +
  "  const bffBase = (env.get('BFF_CALLBACK_URL') || 'http://rag-ui.rag.svc.cluster.local:3000').replace(/\\/$/, '');\n" +
  "  const body = JSON.stringify({\n" +
  "    category: 'ingestion',\n" +
  "    promptTokens: batch.promptTokens || 0,\n" +
  "    completionTokens: batch.completionTokens || 0,\n" +
  "    totalTokens: batch.totalTokens || 0,\n" +
  "    estimated: !!batch.estimated,\n" +
  "    model: batch.model || null,\n" +
  "    resourceType: 'ingest_batch',\n" +
  "    metadata: {\n" +
  "      chunkCount: batch.chunkCount || 0,\n" +
  "      sourceFile: batch.sourceFile || null,\n" +
  "      documentId: batch.documentId || null\n" +
  "    }\n" +
  "  });\n" +
  "  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');\n" +
  "  try {\n" +
  "    const url = new URL(bffBase + '/api/telemetry/tokens/internal');\n" +
  "    const lib = url.protocol === 'https:' ? https : http;\n" +
  "    const req = lib.request({\n" +
  "      method: 'POST',\n" +
  "      hostname: url.hostname,\n" +
  "      port: url.port || (url.protocol === 'https:' ? 443 : 80),\n" +
  "      path: url.pathname,\n" +
  "      headers: {\n" +
  "        'Content-Type': 'application/json',\n" +
  "        'Content-Length': Buffer.byteLength(body),\n" +
  "        'X-Signature': sig\n" +
  "      }\n" +
  "    }, (res) => { res.resume(); });\n" +
  "    req.on('error', () => {});\n" +
  "    req.write(body);\n" +
  "    req.end();\n" +
  "  } catch (e) {}\n" +
  "})(msg._ingestTokenBatch);\n";

const VERIFY_LIBS = [
  { var: "crypto", module: "crypto" },
  { var: "http", module: "http" },
  { var: "https", module: "https" }
];

function patchNode(flows, id, patchFn) {
  const node = flows.find((n) => n.id === id);
  if (!node) {
    console.warn(`  skip: node ${id} not found`);
    return false;
  }
  return patchFn(node);
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  if (
    patchNode(flows, "fff004buildqdrantsearch", (node) => {
      if (node.func.includes(MARKER)) return false;
      if (!node.func.includes(QUERY_EMBED_ANCHOR)) {
        console.warn("  fff004buildqdrantsearch: anchor missing");
        return false;
      }
      node.func = node.func.replace(QUERY_EMBED_ANCHOR, QUERY_EMBED_INSERT);
      return true;
    })
  ) {
    changed++;
    console.log("  - fff004buildqdrantsearch: query embed tokens");
  }

  if (
    patchNode(flows, "fff008formatresponse", (node) => {
      if (node.func.includes(MARKER)) return false;
      if (!node.func.includes(FORMAT_PAYLOAD_OLD)) {
        console.warn("  fff008formatresponse: payload block missing");
        return false;
      }
      node.func = node.func.replace(FORMAT_PAYLOAD_OLD, FORMAT_PAYLOAD_NEW);
      return true;
    })
  ) {
    changed++;
    console.log("  - fff008formatresponse: inference tokens + token_usage");
  }

  for (const id of ["aaa003esparsemerge", "code012esparsemerge"]) {
    if (
      patchNode(flows, id, (node) => {
        if (node.func.includes(MARKER)) return false;
        const oldTail =
          "msg.sparse_embeddings = sparseList;\nmsg.payload = msg._denseOllamaPayload || {};\nreturn msg;";
        if (!node.func.includes(oldTail)) return false;
        node.func = node.func.replace(oldTail, SPARSE_MERGE_TAIL);
        return true;
      })
    ) {
      changed++;
      console.log(`  - ${id}: ingest batch tokens`);
    }
  }

  for (const id of ["aaa003csparseprep", "code012csparseprep"]) {
    if (
      patchNode(flows, id, (node) => {
        if (node.func.includes(MARKER)) return false;
        if (!node.func.includes(SPARSE_PREP_BYPASS_OLD)) return false;
        node.func = node.func.replace(SPARSE_PREP_BYPASS_OLD, SPARSE_PREP_BYPASS_NEW);
        return true;
      })
    ) {
      changed++;
      console.log(`  - ${id}: ingest tokens when sparse disabled`);
    }
  }

  if (
    patchNode(flows, "aaa005bverifyupsert", (node) => {
      if (node.func.includes(MARKER)) return false;
      if (!node.func.trimEnd().endsWith("return msg;")) return false;
      node.func = node.func.replace(/return msg;$/, VERIFY_EMIT_SNIPPET + "return msg;");
      node.libs = VERIFY_LIBS;
      return true;
    })
  ) {
    changed++;
    console.log("  - aaa005bverifyupsert: ingest token callback");
  }

  if (changed === 0) {
    console.log("[patch-flows-token-telemetry] already applied or anchors missing");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`[patch-flows-token-telemetry] OK (${changed} nodes patched)`);
}

main();

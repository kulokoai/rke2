#!/usr/bin/env node
/**
 * BM25 sparse-embed telemetry: track active sparse terms separately from Ollama tokens.
 *
 * Metrics stored in TokenUsageEvent:
 *   bm25_ingestion — ingest batches (reported from Node-RED to BFF)
 *   bm25_query     — query-time sparse embed (via token_usage.bm25_query)
 *
 * totalTokens = active sparse terms (sum of indices.length)
 * promptTokens = number of texts embedded in the batch
 *
 * Idempotent via [bm25-telemetry] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[bm25-telemetry]";

const BM25_HELPER =
  "\n// [bm25-telemetry]\n" +
  "function ttBm25FromSparse(sparsePayload, texts) {\n" +
  "  const embs = (sparsePayload && Array.isArray(sparsePayload.embeddings)) ? sparsePayload.embeddings : [];\n" +
  "  const usage = sparsePayload && sparsePayload.usage;\n" +
  "  if (usage && Number.isFinite(Number(usage.active_terms))) {\n" +
  "    return {\n" +
  "      activeTerms: Number(usage.active_terms),\n" +
  "      textCount: Number(usage.text_count) || embs.length,\n" +
  "      charCount: Number(usage.char_count) || 0,\n" +
  "      model: (sparsePayload && sparsePayload.model) || 'Qdrant/bm25'\n" +
  "    };\n" +
  "  }\n" +
  "  let activeTerms = 0;\n" +
  "  for (const e of embs) {\n" +
  "    if (e && Array.isArray(e.indices)) activeTerms += e.indices.length;\n" +
  "  }\n" +
  "  let chars = 0;\n" +
  "  for (const t of (texts || [])) chars += (t || '').toString().length;\n" +
  "  return {\n" +
  "    activeTerms,\n" +
  "    textCount: embs.length || (texts ? texts.length : 0),\n" +
  "    charCount: chars,\n" +
  "    model: (sparsePayload && sparsePayload.model) || 'Qdrant/bm25'\n" +
  "  };\n" +
  "}\n";

const SPARSE_MERGE_BM25 =
  "msg.sparse_embeddings = sparseList;\n" +
  "const _sparseBody = msg.payload || {};\n" +
  BM25_HELPER +
  "{\n" +
  "  const items = msg._batchItemsMeta || [];\n" +
  "  const bm25 = ttBm25FromSparse(_sparseBody, items.map((it) => (it.chunk_text || '').toString()));\n" +
  "  const meta = items[0] || {};\n" +
  "  bm25.sourceFile = meta.source_file || msg.source_file || null;\n" +
  "  bm25.documentId = meta.document_id || msg.document_id || null;\n" +
  "  msg._bm25IngestBatch = bm25;\n" +
  "}\n" +
  "msg.payload = msg._denseOllamaPayload || {};";

const VERIFY_BM25_EMIT =
  "\n// [bm25-telemetry] report ingest BM25 batch to BFF (best-effort)\n" +
  "(function ttEmitBm25(batch) {\n" +
  "  if (!batch || !batch.activeTerms) return;\n" +
  "  const secret = env.get('INGESTION_CALLBACK_SECRET');\n" +
  "  if (!secret) return;\n" +
  "  const bffBase = (env.get('BFF_CALLBACK_URL') || 'http://rag-ui.rag.svc.cluster.local:3000').replace(/\\/$/, '');\n" +
  "  const body = JSON.stringify({\n" +
  "    category: 'bm25_ingestion',\n" +
  "    promptTokens: batch.textCount || 0,\n" +
  "    completionTokens: 0,\n" +
  "    totalTokens: batch.activeTerms || 0,\n" +
  "    estimated: false,\n" +
  "    model: batch.model || 'Qdrant/bm25',\n" +
  "    resourceType: 'ingest_batch',\n" +
  "    metadata: {\n" +
  "      metric: 'active_terms',\n" +
  "      charCount: batch.charCount || 0,\n" +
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
  "})(msg._bm25IngestBatch);\n";

const HYBRID_QUERY_ANCHOR =
  "  if (list[0] && Array.isArray(list[0].indices)) sp = list[0];\n" +
  "}\n" +
  "const opts = msg.query_opts || {};";

const HYBRID_QUERY_BM25 =
  "  if (list[0] && Array.isArray(list[0].indices)) sp = list[0];\n" +
  BM25_HELPER +
  "  const bm25 = ttBm25FromSparse(body, [(msg.query || '').toString()]);\n" +
  "  msg._tokenUsage = msg._tokenUsage || {};\n" +
  "  msg._tokenUsage.bm25_query = {\n" +
  "    promptTokens: bm25.textCount,\n" +
  "    completionTokens: 0,\n" +
  "    totalTokens: bm25.activeTerms,\n" +
  "    estimated: false\n" +
  "  };\n" +
  "}\n" +
  "const opts = msg.query_opts || {};";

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

  for (const id of ["aaa003esparsemerge", "code012esparsemerge"]) {
    if (
      patchNode(flows, id, (node) => {
        if (node.func.includes(MARKER)) return false;
        const old =
          "msg.sparse_embeddings = sparseList;\nmsg.payload = msg._denseOllamaPayload || {};";
        if (!node.func.includes(old)) return false;
        node.func = node.func.replace(old, SPARSE_MERGE_BM25);
        return true;
      })
    ) {
      changed++;
      console.log(`  - ${id}: bm25 ingest batch metrics`);
    }
  }

  if (
    patchNode(flows, "aaa005bverifyupsert", (node) => {
      if (node.func.includes(MARKER)) return false;
      if (!node.func.includes("})(msg._ingestTokenBatch);")) return false;
      node.func = node.func.replace(
        "})(msg._ingestTokenBatch);\nreturn msg;",
        "})(msg._ingestTokenBatch);" + VERIFY_BM25_EMIT + "return msg;"
      );
      return true;
    })
  ) {
    changed++;
    console.log("  - aaa005bverifyupsert: bm25 ingest callback");
  }

  if (
    patchNode(flows, "fff004cbuildhybridquery", (node) => {
      if (node.func.includes(MARKER)) return false;
      if (!node.func.includes(HYBRID_QUERY_ANCHOR)) return false;
      node.func = node.func.replace(HYBRID_QUERY_ANCHOR, HYBRID_QUERY_BM25);
      return true;
    })
  ) {
    changed++;
    console.log("  - fff004cbuildhybridquery: bm25 query metrics");
  }

  if (changed === 0) {
    console.log("[patch-flows-bm25-telemetry] already applied or anchors missing");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`[patch-flows-bm25-telemetry] OK (${changed} nodes patched)`);
}

main();

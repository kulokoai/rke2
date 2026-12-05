#!/usr/bin/env node
/**
 * Emit ingest token metrics immediately after Ollama/BM25 embed batches complete,
 * instead of only at Qdrant upsert verify (msg custom fields can be lost on HTTP hops).
 * Removes duplicate emit from verify upsert. Idempotent via [token-emit-on-embed].
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[token-emit-on-embed]";

const EMIT_HELPERS =
  "\n// [token-emit-on-embed] post token metrics to BFF immediately after embed\n" +
  "function ttPostTokenEvent(payload) {\n" +
  "  if (!payload || !payload.totalTokens) return;\n" +
  "  const secret = env.get('INGESTION_CALLBACK_SECRET');\n" +
  "  if (!secret) { node.warn('[token-telemetry] INGESTION_CALLBACK_SECRET not set; token emit skipped'); return; }\n" +
  "  const bffBase = (env.get('BFF_CALLBACK_URL') || 'http://rag-ui.rag.svc.cluster.local:3000').replace(/\\/$/, '');\n" +
  "  const body = JSON.stringify(payload);\n" +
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
  "    }, (res) => {\n" +
  "      if (res.statusCode !== 204) {\n" +
  "        node.warn('[token-telemetry] BFF returned HTTP ' + res.statusCode + ' for ' + payload.category);\n" +
  "      }\n" +
  "      res.resume();\n" +
  "    });\n" +
  "    req.on('error', (err) => { node.warn('[token-telemetry] BFF post failed: ' + (err && err.message ? err.message : err)); });\n" +
  "    req.write(body);\n" +
  "    req.end();\n" +
  "  } catch (e) { node.warn('[token-telemetry] BFF post error: ' + (e && e.message ? e.message : e)); }\n" +
  "}\n" +
  "function ttEmitIngestToken(batch) {\n" +
  "  if (!batch || !batch.totalTokens) return;\n" +
  "  ttPostTokenEvent({\n" +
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
  "}\n" +
  "function ttEmitBm25Token(batch) {\n" +
  "  if (!batch || !batch.activeTerms) return;\n" +
  "  ttPostTokenEvent({\n" +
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
  "}\n";

const MERGE_EMIT_ANCHOR = "  msg._ingestTokenBatch = batch;\n}\nreturn msg;";
const MERGE_EMIT_REPLACEMENT =
  "  msg._ingestTokenBatch = batch;\n" +
  "  ttEmitIngestToken(batch);\n" +
  "  ttEmitBm25Token(msg._bm25IngestBatch);\n" +
  "}\nreturn msg;";

const BYPASS_EMIT_ANCHOR = "  msg._ingestTokenBatch = batch;\n  return [null, msg];";
const BYPASS_EMIT_REPLACEMENT =
  "  msg._ingestTokenBatch = batch;\n" +
  "  ttEmitIngestToken(batch);\n" +
  "  return [null, msg];";

const VERIFY_EMIT_BLOCK =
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
  "})(msg._ingestTokenBatch);\n" +
  "// [bm25-telemetry] report ingest BM25 batch to BFF (best-effort)\n" +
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

const EMIT_LIBS = [
  { var: "crypto", module: "crypto" },
  { var: "http", module: "http" },
  { var: "https", module: "https" }
];

function ensureLibs(node) {
  node.libs = EMIT_LIBS;
}

function patchNode(flows, id, patchFn) {
  const node = flows.find((n) => n.id === id);
  if (!node) {
    console.warn(`  skip: node ${id} not found`);
    return false;
  }
  return patchFn(node);
}

function prependHelpers(func) {
  if (func.includes(MARKER)) return func;
  return EMIT_HELPERS + func;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const id of ["aaa003esparsemerge", "code012esparsemerge"]) {
    if (
      patchNode(flows, id, (node) => {
        if (node.func.includes(MARKER)) return false;
        if (!node.func.includes(MERGE_EMIT_ANCHOR)) return false;
        node.func = prependHelpers(node.func.replace(MERGE_EMIT_ANCHOR, MERGE_EMIT_REPLACEMENT));
        ensureLibs(node);
        return true;
      })
    ) {
      changed++;
      console.log(`  - ${id}: emit tokens on embed`);
    }
  }

  for (const id of ["aaa003csparseprep", "code012csparseprep"]) {
    if (
      patchNode(flows, id, (node) => {
        if (node.func.includes(MARKER)) return false;
        if (!node.func.includes(BYPASS_EMIT_ANCHOR)) return false;
        node.func = prependHelpers(node.func.replace(BYPASS_EMIT_ANCHOR, BYPASS_EMIT_REPLACEMENT));
        ensureLibs(node);
        return true;
      })
    ) {
      changed++;
      console.log(`  - ${id}: emit tokens on embed (sparse off path)`);
    }
  }

  if (
    patchNode(flows, "aaa005bverifyupsert", (node) => {
      if (node.func.includes(MARKER)) return false;
      if (!node.func.includes("// [token-telemetry] report ingest embed batch")) return false;
      node.func = node.func.replace(VERIFY_EMIT_BLOCK, "\n// [token-emit-on-embed] ingest tokens emitted after embed batch\n");
      return true;
    })
  ) {
    changed++;
    console.log("  - aaa005bverifyupsert: removed late token emit");
  }

  if (changed === 0) {
    console.log("[patch-flows-token-emit-on-embed] already applied or anchors missing");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`[patch-flows-token-emit-on-embed] OK (${changed} nodes patched)`);
}

main();

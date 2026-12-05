#!/usr/bin/env node
/**
 * Phase 4 ingest-latency fixes in appliance/ragtiny.json — trim per-file HTTP
 * chatter between Node-RED and the BFF.
 *
 * 1. [p4-token-batch] Token telemetry used to POST to the BFF TWICE per embed
 *    batch (dense 'ingestion' + 'bm25_ingestion') — hundreds of HTTP round
 *    trips for a split PDF, each one a chance to log ETIMEDOUT noise. The
 *    shared ttEmitIngestToken/ttEmitBm25Token helpers (present in 4 nodes:
 *    sparse prep/merge for the ingest and code lanes) now ACCUMULATE per-file
 *    totals into flow context. cb_emit flushes ONE aggregated
 *    {events:[ingestion, bm25_ingestion]} POST per file when its terminal
 *    callback passes through (cb_set_indexed / cb_set_failed tag the message
 *    with _ttFlushKey). The BFF route already accepts the batched shape.
 *    Never-flushed leftovers (crash mid-file) are pruned after 30 min —
 *    telemetry is best-effort by design.
 *
 * 2. [p4-cb-coalesce] Stage callbacks: every file emits queued / extracting /
 *    embedding / indexed, and each split page re-emits parent-level stages —
 *    a 400-page PDF produces ~1600 signed callback POSTs. cb_emit now
 *    suppresses duplicate NON-TERMINAL stages for the same document within
 *    INGEST_CB_COALESCE_MS (default 10s, 0 disables). Terminal stages
 *    (indexed / failed / rejected) always send, and the token flush above
 *    runs before the gate so suppressed messages still flush.
 *
 * 3. [p4-emit-regex-fix] Latent bug: cb_emit's trailing-slash strip was
 *    over-escaped (`replace(/\\/$/, '')`), which is a SyntaxError in the whole
 *    function body — Node-RED would fail to load the node and every ingestion
 *    callback would be dropped. Fixed to `replace(/\/$/, '')` (the form the
 *    token-telemetry nodes already use).
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// ---- Edit 1: shared tt emit helpers -> per-file accumulators ----------------
// This exact block appears in aaa003csparseprep, aaa003esparsemerge,
// code012csparseprep, code012esparsemerge.

const OLD_TT_EMITTERS =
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
  "}";

const NEW_TT_EMITTERS =
  "// [p4-token-batch] accumulate per-file token totals in flow context instead\n" +
  "// of POSTing to the BFF on every embed batch. cb_emit flushes one aggregated\n" +
  "// event pair per file when the indexed/failed callback passes through.\n" +
  "function ttAggEntry(map, key, batch) {\n" +
  "  if (!map[key]) {\n" +
  "    map[key] = {\n" +
  "      prompt: 0, total: 0, chunks: 0, batches: 0, estimated: false, model: null,\n" +
  "      bm25Terms: 0, bm25Texts: 0, bm25Chars: 0, bm25Model: null,\n" +
  "      sourceFile: (batch && batch.sourceFile) || null,\n" +
  "      documentId: (batch && batch.documentId) || null,\n" +
  "      lastAt: 0\n" +
  "    };\n" +
  "  }\n" +
  "  return map[key];\n" +
  "}\n" +
  "function ttEmitIngestToken(batch) {\n" +
  "  if (!batch || !batch.totalTokens) return;\n" +
  "  const key = (batch.documentId || batch.sourceFile || 'unknown').toString();\n" +
  "  const map = flow.get('ingestTokAggMap') || {};\n" +
  "  const agg = ttAggEntry(map, key, batch);\n" +
  "  agg.prompt += batch.promptTokens || 0;\n" +
  "  agg.total += batch.totalTokens || 0;\n" +
  "  agg.chunks += batch.chunkCount || 0;\n" +
  "  agg.batches += 1;\n" +
  "  agg.estimated = agg.estimated || !!batch.estimated;\n" +
  "  if (batch.model) agg.model = batch.model;\n" +
  "  agg.lastAt = Date.now();\n" +
  "  flow.set('ingestTokAggMap', map);\n" +
  "}\n" +
  "function ttEmitBm25Token(batch) {\n" +
  "  if (!batch || !batch.activeTerms) return;\n" +
  "  const key = (batch.documentId || batch.sourceFile || 'unknown').toString();\n" +
  "  const map = flow.get('ingestTokAggMap') || {};\n" +
  "  const agg = ttAggEntry(map, key, batch);\n" +
  "  agg.bm25Terms += batch.activeTerms || 0;\n" +
  "  agg.bm25Texts += batch.textCount || 0;\n" +
  "  agg.bm25Chars += batch.charCount || 0;\n" +
  "  if (batch.model) agg.bm25Model = batch.model;\n" +
  "  agg.lastAt = Date.now();\n" +
  "  flow.set('ingestTokAggMap', map);\n" +
  "}";

// ---- Edit 2: cb_set_indexed / cb_set_failed — tag flush key ------------------

const OLD_CB_TAIL =
  "// [document-tracking] pass SQLite document id when available\n" +
  "{\n" +
  "  const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
  "  const docId = callbackDocumentId(msg, fileName);\n" +
  "  if (docId) msg.callback.documentId = docId;\n" +
  "}\n" +
  "return msg;";

const NEW_CB_TAIL =
  "// [document-tracking] pass SQLite document id when available\n" +
  "{\n" +
  "  const fileName = msg.filename ? msg.filename.split('/').pop() : (msg.uploadedName || msg.source_file || null);\n" +
  "  const docId = callbackDocumentId(msg, fileName);\n" +
  "  if (docId) msg.callback.documentId = docId;\n" +
  "  // [p4-token-batch] this file finished (indexed or failed): tell cb_emit to\n" +
  "  // flush its accumulated token telemetry (key matches the tt accumulators).\n" +
  "  msg._ttFlushKey = (docId || fileName || null);\n" +
  "}\n" +
  "return msg;";

// ---- Edit 3: cb_emit — token flush + non-terminal stage coalescing -----------

const OLD_EMIT_HEAD =
  "const cb = msg.callback || {};\n" +
  "if (!cb.stage || !cb.displayName) { node.warn('cb_emit: missing stage or displayName'); return null; }";

const NEW_EMIT_HEAD =
  "const cb = msg.callback || {};\n" +
  "if (!cb.stage || !cb.displayName) { node.warn('cb_emit: missing stage or displayName'); return null; }\n" +
  "\n" +
  "// [p4-token-batch] flush this file's accumulated token telemetry as ONE\n" +
  "// batched POST (the per-embed-batch posts were replaced by accumulators).\n" +
  "// Runs before the coalescing gate so suppressed callbacks still flush.\n" +
  "function ttFlushPost(payload) {\n" +
  "  const body2 = JSON.stringify(payload);\n" +
  "  const sig2 = 'sha256=' + crypto.createHmac('sha256', secret).update(body2, 'utf8').digest('hex');\n" +
  "  try {\n" +
  "    const url2 = new URL(bffBase + '/api/telemetry/tokens/internal');\n" +
  "    const lib2 = url2.protocol === 'https:' ? https : http;\n" +
  "    const req2 = lib2.request({\n" +
  "      method: 'POST',\n" +
  "      hostname: url2.hostname,\n" +
  "      port: url2.port || (url2.protocol === 'https:' ? 443 : 80),\n" +
  "      path: url2.pathname,\n" +
  "      headers: {\n" +
  "        'Content-Type': 'application/json',\n" +
  "        'Content-Length': Buffer.byteLength(body2),\n" +
  "        'X-Signature': sig2\n" +
  "      }\n" +
  "    }, (res2) => {\n" +
  "      if (res2.statusCode !== 204) node.warn('[token-telemetry] batched flush returned HTTP ' + res2.statusCode);\n" +
  "      res2.resume();\n" +
  "    });\n" +
  "    req2.on('error', (err2) => node.warn('[token-telemetry] batched flush failed: ' + (err2 && err2.message ? err2.message : err2)));\n" +
  "    req2.setTimeout(5000, () => { req2.destroy(new Error('timeout after 5000ms')); });\n" +
  "    req2.write(body2);\n" +
  "    req2.end();\n" +
  "  } catch (e2) { node.warn('[token-telemetry] batched flush error: ' + (e2 && e2.message ? e2.message : e2)); }\n" +
  "}\n" +
  "if (msg._ttFlushKey) {\n" +
  "  const aggMap = flow.get('ingestTokAggMap') || {};\n" +
  "  const agg = aggMap[msg._ttFlushKey];\n" +
  "  if (agg) {\n" +
  "    delete aggMap[msg._ttFlushKey];\n" +
  "    const nowTs0 = Date.now();\n" +
  "    for (const staleKey of Object.keys(aggMap)) {\n" +
  "      const e = aggMap[staleKey];\n" +
  "      if (e && e.lastAt && nowTs0 - e.lastAt > 1800000) delete aggMap[staleKey];\n" +
  "    }\n" +
  "    flow.set('ingestTokAggMap', aggMap);\n" +
  "    const events = [];\n" +
  "    if (agg.total > 0) {\n" +
  "      events.push({\n" +
  "        category: 'ingestion',\n" +
  "        promptTokens: agg.prompt || 0,\n" +
  "        completionTokens: 0,\n" +
  "        totalTokens: agg.total || 0,\n" +
  "        estimated: !!agg.estimated,\n" +
  "        model: agg.model || null,\n" +
  "        resourceType: 'ingest_file',\n" +
  "        metadata: { chunkCount: agg.chunks || 0, batchCount: agg.batches || 0, sourceFile: agg.sourceFile || null, documentId: agg.documentId || null }\n" +
  "      });\n" +
  "    }\n" +
  "    if (agg.bm25Terms > 0) {\n" +
  "      events.push({\n" +
  "        category: 'bm25_ingestion',\n" +
  "        promptTokens: agg.bm25Texts || 0,\n" +
  "        completionTokens: 0,\n" +
  "        totalTokens: agg.bm25Terms || 0,\n" +
  "        estimated: false,\n" +
  "        model: agg.bm25Model || 'Qdrant/bm25',\n" +
  "        resourceType: 'ingest_file',\n" +
  "        metadata: { metric: 'active_terms', charCount: agg.bm25Chars || 0, sourceFile: agg.sourceFile || null, documentId: agg.documentId || null }\n" +
  "      });\n" +
  "    }\n" +
  "    if (events.length) ttFlushPost({ events: events });\n" +
  "  }\n" +
  "}\n" +
  "\n" +
  "// [p4-cb-coalesce] suppress duplicate non-terminal stage callbacks for the\n" +
  "// same document within a short window; split-page children re-emit the same\n" +
  "// parent-level stage dozens of times with no state change on the BFF side.\n" +
  "const coalesceMs = parseInt((env.get('INGEST_CB_COALESCE_MS') || '10000').toString(), 10);\n" +
  "const isTerminalStage = cb.stage === 'indexed' || cb.stage === 'failed' || cb.stage === 'rejected';\n" +
  "if (!isTerminalStage && Number.isFinite(coalesceMs) && coalesceMs > 0) {\n" +
  "  const cbKey = ((cb.documentId || cb.displayName) + '|' + cb.stage).toString();\n" +
  "  const seen = flow.get('ingestCbLastEmit') || {};\n" +
  "  const nowTs = Date.now();\n" +
  "  if (seen[cbKey] && nowTs - seen[cbKey] < coalesceMs) {\n" +
  "    node.status({ fill: 'grey', shape: 'ring', text: 'coalesced ' + cb.stage });\n" +
  "    return null;\n" +
  "  }\n" +
  "  seen[cbKey] = nowTs;\n" +
  "  if (Object.keys(seen).length > 500) {\n" +
  "    for (const oldKey of Object.keys(seen)) {\n" +
  "      if (nowTs - seen[oldKey] > 600000) delete seen[oldKey];\n" +
  "    }\n" +
  "  }\n" +
  "  flow.set('ingestCbLastEmit', seen);\n" +
  "}";

// ---- driver ------------------------------------------------------------------

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function replaceOnce(node, oldStr, newStr, label, results) {
  const occ = node.func.split(oldStr).length - 1;
  if (occ !== 1) {
    results.push({ label, status: occ === 0 ? "anchor-missing" : `ambiguous(${occ})` });
    return;
  }
  node.func = node.func.split(oldStr).join(newStr);
  results.push({ label, status: "patched" });
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const ttNodeIds = ["aaa003csparseprep", "aaa003esparsemerge", "code012csparseprep", "code012esparsemerge"];
  const ttNodes = ttNodeIds.map((id) => flows.find((n) => n && n.id === id));
  const cbIndexed = flows.find((n) => n && n.id === "cb_set_indexed");
  const cbFailed = flows.find((n) => n && n.id === "cb_set_failed");
  const cbEmit = flows.find((n) => n && n.id === "cb_emit");
  if (ttNodes.some((n) => !n) || !cbIndexed || !cbFailed || !cbEmit) {
    console.error("ERROR: one of the tt/cb nodes was not found.");
    process.exit(2);
  }

  // Edit 4 (checked before the idempotency early-return): fix the
  // over-escaped trailing-slash regex in cb_emit (SyntaxError in the node).
  const BAD_REGEX = "replace(/\\\\/$/, '')";
  const GOOD_REGEX = "replace(/\\/$/, '')";
  const needsRegexFix = cbEmit.func.includes(BAD_REGEX);

  if (
    !needsRegexFix &&
    ttNodes.every((n) => n.func.includes("[p4-token-batch]")) &&
    cbIndexed.func.includes("[p4-token-batch]") &&
    cbFailed.func.includes("[p4-token-batch]") &&
    cbEmit.func.includes("[p4-cb-coalesce]")
  ) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  const results = [];
  if (needsRegexFix) {
    cbEmit.func = cbEmit.func.split(BAD_REGEX).join(GOOD_REGEX);
    results.push({ label: "cb_emit: fix over-escaped bffBase regex", status: "patched" });
  }

  for (let i = 0; i < ttNodes.length; i++) {
    const n = ttNodes[i];
    if (!n.func.includes("[p4-token-batch]")) {
      replaceOnce(n, OLD_TT_EMITTERS, NEW_TT_EMITTERS, `${ttNodeIds[i]}: tt emit -> accumulate`, results);
    }
  }
  if (!cbIndexed.func.includes("[p4-token-batch]")) {
    replaceOnce(cbIndexed, OLD_CB_TAIL, NEW_CB_TAIL, "cb_set_indexed: tag _ttFlushKey", results);
  }
  if (!cbFailed.func.includes("[p4-token-batch]")) {
    replaceOnce(cbFailed, OLD_CB_TAIL, NEW_CB_TAIL, "cb_set_failed: tag _ttFlushKey", results);
  }
  if (!cbEmit.func.includes("[p4-cb-coalesce]")) {
    replaceOnce(cbEmit, OLD_EMIT_HEAD, NEW_EMIT_HEAD, "cb_emit: token flush + stage coalescing", results);
  }

  const bad = results.filter((r) => r.status !== "patched");
  if (bad.length) {
    console.error("ERROR: aborting without writing. Problem anchors:");
    for (const r of bad) console.error(`  - ${r.label}: ${r.status}`);
    process.exit(3);
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  for (const r of results) console.log(`  ${r.status.padEnd(8)} ${r.label}`);
  console.log("Done. Phase 4 callback/telemetry batching applied.");
}

main();

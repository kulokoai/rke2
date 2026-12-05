#!/usr/bin/env node
/**
 * Dense (Ollama) + sparse (BM25 CPU sidecar) hybrid search via Qdrant /points/query fusion.
 *
 * - Ingest: Ollama dense embed → sparse-embed BM25 → upsert with sparse_vectors.sparse
 * - Query: dense + sparse query embeds → single Qdrant RRF fusion query
 *
 * Env (Node-RED):
 *   HYBRID_SPARSE_ENABLED       default 1 — set 0 to fall back to legacy dual dense search
 *   SPARSE_EMBED_URL            default http://sparse-embed.rag.svc.cluster.local:8080
 *   HYBRID_DENSE_RRF_WEIGHT     default 1
 *   HYBRID_SPARSE_RRF_WEIGHT    default 0.5
 *
 * Run after patch-flows-ingest-integrity.cjs and patch-flows-keyword-retrieval.cjs.
 * Idempotent via [hybrid-sparse] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const TAB = "46cb20a269d8ac49";
const MARKER = "[hybrid-sparse]";

const SPARSE_PREP_INGEST =
  "delete msg.headers;\n" +
  "const enabled = (env.get('HYBRID_SPARSE_ENABLED') || '1').toString() !== '0';\n" +
  "msg._denseOllamaPayload = msg.payload;\n" +
  "const items = msg._batchItemsMeta || [];\n" +
  "if (!enabled || !items.length) {\n" +
  "  return [null, msg];\n" +
  "}\n" +
  "const base = (env.get('SPARSE_EMBED_URL') || 'http://sparse-embed.rag.svc.cluster.local:8080').replace(/\\/$/, '');\n" +
  "msg.method = 'POST';\n" +
  "msg.url = base + '/v1/embed';\n" +
  "msg.headers = { 'Content-Type': 'application/json' };\n" +
  "msg.payload = { input: items.map((it) => (it.chunk_text || '').toString()) };\n" +
  "return [msg, null];";

const SPARSE_MERGE_INGEST =
  "delete msg.headers;\n" +
  "let sparseList = [];\n" +
  "if (msg.error) {\n" +
  "  node.warn('[hybrid-sparse] ingest sparse embed failed: ' + (msg.error.message || msg.error));\n" +
  "} else {\n" +
  "  const body = msg.payload || {};\n" +
  "  if (Array.isArray(body.embeddings)) sparseList = body.embeddings;\n" +
  "}\n" +
  "msg.sparse_embeddings = sparseList;\n" +
  "msg.payload = msg._denseOllamaPayload || {};\n" +
  "return msg;";

const BUILD_QDRANT_SPARSE_SNIPPET =
  "  points.push({\n" +
  "    id: uid,\n" +
  "    vector: emb,\n" +
  "    sparse_vectors: {\n" +
  "      sparse: (() => {\n" +
  "        const sp = (msg.sparse_embeddings || [])[i];\n" +
  "        if (sp && Array.isArray(sp.indices) && Array.isArray(sp.values)) return { indices: sp.indices, values: sp.values };\n" +
  "        return { indices: [], values: [] };\n" +
  "      })()\n" +
  "    },\n" +
  "    payload: {\n" +
  "      text: meta.chunk_text,\n" +
  "      source: src,\n" +
  "      chunk_index: idx,\n" +
  "      chunk_type: meta.chunk_type || \"fragment\"\n" +
  "    }\n" +
  "  });";

const BUILD_QDRANT_OLD_PUSH =
  "  points.push({\n" +
  "    id: uid,\n" +
  "    vector: emb,\n" +
  "    payload: {\n" +
  "      text: meta.chunk_text,\n" +
  "      source: src,\n" +
  "      chunk_index: idx,\n" +
  "      chunk_type: meta.chunk_type || \"fragment\"\n" +
  "    }\n" +
  "  });";

const FFF004_HYBRID =
  "delete msg.headers;\n" +
  "if (msg.streamMode && msg.res && msg.res._res) {\n" +
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'embedded',ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
  "}\n" +
  "const p = msg.payload || {};\n" +
  "const emb = p.embedding || p.embeddings;\n" +
  "if (!emb || !Array.isArray(emb)) {\n" +
  "    const errMsg = 'Embedding failed: Ollama did not return a vector. Check nomic-embed-text is pulled and Ollama is reachable.';\n" +
  "    node.error(errMsg + ' payload=' + JSON.stringify(p).slice(0, 200));\n" +
  "    msg.direct_answer = errMsg;\n" +
  "    return [null, null, msg];\n" +
  "}\n" +
  "msg._denseQueryEmbedding = emb;\n" +
  "const opts = msg.query_opts || {};\n" +
  "msg.qdrant_collection = (opts.vector_store === 'code') ? 'rag-code' : 'rag-docs';\n" +
  "const q = (msg.query || \"\").toString().toLowerCase();\n" +
  "const isBillingTotal = /(how much|total|sum|overall|combined|grand total)/.test(q) && /(bill|billed|billing|invoice|amount|due)/.test(q);\n" +
  "const parsedTopK = Number.parseInt((env.get(\"QDRANT_TOP_K\") || \"30\").toString(), 10);\n" +
  "const envTopK = Number.isFinite(parsedTopK) && parsedTopK > 0 ? parsedTopK : 30;\n" +
  "const reqTopK = Number.isFinite(opts.top_k) && opts.top_k > 0 ? opts.top_k : null;\n" +
  "const topK = reqTopK || envTopK;\n" +
  "if (isBillingTotal) {\n" +
  "  const broadLimit = Math.min(Math.max(topK * 200, 30000), 200000);\n" +
  "  msg.qdrant_mode = \"scroll\";\n" +
  "  msg.payload = { limit: broadLimit, with_payload: true, with_vector: false };\n" +
  "  return [msg, null, null];\n" +
  "}\n" +
  "const hybridOn = (env.get('HYBRID_SPARSE_ENABLED') || '1').toString() !== '0';\n" +
  "if (!hybridOn) {\n" +
  "  msg.qdrant_mode = 'search';\n" +
  "  msg.payload = { vector: emb, limit: topK, with_payload: true };\n" +
  "  return [msg, null, null];\n" +
  "}\n" +
  "const base = (env.get('SPARSE_EMBED_URL') || 'http://sparse-embed.rag.svc.cluster.local:8080').replace(/\\/$/, '');\n" +
  "msg.method = 'POST';\n" +
  "msg.url = base + '/v1/embed';\n" +
  "msg.headers = { 'Content-Type': 'application/json' };\n" +
  "msg.payload = { input: [(msg.query || '').toString()] };\n" +
  "return [null, msg, null];";

const FFF004C_BUILD_HYBRID =
  "delete msg.headers;\n" +
  "const dense = msg._denseQueryEmbedding;\n" +
  "if (!dense || !Array.isArray(dense)) {\n" +
  "  msg.direct_answer = 'Dense query embedding missing.';\n" +
  "  return [null, msg];\n" +
  "}\n" +
  "let sp = { indices: [], values: [] };\n" +
  "if (msg.error) {\n" +
  "  node.warn('[hybrid-sparse] query sparse embed failed: ' + (msg.error.message || msg.error));\n" +
  "} else {\n" +
  "  const body = msg.payload || {};\n" +
  "  const list = Array.isArray(body.embeddings) ? body.embeddings : [];\n" +
  "  if (list[0] && Array.isArray(list[0].indices)) sp = list[0];\n" +
  "}\n" +
  "const opts = msg.query_opts || {};\n" +
  "const collection = msg.qdrant_collection || ((opts.vector_store === 'code') ? 'rag-code' : 'rag-docs');\n" +
  "const parsedTopK = Number.parseInt((env.get('QDRANT_TOP_K') || '30').toString(), 10);\n" +
  "const envTopK = Number.isFinite(parsedTopK) && parsedTopK > 0 ? parsedTopK : 30;\n" +
  "const reqTopK = Number.isFinite(opts.top_k) && opts.top_k > 0 ? opts.top_k : null;\n" +
  "const topK = reqTopK || envTopK;\n" +
  "msg.qdrant_collection = collection;\n" +
  "msg.qdrant_mode = 'query';\n" +
  "msg._hybridSparseQuery = true;\n" +
  "msg.method = 'POST';\n" +
  "msg.url = 'http://qdrant:6333/collections/' + collection + '/points/query';\n" +
  "msg.payload = {\n" +
  "  prefetch: [\n" +
  "    { query: { indices: sp.indices, values: sp.values }, using: 'sparse', limit: topK },\n" +
  "    { query: dense, limit: topK }\n" +
  "  ],\n" +
  "  query: { rrf: {} },\n" +
  "  limit: topK,\n" +
  "  with_payload: true\n" +
  "};\n" +
  "return [msg, null];";

const FFF005_PARSE_HYBRID =
  "delete msg.headers;\n" +
  "if (msg.error) {\n" +
  "  node.error('[hybrid-sparse] qdrant query failed: ' + (msg.error.message || msg.error));\n" +
  "  msg.payload = { result: [] };\n" +
  "  msg._hybridSparseQuery = true;\n" +
  "  return msg;\n" +
  "}\n" +
  "const raw = msg.payload && msg.payload.result;\n" +
  "const pts = (raw && Array.isArray(raw.points)) ? raw.points : [];\n" +
  "msg.payload = { result: pts };\n" +
  "msg._hybridSparseQuery = true;\n" +
  "if (msg.streamMode && msg.res && msg.res._res) {\n" +
  "  try { msg.res._res.write('data: ' + JSON.stringify({type:'stage',name:'retrieved',count:pts.length,ts:Date.now()}) + '\\n\\n'); } catch(e) {}\n" +
  "}\n" +
  "return msg;";

const GATE_SKIP_ANCHOR =
  "// [query-relevance] skip LLM when only weak / keyword-only retrieval matched\n" +
  "if (!isBillingTotal && results.length > 0) {";
const GATE_SKIP_REPLACEMENT =
  "// [query-relevance] skip LLM when only weak / keyword-only retrieval matched\n" +
  "// [hybrid-sparse] skip vector-only gate when Qdrant RRF fusion returned hits\n" +
  "if (!msg._hybridSparseQuery && !isBillingTotal && results.length > 0) {";

const COLLECTION_BODY =
  "msg.payload = {\n" +
  "  vectors: { size: 768, distance: \"Cosine\" },\n" +
  "  sparse_vectors: { sparse: { modifier: \"idf\" } }\n" +
  "};\n" +
  "return msg;";

function makeHttpNode(id, name, x, y, wires) {
  return {
    id,
    type: "http request",
    z: TAB,
    name,
    method: "use",
    ret: "obj",
    paytoqs: "ignore",
    url: "",
    tls: "",
    persist: false,
    proxy: "",
    insecureHTTPParser: false,
    authType: "",
    senderr: true,
    headers: [],
    x,
    y,
    wires,
    timeout: 120000
  };
}

function makeFuncNode(id, name, func, x, y, wires, outputs = 1) {
  return {
    id,
    type: "function",
    z: TAB,
    name,
    func,
    outputs,
    timeout: 0,
    noerr: 0,
    initialize: "",
    finalize: "",
    libs: [],
    x,
    y,
    wires
  };
}

function rewire(node, outIdx, targets) {
  if (!node) return false;
  node.wires = node.wires || [];
  while (node.wires.length <= outIdx) node.wires.push([]);
  const cur = JSON.stringify(node.wires[outIdx] || []);
  const next = JSON.stringify(targets);
  if (cur === next) return false;
  node.wires[outIdx] = targets;
  return true;
}

function patchBuildQdrant(func) {
  if (func.includes(MARKER) || func.includes("sparse_vectors")) return func;
  if (!func.includes(BUILD_QDRANT_OLD_PUSH)) {
    throw new Error("build qdrant points.push anchor not found");
  }
  let out = func.replace(BUILD_QDRANT_OLD_PUSH, BUILD_QDRANT_SPARSE_SNIPPET);
  if (!out.includes(MARKER)) {
    out = out.replace('const prefix = "', `// ${MARKER}\nconst prefix = "`);
  }
  return out;
}

function patchBuildPromptGate(func) {
  if (func.includes("[hybrid-sparse] skip vector-only gate")) return func;
  if (!func.includes(GATE_SKIP_ANCHOR)) return func;
  return func.replace(GATE_SKIP_ANCHOR, GATE_SKIP_REPLACEMENT);
}

function ensureIngestChain(flows, byId, spec) {
  let changed = 0;
  const prep = byId.get(spec.prepId);
  const http = byId.get(spec.httpId);
  const merge = byId.get(spec.mergeId);
  const embed = byId.get(spec.embedId);
  const build = byId.get(spec.buildId);

  for (const [id, node, func, name, x, y, outputs] of [
    [spec.prepId, prep, SPARSE_PREP_INGEST, spec.prepName, spec.x, spec.y - 40, 2],
    [spec.mergeId, merge, SPARSE_MERGE_INGEST, spec.mergeName, spec.x + 440, spec.y, 1]
  ]) {
    if (!node) {
      flows.push(
        makeFuncNode(
          id,
          name,
          func,
          x,
          y,
          outputs === 2 ? [[spec.httpId], [spec.buildId]] : [[spec.buildId]],
          outputs
        )
      );
      byId.set(id, flows[flows.length - 1]);
      changed += 1;
    } else if (node.func !== func) {
      node.func = func;
      node.outputs = outputs;
      changed += 1;
    }
  }

  if (!http) {
    flows.push(
      makeHttpNode(spec.httpId, spec.httpName, spec.x + 220, spec.y - 40, [
        [spec.mergeId],
        [spec.mergeId]
      ])
    );
    byId.set(spec.httpId, flows[flows.length - 1]);
    changed += 1;
  } else {
    http.method = "use";
    http.senderr = true;
    if (rewire(http, 0, [spec.mergeId]) || rewire(http, 1, [spec.mergeId])) changed += 1;
  }

  if (embed && rewire(embed, 0, [spec.prepId])) changed += 1;
  if (prep && rewire(prep, 0, [spec.httpId]) && rewire(prep, 1, [spec.buildId])) changed += 1;
  if (merge && rewire(merge, 0, [spec.buildId])) changed += 1;
  if (build && !build.func.includes("sparse_vectors")) {
    build.func = patchBuildQdrant(build.func);
    changed += 1;
  }
  return changed;
}

function ensureQueryChain(flows, byId) {
  let changed = 0;
  const ids = {
    fff004: "fff004buildqdrantsearch",
    sparseHttp: "fff004bsparseembed",
    buildHybrid: "fff004cbuildhybridquery",
    qdrantQuery: "fff005qdranthybrid",
    parseHybrid: "fff005parsehybrid"
  };

  const fff004 = byId.get(ids.fff004);
  if (fff004 && fff004.func !== FFF004_HYBRID && !fff004.func.includes(MARKER)) {
    fff004.func = `// ${MARKER}\n` + FFF004_HYBRID;
    fff004.outputs = 3;
    changed += 1;
  }

  if (!byId.get(ids.sparseHttp)) {
    flows.push(
      makeHttpNode(ids.sparseHttp, "sparse embed query", 920, 1040, [
        [ids.buildHybrid],
        [ids.buildHybrid]
      ])
    );
    byId.set(ids.sparseHttp, flows[flows.length - 1]);
    changed += 1;
  }

  if (!byId.get(ids.buildHybrid)) {
    flows.push(
      makeFuncNode(
        ids.buildHybrid,
        "build hybrid qdrant query",
        FFF004C_BUILD_HYBRID,
        1140,
        1040,
        [[ids.qdrantQuery], ["fff008formatresponse"]],
        2
      )
    );
    byId.set(ids.buildHybrid, flows[flows.length - 1]);
    changed += 1;
  }

  if (!byId.get(ids.qdrantQuery)) {
    flows.push(
      makeHttpNode(ids.qdrantQuery, "qdrant hybrid query", 1360, 1040, [
        [ids.parseHybrid],
        [ids.parseHybrid]
      ])
    );
    byId.set(ids.qdrantQuery, flows[flows.length - 1]);
    changed += 1;
  }

  if (!byId.get(ids.parseHybrid)) {
    flows.push(
      makeFuncNode(
        ids.parseHybrid,
        "parse hybrid query",
        FFF005_PARSE_HYBRID,
        1580,
        1040,
        [["fff006buildprompt"]],
        1
      )
    );
    byId.set(ids.parseHybrid, flows[flows.length - 1]);
    changed += 1;
  }

  if (fff004) {
    if (rewire(fff004, 0, ["fff005qdrantsearch"])) changed += 1;
    if (rewire(fff004, 1, [ids.sparseHttp])) changed += 1;
    if (rewire(fff004, 2, ["fff008formatresponse"])) changed += 1;
  }

  const build = byId.get(ids.buildHybrid);
  if (build) {
    if (build.func.includes("fusion: 'rrf'")) {
      build.func = build.func.replace("query: { fusion: 'rrf' }", "query: { rrf: {} }");
      changed += 1;
    }
    if (rewire(build, 0, [ids.qdrantQuery])) changed += 1;
  }

  return changed;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);
  const byId = new Map(flows.filter((n) => n && n.id).map((n) => [n.id, n]));
  let changed = 0;

  changed += ensureIngestChain(flows, byId, {
    prepId: "aaa003csparseprep",
    httpId: "aaa003dsparseembed",
    mergeId: "aaa003esparsemerge",
    embedId: "aaa003ollamaembed",
    buildId: "aaa004buildqdrant",
    prepName: "sparse prep (ingest)",
    httpName: "sparse embed ingest",
    mergeName: "merge sparse ingest",
    x: 820,
    y: 600
  });

  changed += ensureIngestChain(flows, byId, {
    prepId: "code012csparseprep",
    httpId: "code012dsparseembed",
    mergeId: "code012esparsemerge",
    embedId: "code012embed",
    buildId: "code013buildqdrant",
    prepName: "sparse prep (code)",
    httpName: "sparse embed code",
    mergeName: "merge sparse code",
    x: 200,
    y: 1860
  });

  changed += ensureQueryChain(flows, byId);

  const coll = byId.get("bbb002createcoll");
  if (coll && !coll.func.includes("sparse_vectors")) {
    coll.func = COLLECTION_BODY;
    changed += 1;
  }

  const buildPrompt = byId.get("fff006buildprompt");
  if (buildPrompt) {
    const next = patchBuildPromptGate(buildPrompt.func);
    if (next !== buildPrompt.func) {
      buildPrompt.func = next;
      changed += 1;
    }
  }

  if (JSON.stringify(flows) === before && changed === 0) {
    console.log("[patch-flows-hybrid-sparse] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-hybrid-sparse] patched appliance/ragtiny.json");
  console.log("  - ingest: Ollama dense + sparse-embed BM25 → Qdrant sparse_vectors.sparse");
  console.log("  - query: Qdrant /points/query RRF fusion (dense + sparse)");
  console.log("  - collection init body includes sparse_vectors");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-hybrid-sparse] FAILED:", err.message);
  process.exit(1);
}

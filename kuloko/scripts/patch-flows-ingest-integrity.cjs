#!/usr/bin/env node
/**
 * Ingest integrity: Qdrant upsert verification before processed/, document_id
 * sidecar on upload, and failure routing when upserts fail.
 *
 * Run after patch-flows-ingest-throughput.cjs (deploy.sh).
 * Idempotent via [ingest-integrity] marker.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const TAB = "46cb20a269d8ac49";
const MARKER = "[ingest-integrity]";
const VERIFY_ID = "aaa005bverifyupsert";

const EXTRACT_FILE_ANCHOR =
  "msg.ingestion_type = (rawReq.query && rawReq.query.ingestion_type) || 'general';\n" +
  "msg.payload = f.buffer || Buffer.from([]);";

const EXTRACT_FILE_PATCH =
  "msg.ingestion_type = (rawReq.query && rawReq.query.ingestion_type) || 'general';\n" +
  "msg.document_id = (rawReq.query && rawReq.query.document_id) ? String(rawReq.query.document_id).trim() : '';\n" +
  "msg.payload = f.buffer || Buffer.from([]);";

const ROUTE_LANDING_ANCHOR =
  "        fs.copyFileSync(landingPath, pendingDir + '/' + base);\n" +
  "        node.warn('[upload] queued (' + (targetIsCode ? 'code' : 'general') + '): ' + base);";

const ROUTE_LANDING_PATCH =
  "        fs.copyFileSync(landingPath, pendingDir + '/' + base);\n" +
  "        // [ingest-integrity] persist SQLite document id for Qdrant payload.doc_id\n" +
  "        const docId = (msg.document_id || '').toString().trim();\n" +
  "        if (docId) {\n" +
  "          try {\n" +
  "            const metaDir = '/mnt/data/shared/rag-files/meta';\n" +
  "            fs.mkdirSync(metaDir, { recursive: true });\n" +
  "            fs.writeFileSync(metaDir + '/' + base + '.json', JSON.stringify({ documentId: docId }), 'utf8');\n" +
  "          } catch (metaErr) {\n" +
  "            node.warn('[upload] meta sidecar failed: ' + (metaErr && metaErr.message ? metaErr.message : metaErr));\n" +
  "          }\n" +
  "        }\n" +
  "        node.warn('[upload] queued (' + (targetIsCode ? 'code' : 'general') + '): ' + base);";

const VALIDATE_META_SNIPPET =
  "\n" +
  "msg.source_file = filename;\n" +
  "// [ingest-integrity] read document id sidecar written at upload time\n" +
  "try {\n" +
  "  const metaPath = `/mnt/data/shared/rag-files/meta/${filename}.json`;\n" +
  "  if (fs.existsSync(metaPath)) {\n" +
  "    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));\n" +
  "    if (meta && meta.documentId) msg.document_id = meta.documentId;\n" +
  "  }\n" +
  "} catch (metaReadErr) {\n" +
  "  node.warn('[ingest] meta read failed: ' + (metaReadErr && metaReadErr.message ? metaReadErr.message : metaReadErr));\n" +
  "}\n";

const VERIFY_FUNC =
  "// [ingest-integrity] verify Qdrant upsert; flag file on HTTP or transport errors\n" +
  "const fp = msg.filepath || msg._ingestInflightPath;\n" +
  "const failKey = fp ? ('ingestUpsertFailed:' + fp) : null;\n" +
  "if (msg.error) {\n" +
  "  if (failKey) flow.set(failKey, true);\n" +
  "  node.warn('[ingest-integrity] qdrant upsert error: ' + (msg.error.message || JSON.stringify(msg.error)));\n" +
  "  return msg;\n" +
  "}\n" +
  "const status = Number(msg.statusCode) || 200;\n" +
  "if (status >= 400) {\n" +
  "  if (failKey) flow.set(failKey, true);\n" +
  "  node.warn('[ingest-integrity] qdrant upsert HTTP ' + status);\n" +
  "  return msg;\n" +
  "}\n" +
  "const body = msg.payload;\n" +
  "if (body && typeof body === 'object' && body.status === 'error') {\n" +
  "  if (failKey) flow.set(failKey, true);\n" +
  "  node.warn('[ingest-integrity] qdrant upsert body error: ' + JSON.stringify(body).slice(0, 200));\n" +
  "}\n" +
  "return msg;";

const MV_FAIL_CHECK =
  "\n" +
  "const upsertFailKey = 'ingestUpsertFailed:' + (msg._ingestInflightPath || msg.filepath);\n" +
  "if (flow.get(upsertFailKey)) {\n" +
  "  flow.set(upsertFailKey, null);\n" +
  "  node.warn('[ingest-integrity] upsert failures — moving to failed/');\n" +
  "  const failedDir = '/mnt/data/shared/rag-files/failed';\n" +
  "  const failBase = src.split('/').pop();\n" +
  "  const failDst = `${failedDir}/${failBase}`;\n" +
  "  const failCmd = `mkdir -p \"${failedDir}\" && mv \"${src}\" \"${failDst}\" 2>/dev/null || true`;\n" +
  "  msg.payload = `'${failCmd.replace(/'/g, \"'\\\\''\")}'`;\n" +
  "  node.status({ fill: 'red', shape: 'ring', text: 'failed ' + failBase });\n" +
  "  return msg;\n" +
  "}\n";

function patchBuildQdrant(func) {
  if (!func) return func;
  if (func.includes("payload.doc_id")) return func;
  const anchor =
    '      chunk_type: meta.chunk_type || "fragment"\n' +
    "    }\n" +
    "  });";
  if (!func.includes(anchor)) {
    throw new Error("build qdrant payload anchor not found");
  }
  const replacement =
    '      chunk_type: meta.chunk_type || "fragment"\n' +
    "    }\n" +
    "  });\n" +
    "  const docId = meta.document_id || msg.document_id;\n" +
    "  if (docId) points[points.length - 1].payload.doc_id = docId;";
  let out = func.replace(anchor, replacement);
  if (!out.includes(MARKER)) {
    out = out.replace('const prefix = "', `// ${MARKER}\nconst prefix = "`);
  }
  return out;
}

function patchAccumItem(func) {
  if (!func) return func;
  if (func.includes("document_id: msg.document_id")) return func;
  const anchor =
    "  processed: msg.processed\n" +
    "};";
  const replacement =
    "  processed: msg.processed,\n" +
    "  document_id: msg.document_id\n" +
    "};";
  if (!func.includes(anchor)) {
    throw new Error("accum item anchor not found");
  }
  return func.replace(anchor, replacement);
}

function patchValidate(func) {
  if (!func) return func;
  if (func.includes("rag-files/meta")) return func;
  const anchor = "msg.processed = `/mnt/data/shared/rag-files/processed/${filename}`;";
  if (!func.includes(anchor)) {
    throw new Error("validate dedupe anchor not found");
  }
  return func.replace(anchor, anchor + VALIDATE_META_SNIPPET);
}

function patchMvProcessed(func) {
  if (func.includes("upsertFailKey")) return func;
  const anchor =
    "if (!src || !dst) { node.warn('mv skipped: filepath/processed not set on msg'); return null; }";
  if (!func.includes(anchor)) {
    throw new Error("mv processed anchor not found");
  }
  return func.replace(anchor, anchor + MV_FAIL_CHECK);
}

function patchUploadExtract(func) {
  if (!func) return func;
  if (func.includes("rawReq.query.document_id")) return func;
  if (func.includes(EXTRACT_FILE_ANCHOR)) {
    return func.replace(EXTRACT_FILE_ANCHOR, EXTRACT_FILE_PATCH);
  }
  const ingestionLine =
    "msg.ingestion_type = (rawReq.query && rawReq.query.ingestion_type) || 'general';";
  if (func.includes(ingestionLine)) {
    return func.replace(
      ingestionLine,
      ingestionLine +
        "\nmsg.document_id = (rawReq.query && rawReq.query.document_id) ? String(rawReq.query.document_id).trim() : '';"
    );
  }
  console.warn("[patch-flows-ingest-integrity] upload extract: unrecognized func; skipping document_id");
  return func;
}

function patchRouteLanding(func) {
  if (!func) return func;
  if (func.includes("rag-files/meta")) return func;
  if (!func.includes(ROUTE_LANDING_ANCHOR)) {
    console.warn("[patch-flows-ingest-integrity] route landing: anchor not found; skipping meta sidecar");
    return func;
  }
  return func.replace(ROUTE_LANDING_ANCHOR, ROUTE_LANDING_PATCH);
}

function ensureVerifyNode(flows, byId) {
  let changed = 0;
  let node = byId.get(VERIFY_ID);
  if (!node) {
    node = {
      id: VERIFY_ID,
      type: "function",
      z: TAB,
      name: "verify qdrant upsert",
      func: VERIFY_FUNC,
      outputs: 1,
      timeout: 0,
      noerr: 0,
      initialize: "",
      finalize: "",
      libs: [],
      x: 1280,
      y: 600,
      wires: [["eee001checklast"]]
    };
    flows.push(node);
    byId.set(VERIFY_ID, node);
    changed += 1;
  } else if (node.func !== VERIFY_FUNC) {
    node.func = VERIFY_FUNC;
    changed += 1;
  }

  const upsert = byId.get("aaa005qdrantupsert");
  if (upsert) {
    if (!upsert.senderr) {
      upsert.senderr = true;
      changed += 1;
    }
    upsert.wires = upsert.wires || [[], []];
    if (!upsert.wires[1]) upsert.wires[1] = [];
    const okTargets = upsert.wires[0] || [];
    if (!okTargets.includes(VERIFY_ID)) {
      upsert.wires[0] = okTargets
        .filter((w) => w !== "eee001checklast")
        .concat([VERIFY_ID]);
      changed += 1;
    }
    if (!upsert.wires[1].includes(VERIFY_ID)) {
      upsert.wires[1].push(VERIFY_ID);
      changed += 1;
    }
  }

  const codeUpsert = byId.get("code014upsert");
  if (codeUpsert) {
    if (!codeUpsert.senderr) {
      codeUpsert.senderr = true;
      changed += 1;
    }
    codeUpsert.wires = codeUpsert.wires || [[], []];
    if (!codeUpsert.wires[1]) codeUpsert.wires[1] = [];
    const okTargets = codeUpsert.wires[0] || [];
    if (!okTargets.includes(VERIFY_ID)) {
      codeUpsert.wires[0] = okTargets
        .filter((w) => w !== "eee001checklast")
        .concat([VERIFY_ID]);
      changed += 1;
    }
    if (!codeUpsert.wires[1].includes(VERIFY_ID)) {
      codeUpsert.wires[1].push(VERIFY_ID);
      changed += 1;
    }
  }

  return changed;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);
  const byId = new Map(flows.filter((n) => n && n.id).map((n) => [n.id, n]));

  for (const id of ["aaa004buildqdrant", "code013buildqdrant"]) {
    const node = byId.get(id);
    if (node) node.func = patchBuildQdrant(node.func);
  }

  for (const id of ["aaa001embedbatch", "code010embedbatch"]) {
    const node = byId.get(id);
    if (node) node.func = patchAccumItem(node.func);
  }

  for (const id of ["f6ccd67155eac7a5", "code006validate"]) {
    const node = byId.get(id);
    if (node) node.func = patchValidate(node.func);
  }

  const mv = byId.get("eee001checklast");
  if (mv) mv.func = patchMvProcessed(mv.func);

  const extract = byId.get("ooo002handlefile");
  if (extract) extract.func = patchUploadExtract(extract.func);

  const route = byId.get("ooo006postlanding");
  if (route) route.func = patchRouteLanding(route.func);

  ensureVerifyNode(flows, byId);

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-ingest-integrity] no changes (already patched).");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-ingest-integrity] patched appliance/ragtiny.json");
  console.log("  - doc_id on Qdrant payloads (upload meta sidecar + validate read)");
  console.log("  - aaa005bverifyupsert before last-chunk file move");
  console.log("  - failed/ routing when any upsert for the file failed");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-ingest-integrity] FAILED:", err.message);
  process.exit(1);
}

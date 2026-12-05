#!/usr/bin/env node
/**
 * Document versioning for duplicate filenames.
 *
 * - Upload uses a unique vectorSourceKey as the on-disk/source filename.
 * - Meta sidecars carry original filename + version fields into ingestion.
 * - Qdrant payloads include version metadata on every point.
 * - Query filters exclude points explicitly marked is_latest_version=false,
 *   while keeping legacy points that do not yet have the flag.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const MARKER = "[document-versioning]";

function patchUploadExtract(func) {
  if (!func || func.includes(`${MARKER} source-key`)) return func;
  const oldBlock =
    "const original = f.originalname || f.name || 'upload.bin';\n" +
    "msg.filename = '/mnt/data/shared/rag-files/landing/' + original;\n" +
    "msg.uploadedName = original;\n" +
    "msg.uploadedSize = f.size || (f.buffer ? f.buffer.length : 0);\n" +
    "msg.ingestion_type = (rawReq.query && rawReq.query.ingestion_type) || 'general';\n" +
    "msg.document_id = (rawReq.query && rawReq.query.document_id) ? String(rawReq.query.document_id).trim() : '';";
  const newBlock =
    "const original = f.originalname || f.name || 'upload.bin';\n" +
    `// ${MARKER} source-key\n` +
    "function safeUploadName(value) {\n" +
    "    const raw = (value || '').toString().trim().replace(/\\\\/g, '/').split('/').pop();\n" +
    "    return (raw || 'upload.bin').replace(/[\\u0000-\\u001f]/g, '_');\n" +
    "}\n" +
    "const q = rawReq.query || {};\n" +
    "const vectorSourceKey = safeUploadName(q.vector_source_key || original);\n" +
    "msg.filename = '/mnt/data/shared/rag-files/landing/' + vectorSourceKey;\n" +
    "msg.uploadedName = original;\n" +
    "msg.vector_source_key = vectorSourceKey;\n" +
    "msg.original_filename = (q.original_filename || original).toString();\n" +
    "msg.normalized_filename = (q.normalized_filename || msg.original_filename).toString();\n" +
    "msg.version_group_key = (q.version_group_key || msg.normalized_filename).toString();\n" +
    "msg.version_number = Number(q.version_number) || 1;\n" +
    "msg.is_latest_version = q.is_latest_version === 'false' ? false : true;\n" +
    "msg.content_hash = (q.content_hash || '').toString();\n" +
    "msg.mime_type = (q.mime_type || f.mimetype || f.type || '').toString();\n" +
    "msg.file_extension = (q.file_extension || '').toString();\n" +
    "msg.uploadedSize = f.size || (f.buffer ? f.buffer.length : 0);\n" +
    "msg.ingestion_type = (q && q.ingestion_type) || 'general';\n" +
    "msg.document_id = q.document_id ? String(q.document_id).trim() : '';";
  if (!func.includes(oldBlock)) {
    throw new Error("upload extract versioning anchor not found");
  }
  return func.replace(oldBlock, newBlock);
}

function routeHelpers() {
  return (
    `// ${MARKER} meta\n` +
    "function buildIngestMeta(msg, baseName, docId) {\n" +
    "  const payload = { documentId: docId || '', vectorSourceKey: baseName };\n" +
    "  payload.originalFilename = msg.original_filename || msg.uploadedName || baseName;\n" +
    "  payload.normalizedFilename = msg.normalized_filename || payload.originalFilename;\n" +
    "  payload.versionGroupKey = msg.version_group_key || payload.normalizedFilename;\n" +
    "  payload.versionNumber = Number(msg.version_number) || 1;\n" +
    "  payload.isLatestVersion = msg.is_latest_version === false ? false : true;\n" +
    "  payload.contentHash = msg.content_hash || '';\n" +
    "  payload.mimeType = msg.mime_type || '';\n" +
    "  payload.fileExtension = msg.file_extension || '';\n" +
    "  payload.byteSize = Number(msg.uploadedSize) || 0;\n" +
    "  return payload;\n" +
    "}\n" +
    "function writeIngestMeta(baseName, payload) {\n" +
    "  if (!baseName || !payload) return;\n" +
    "  const metaDir = '/mnt/data/shared/rag-files/meta';\n" +
    "  fs.mkdirSync(metaDir, { recursive: true });\n" +
    "  fs.writeFileSync(metaDir + '/' + baseName + '.json', JSON.stringify(payload), 'utf8');\n" +
    "}\n\n"
  );
}

function patchRouteLanding(func) {
  if (!func || func.includes(`${MARKER} meta`)) return func;
  let out = func.replace("function writeParentMeta(baseName, docId, splitPageCount) {", routeHelpers() + "function writeParentMeta(baseName, docId, splitPageCount) {");
  out = out.replace(
    "    const payload = { documentId: docId, parentDisplayName: baseName };",
    "    const payload = buildIngestMeta(msg, baseName, docId);\n    payload.parentDisplayName = msg.original_filename || baseName;"
  );
  out = out.replace(
    "    fs.writeFileSync(\n      metaDir + '/' + baseName + '.json',\n      JSON.stringify(payload),\n      'utf8'\n    );",
    "    writeIngestMeta(baseName, payload);"
  );
  out = out.replace(
    "        fs.writeFileSync(target, body, 'utf8');\n        node.warn('[upload] queued: ' + target);",
    "        fs.writeFileSync(target, body, 'utf8');\n        writeIngestMeta(path.basename(target), buildIngestMeta(msg, path.basename(target), (msg.document_id || '').toString().trim()));\n        node.warn('[upload] queued: ' + target);"
  );
  out = out.replace(
    "            fs.writeFileSync(metaDir + '/' + base + '.json', JSON.stringify({ documentId: docId }), 'utf8');",
    "            writeIngestMeta(base, buildIngestMeta(msg, base, docId));"
  );
  if (out === func) throw new Error("route landing versioning anchors not found");
  return out;
}

function metaReadAssignments() {
  return (
    "    if (meta && meta.documentId) msg.document_id = meta.documentId;\n" +
    "    if (meta && meta.vectorSourceKey) msg.vector_source_key = meta.vectorSourceKey;\n" +
    "    if (meta && meta.originalFilename) msg.original_filename = meta.originalFilename;\n" +
    "    if (meta && meta.normalizedFilename) msg.normalized_filename = meta.normalizedFilename;\n" +
    "    if (meta && meta.versionGroupKey) msg.version_group_key = meta.versionGroupKey;\n" +
    "    if (meta && meta.versionNumber != null) msg.version_number = Number(meta.versionNumber) || 1;\n" +
    "    if (meta && meta.isLatestVersion != null) msg.is_latest_version = meta.isLatestVersion === false ? false : true;\n" +
    "    if (meta && meta.contentHash) msg.content_hash = meta.contentHash;\n" +
    "    if (meta && meta.mimeType) msg.mime_type = meta.mimeType;\n" +
    "    if (meta && meta.fileExtension) msg.file_extension = meta.fileExtension;\n" +
    "    if (meta && meta.byteSize != null) msg.byte_size = Number(meta.byteSize) || 0;"
  );
}

function patchValidate(func) {
  if (!func || func.includes("meta.versionGroupKey")) return func;
  const oldLine = "    if (meta && meta.documentId) msg.document_id = meta.documentId;";
  if (!func.includes(oldLine)) throw new Error("validate meta assignment anchor not found");
  return func.replace(oldLine, metaReadAssignments());
}

function patchAccumItem(func) {
  if (!func || func.includes("version_group_key: msg.version_group_key")) return func;
  const oldBlock =
    "  processed: msg.processed,\n" +
    "  document_id: msg.document_id\n" +
    "};";
  const newBlock =
    "  processed: msg.processed,\n" +
    "  document_id: msg.document_id,\n" +
    "  vector_source_key: msg.vector_source_key,\n" +
    "  original_filename: msg.original_filename,\n" +
    "  normalized_filename: msg.normalized_filename,\n" +
    "  version_group_key: msg.version_group_key,\n" +
    "  version_number: msg.version_number,\n" +
    "  is_latest_version: msg.is_latest_version,\n" +
    "  content_hash: msg.content_hash,\n" +
    "  mime_type: msg.mime_type,\n" +
    "  file_extension: msg.file_extension,\n" +
    "  byte_size: msg.byte_size || msg.uploadedSize\n" +
    "};";
  if (!func.includes(oldBlock)) throw new Error("accum item versioning anchor not found");
  return func.replace(oldBlock, newBlock);
}

function payloadVersioningBlock() {
  return (
    `  // ${MARKER} vector payload\n` +
    "  const pointPayload = points[points.length - 1].payload;\n" +
    "  const originalFilename = meta.original_filename || msg.original_filename || src;\n" +
    "  const normalizedFilename = meta.normalized_filename || msg.normalized_filename || originalFilename;\n" +
    "  const versionGroupKey = meta.version_group_key || msg.version_group_key || normalizedFilename;\n" +
    "  const versionNumber = Number(meta.version_number || msg.version_number || 1) || 1;\n" +
    "  const isLatestVersion = (meta.is_latest_version !== undefined ? meta.is_latest_version : msg.is_latest_version) === false ? false : true;\n" +
    "  pointPayload.vector_source_key = meta.vector_source_key || msg.vector_source_key || src;\n" +
    "  pointPayload.original_filename = originalFilename;\n" +
    "  pointPayload.normalized_filename = normalizedFilename;\n" +
    "  pointPayload.version_group_key = versionGroupKey;\n" +
    "  pointPayload.version_number = versionNumber;\n" +
    "  pointPayload.is_latest_version = isLatestVersion;\n" +
    "  if (meta.content_hash || msg.content_hash) pointPayload.content_hash = meta.content_hash || msg.content_hash;\n" +
    "  if (meta.mime_type || msg.mime_type) pointPayload.mime_type = meta.mime_type || msg.mime_type;\n" +
    "  if (meta.file_extension || msg.file_extension) pointPayload.file_extension = meta.file_extension || msg.file_extension;\n" +
    "  const byteSize = Number(meta.byte_size || msg.byte_size || msg.uploadedSize || 0);\n" +
    "  if (byteSize > 0) pointPayload.byte_size = byteSize;"
  );
}

function patchBuildQdrant(func) {
  if (!func || func.includes(`${MARKER} vector payload`)) return func;
  const anchor =
    "  const docId = meta.document_id || msg.document_id;\n" +
    "  if (docId) points[points.length - 1].payload.doc_id = docId;";
  if (!func.includes(anchor)) throw new Error("build qdrant versioning anchor not found");
  return func.replace(anchor, anchor + "\n" + payloadVersioningBlock());
}

function patchSplitMetaPreserve(func) {
  if (!func || func.includes(`${MARKER} split-meta`)) return func;
  let out = func;
  out = out.replace(
    "    const payload = { documentId: docId, parentDisplayName: baseName };",
    `    // ${MARKER} split-meta\n` +
      "    let existingMeta = {};\n" +
      "    try {\n" +
      "      const existingMetaPath = metaDir + '/' + baseName + '.json';\n" +
      "      if (fs.existsSync(existingMetaPath)) existingMeta = JSON.parse(fs.readFileSync(existingMetaPath, 'utf8')) || {};\n" +
      "    } catch (readExistingMetaErr) {}\n" +
      "    const payload = Object.assign({}, existingMeta, {\n" +
      "      documentId: docId,\n" +
      "      parentDisplayName: existingMeta.parentDisplayName || msg.original_filename || baseName\n" +
      "    });"
  );
  out = out.replace(
    "    const payload = JSON.stringify({\n" +
      "      documentId: docId,\n" +
      "      parentDisplayName: base,\n" +
      "      splitPageCount: splitPageCount > 0 ? splitPageCount : undefined\n" +
      "    });",
    "    const payload = JSON.stringify(Object.assign({}, parentMeta || {}, {\n" +
      "      documentId: docId,\n" +
      "      parentDisplayName: (parentMeta && parentMeta.parentDisplayName) || base,\n" +
      "      splitPageCount: splitPageCount > 0 ? splitPageCount : undefined\n" +
      "    }));"
  );
  return out;
}

function latestFilterCode() {
  return (
    `// ${MARKER} latest-filter\n` +
    "const latestVersionFilter = { must_not: [{ key: 'is_latest_version', match: { value: false } }] };"
  );
}

function patchQueryFilters(func) {
  if (!func || func.includes(`${MARKER} latest-filter`)) return func;
  let out = func;
  const topKLine = "const topK = reqTopK || envTopK;";
  if (out.includes(topKLine)) out = out.replace(topKLine, topKLine + "\n" + latestFilterCode());
  out = out.replace(
    "msg.payload = { limit: broadLimit, with_payload: true, with_vector: false };",
    "msg.payload = { limit: broadLimit, with_payload: true, with_vector: false, filter: latestVersionFilter };"
  );
  out = out.replace(
    "msg.payload = { vector: emb, limit: topK, with_payload: true };",
    "msg.payload = { vector: emb, limit: topK, with_payload: true, filter: latestVersionFilter };"
  );
  out = out.replace(
    "{ query: { indices: sp.indices, values: sp.values }, using: 'sparse', limit: topK },",
    "{ query: { indices: sp.indices, values: sp.values }, using: 'sparse', limit: topK, filter: latestVersionFilter },"
  );
  out = out.replace(
    "{ query: dense, limit: topK }",
    "{ query: dense, limit: topK, filter: latestVersionFilter }"
  );
  out = out.replace(
    "  with_payload: true\n};",
    "  with_payload: true,\n  filter: latestVersionFilter\n};"
  );
  return out;
}

function patchNodeById(byId, id, patcher) {
  const node = byId.get(id);
  if (!node || typeof node.func !== "string") return 0;
  const next = patcher(node.func);
  if (next === node.func) return 0;
  node.func = next;
  return 1;
}

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const before = JSON.stringify(flows);
  const byId = new Map(flows.filter((n) => n && n.id).map((n) => [n.id, n]));

  patchNodeById(byId, "ooo002handlefile", patchUploadExtract);
  patchNodeById(byId, "ooo006postlanding", patchRouteLanding);
  for (const id of ["ppp001splitpdf", "ppp003splitmsg"]) patchNodeById(byId, id, patchSplitMetaPreserve);
  for (const id of ["f6ccd67155eac7a5", "code006validate"]) patchNodeById(byId, id, patchValidate);
  for (const id of ["aaa001embedbatch", "code010embedbatch"]) patchNodeById(byId, id, patchAccumItem);
  for (const id of ["aaa004buildqdrant", "code013buildqdrant"]) patchNodeById(byId, id, patchBuildQdrant);
  for (const node of flows) {
    if (node && typeof node.func === "string" && node.func.includes("const topK = reqTopK || envTopK;")) {
      node.func = patchQueryFilters(node.func);
    }
  }

  if (JSON.stringify(flows) === before) {
    console.log("[patch-flows-document-versioning] no changes (already patched).");
    return;
  }
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log("[patch-flows-document-versioning] patched duplicate filename version metadata");
}

try {
  main();
} catch (err) {
  console.error("[patch-flows-document-versioning] FAILED:", err.message);
  process.exit(1);
}

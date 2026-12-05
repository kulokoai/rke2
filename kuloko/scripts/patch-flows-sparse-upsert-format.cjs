#!/usr/bin/env node
/**
 * [sparse-upsert-format] Fix the sparse-vector upsert shape in both ingest
 * "build qdrant req" nodes (general aaa004buildqdrant, code code013buildqdrant).
 *
 * The hybrid-sparse ingest patch emitted points as:
 *
 *   { id, vector: emb, sparse_vectors: { sparse: {...} }, payload }
 *
 * Qdrant's point schema has NO top-level sparse_vectors field. It answers
 * 200 and silently drops it, so every point in every collection was stored
 * dense-only and the query side's sparse leg matched nothing (hybrid search
 * was secretly dense-only — found 2026-07-14 while fixing cross-collection
 * retrieval). The correct shape puts the sparse leg in the named-vector map
 * beside the unnamed default dense vector:
 *
 *   { id, vector: { "": emb, sparse: {...} }, payload }
 *
 * Existing points are repaired separately by scripts/backfill-qdrant-sparse.cjs
 * (fixed in the same commit to use PUT /points/vectors).
 *
 * Idempotent — guarded by the [sparse-upsert-format] marker in each node.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const NODE_IDS = ["aaa004buildqdrant", "code013buildqdrant"];
const MARKER = "[sparse-upsert-format]";

const OLD = 'vector: emb,\n    sparse_vectors: {\n      sparse: (() => {';
const NEW = 'vector: { /* ' + MARKER + ' named-vector map: Qdrant has no point-level sparse_vectors field (200s + silently drops it) */\n      "": emb,\n      sparse: (() => {';

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const id of NODE_IDS) {
    const node = flows.find((n) => n.id === id);
    if (!node) throw new Error(`node ${id} not found in ${FLOWS_PATH}`);
    if (node.func.includes(MARKER)) {
      console.log(`  ${id}: already patched`);
      continue;
    }
    if (!node.func.includes(OLD)) {
      throw new Error(`node ${id}: expected sparse_vectors shape not found — flow drifted, refusing to guess`);
    }
    node.func = node.func.replace(OLD, NEW);
    changed++;
    console.log(`  ${id}: sparse leg moved into the named-vector map`);
  }

  if (changed === 0) {
    console.log("patch-flows-sparse-upsert-format: already patched, no changes");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${FLOWS_PATH}.bak-sparse-upsert-format-${stamp}`;
  fs.copyFileSync(FLOWS_PATH, backup);
  console.log(`  backup: ${backup}`);

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-sparse-upsert-format: updated ragtiny.json (${changed} node(s))`);
}

main();

#!/usr/bin/env node
/**
 * Move files stuck in pending/ when Qdrant already has vectors for them.
 * Runs on the deploy host (needs /mnt/data/shared/rag-files and Qdrant HTTP).
 *
 * Usage: node scripts/reconcile-pending-files.cjs
 * Env:
 *   RAG_DATA_ROOT   default /mnt/data
 *   QDRANT_URL      default http://qdrant.rag.svc.cluster.local:6333
 *   QDRANT_COLLECTION default rag-docs
 */

"use strict";

const fs = require("fs");
const path = require("path");

const RAG_DATA_ROOT = process.env.RAG_DATA_ROOT || "/mnt/data";
const PENDING_DIR = path.join(RAG_DATA_ROOT, "shared", "rag-files", "pending");
const PROCESSED_DIR = path.join(RAG_DATA_ROOT, "shared", "rag-files", "processed");
const QDRANT_URL = (process.env.QDRANT_URL || "http://qdrant.rag.svc.cluster.local:6333").replace(
  /\/$/,
  ""
);
const COLLECTION = process.env.QDRANT_COLLECTION || "rag-docs";

async function scrollSources() {
  const sources = new Set();
  let offset = null;

  while (true) {
    const response = await fetch(`${QDRANT_URL}/collections/${COLLECTION}/points/scroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        limit: 512,
        offset,
        with_payload: ["source"],
        with_vector: false
      })
    });

    if (!response.ok) {
      throw new Error(`Qdrant scroll HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }

    const body = await response.json();
    for (const point of body?.result?.points ?? []) {
      const source = point?.payload?.source;
      if (typeof source === "string" && source.trim()) sources.add(source.trim());
    }

    offset = body?.result?.next_page_offset;
    if (offset == null) break;
  }

  return sources;
}

async function main() {
  if (!fs.existsSync(PENDING_DIR)) {
    console.log("[reconcile-pending-files] no pending dir: " + PENDING_DIR);
    return;
  }

  fs.mkdirSync(PROCESSED_DIR, { recursive: true });

  const sources = await scrollSources();

  let moved = 0;
  let skipped = 0;

  for (const name of fs.readdirSync(PENDING_DIR)) {
    const src = path.join(PENDING_DIR, name);
    if (!fs.statSync(src).isFile()) continue;
    if (!sources.has(name)) {
      skipped++;
      continue;
    }
    const dst = path.join(PROCESSED_DIR, name);
    try {
      fs.renameSync(src, dst);
      moved++;
      console.log("  moved " + name + " -> processed/");
    } catch (error) {
      console.warn("  failed to move " + name + ": " + (error.message || error));
    }
  }

  console.log(
    `[reconcile-pending-files] moved=${moved} skipped=${skipped} qdrantSources=${sources.size}`
  );
}

main().catch((error) => {
  console.error("[reconcile-pending-files]", error.message || error);
  process.exit(1);
});

#!/usr/bin/env node
/**
 * Backfill payload sparse_vectors.sparse on existing Qdrant points (dense-only legacy).
 *
 * Usage (on appliance host):
 *   SPARSE_EMBED_URL=http://127.0.0.1:8080 \
 *   QDRANT_BASE_URL=http://127.0.0.1:6333 \
 *   node scripts/backfill-qdrant-sparse.cjs
 *
 * Dry run: RECONCILE_DRY_RUN=1 node scripts/backfill-qdrant-sparse.cjs
 */

"use strict";

const SPARSE_URL = (process.env.SPARSE_EMBED_URL || "http://sparse-embed:8080").replace(/\/$/, "");
const QDRANT_BASE = (process.env.QDRANT_BASE_URL || "http://qdrant:6333").replace(/\/$/, "");
const COLLECTIONS = (process.env.BACKFILL_COLLECTIONS || "rag-docs")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const DRY_RUN = (process.env.RECONCILE_DRY_RUN || "").toString() === "1";
const BATCH = Math.max(1, parseInt(process.env.BACKFILL_BATCH || "32", 10) || 32);

async function sparseEmbed(texts) {
  const res = await fetch(`${SPARSE_URL}/v1/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: texts })
  });
  if (!res.ok) {
    throw new Error(`sparse embed HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const body = await res.json();
  if (!Array.isArray(body.embeddings)) throw new Error("sparse embed: missing embeddings");
  return body.embeddings;
}

async function scroll(collection, offset) {
  const res = await fetch(`${QDRANT_BASE}/collections/${collection}/points/scroll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      limit: BATCH,
      offset: offset || null,
      with_payload: true,
      with_vector: false
    })
  });
  if (!res.ok) throw new Error(`scroll ${collection} HTTP ${res.status}`);
  return res.json();
}

async function setSparse(collection, points) {
  if (DRY_RUN) return;
  // [sparse-upsert-format] named-vector update endpoint: sets ONLY the given
  // named vectors, leaving the dense vector and payload untouched. The old
  // shape (PUT /points with a point-level sparse_vectors field) is not part
  // of Qdrant's schema — it 200s and silently stores nothing.
  const res = await fetch(`${QDRANT_BASE}/collections/${collection}/points/vectors?wait=true`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      points: points.map((p) => ({
        id: p.id,
        vector: { sparse: p.sparse }
      }))
    })
  });
  if (!res.ok) {
    throw new Error(`set vectors ${collection} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

async function backfillCollection(collection) {
  let offset = null;
  let scanned = 0;
  let updated = 0;
  let skipped = 0;

  for (;;) {
    const page = await scroll(collection, offset);
    const points = (page.result && page.result.points) || [];
    if (!points.length) break;

    const todo = [];
    for (const pt of points) {
      scanned += 1;
      const text = pt.payload && pt.payload.text;
      if (!text || !String(text).trim()) {
        skipped += 1;
        continue;
      }
      todo.push({ id: pt.id, text: String(text) });
    }

    if (todo.length) {
      const embs = await sparseEmbed(todo.map((t) => t.text));
      const upsertPoints = todo.map((t, i) => ({
        id: t.id,
        sparse: embs[i] || { indices: [], values: [] }
      }));
      await setSparse(collection, upsertPoints);
      updated += upsertPoints.length;
      console.log(
        `[backfill-sparse] ${collection}: ${upsertPoints.length} point(s)${DRY_RUN ? " (dry run)" : ""}`
      );
    }

    offset = page.result && page.result.next_page_offset;
    if (offset == null) break;
  }

  console.log(`[backfill-sparse] ${collection}: scanned=${scanned} updated=${updated} skipped=${skipped}`);
}

async function main() {
  console.log(`[backfill-sparse] sparse=${SPARSE_URL} qdrant=${QDRANT_BASE} dryRun=${DRY_RUN}`);
  const health = await fetch(`${SPARSE_URL}/health`);
  if (!health.ok) throw new Error("sparse-embed /health failed");
  for (const collection of COLLECTIONS) {
    await backfillCollection(collection);
  }
}

main().catch((err) => {
  console.error("[backfill-sparse] FAILED:", err.message);
  process.exit(1);
});

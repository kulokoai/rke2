#!/usr/bin/env bash
# Verify Qdrant rag-docs points have non-empty sparse_vectors.sparse (BM25).
# Run after ingest (e.g. post resetvector + re-import). Exit 0 = OK, 1 = FAIL.
set -euo pipefail

NAMESPACE="${RAG_NAMESPACE:-rag}"
COLLECTION="${QDRANT_COLLECTION:-rag-docs}"
# How many points to scan (increase for full-corpus audit).
SCAN_MAX="${VERIFY_SPARSE_SCAN_MAX:-200}"

echo "[verify-sparse] namespace=$NAMESPACE collection=$COLLECTION scan_max=$SCAN_MAX"

kubectl -n "$NAMESPACE" exec deploy/node-red -- node -e "
const QDRANT = (process.env.QDRANT_BASE_URL || 'http://qdrant:6333').replace(/\/$/, '');
const COL = process.argv[1];
const scanMax = parseInt(process.argv[2], 10) || 200;

function sparseTermCount(pt) {
  const sv = pt.sparse_vectors && pt.sparse_vectors.sparse;
  if (!sv || !Array.isArray(sv.indices)) return 0;
  return sv.indices.length;
}

async function main() {
  const collRes = await fetch(QDRANT + '/collections/' + COL);
  if (!collRes.ok) throw new Error('collection GET HTTP ' + collRes.status);
  const coll = await collRes.json();
  const cfg = coll.result && coll.result.config;
  const hasSparseCfg = !!(cfg && cfg.sparse_vectors && cfg.sparse_vectors.sparse);
  const total = Number((coll.result && coll.result.points_count) || 0);

  console.log('collection:', COL);
  console.log('points_count:', total);
  console.log('sparse_config:', hasSparseCfg ? 'sparse (idf)' : 'MISSING');

  if (!hasSparseCfg) {
    console.error('FAIL: collection has no sparse_vectors.sparse config');
    process.exit(1);
  }
  if (!total) {
    console.error('FAIL: collection is empty');
    process.exit(1);
  }

  let offset = null;
  let scanned = 0;
  let withSparse = 0;
  let emptySparse = 0;
  let missingSparse = 0;
  let sampleId = null;
  let sampleTerms = 0;

  while (scanned < scanMax) {
    const limit = Math.min(32, scanMax - scanned);
    const scrollRes = await fetch(QDRANT + '/collections/' + COL + '/points/scroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        limit,
        offset,
        with_payload: false,
        with_vector: true
      })
    });
    if (!scrollRes.ok) throw new Error('scroll HTTP ' + scrollRes.status);
    const page = await scrollRes.json();
    const points = (page.result && page.result.points) || [];
    if (!points.length) break;

    for (const pt of points) {
      scanned += 1;
      const n = sparseTermCount(pt);
      if (!pt.sparse_vectors || !pt.sparse_vectors.sparse) {
        missingSparse += 1;
      } else if (n === 0) {
        emptySparse += 1;
      } else {
        withSparse += 1;
        if (!sampleId) {
          sampleId = pt.id;
          sampleTerms = n;
        }
      }
    }

    offset = page.result && page.result.next_page_offset;
    if (offset == null) break;
  }

  console.log('scanned:', scanned);
  console.log('with_sparse_terms:', withSparse);
  console.log('empty_sparse:', emptySparse);
  console.log('missing_sparse_field:', missingSparse);
  if (sampleId) {
    console.log('sample_point_id:', sampleId);
    console.log('sample_active_terms:', sampleTerms);
  }

  if (withSparse === 0) {
    console.error('FAIL: no points with non-empty sparse vectors in sample');
    process.exit(1);
  }
  if (emptySparse > 0 || missingSparse > 0) {
    console.error('FAIL: dense-only points found in sample');
    process.exit(1);
  }
  console.log('OK: sparse vectors present on all sampled points');
}

main().catch((err) => {
  console.error('FAIL:', err.message || err);
  process.exit(1);
});
" "$COLLECTION" "$SCAN_MAX"

#!/usr/bin/env node
/**
 * WP1a-1: route each ingested document's embeddings into its classification's
 * Qdrant collection (rag-unclassified / rag-protected-a/b/c), driven by the
 * authenticated gateway. Follows the patch-flows-preingest.cjs discipline:
 * idempotent, marker-guarded, refuses partial patches — plus a timestamped
 * backup of the flow before any change (CLAUDE.md rule 1).
 *
 * How classification travels (no fetch in function nodes — sandbox rule):
 *
 *   kuloko-api /api/ingest/upload
 *     └─ POST /upload?classification_collection=<coll>&document_id=<uuid>
 *          └─ "extract file"           stashes msg.classification_collection
 *          └─ "route landing" et al.   write it into the existing meta
 *                                      sidecar (rag-files/meta/<name>.json),
 *                                      incl. split-PDF page propagation
 *          └─ poll validator           reads sidecar -> msg field
 *          └─ "accumulate embed (96)"  carries it per batch item
 *          └─ "build qdrant req"       groups points BY COLLECTION (a batch
 *                                      can mix files at different levels) and
 *                                      emits one upsert msg per collection
 *          └─ "qdrant upsert"          PUT .../collections/{{{qdrant_collection}}}/points
 *
 * Files with NO sidecar (operator drops straight into pending/ — Mike's
 * legacy path) keep the exact old behaviour: rag-docs, which is mapped to
 * Unclassified (decisions brief D5). Gateway uploads always carry a
 * collection, so nothing classified can fall through to the default.
 *
 * The disabled rag-code path and the manual editor-inject admin nodes
 * (create/delete rag-docs) are deliberately untouched.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const EXTRACT_ID = "ooo002handlefile";      // "extract file" (POST /upload)
const ROUTELANDING_ID = "ooo006postlanding"; // "route landing (general)"
const SPLITPDF_ID = "ppp001splitpdf";       // "conditional PDF split or queue"
const SPLITMSG_ID = "ppp003splitmsg";       // "format split message"
const POLLVALIDATE_ID = "f6ccd67155eac7a5"; // pending/ poll validator ("function 1")
const CODEVALIDATE_ID = "code006validate";  // pending-code/ validator (disabled poll; kept consistent)
const ACCUMULATE_ID = "aaa001embedbatch";   // "accumulate embed (96)"
const BUILDQDRANT_ID = "aaa004buildqdrant"; // "build qdrant req"
const UPSERT_ID = "aaa005qdrantupsert";     // "qdrant upsert" (http request)

const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
const byId = Object.fromEntries(flows.map((n) => [n.id, n]));
let changed = 0;

function need(id, label) {
  const n = byId[id];
  if (!n) {
    console.error(`patch-flows-classified-ingest: node not found: ${id} (${label})`);
    process.exit(1);
  }
  return n;
}

/** Replace `anchor` with `replacement` in node.func exactly once.
 *  Idempotent via `marker` (a distinctive substring of the replacement);
 *  aborts loudly if neither the marker nor the anchor is present. */
function editFunc(id, label, anchor, replacement, marker) {
  const n = need(id, label);
  if ((n.func || "").includes(marker)) return; // already patched
  if (!(n.func || "").includes(anchor)) {
    console.error(
      `patch-flows-classified-ingest: anchor missing in ${label} — refusing partial patch:\n  ${anchor.split("\n")[0]}`
    );
    process.exit(1);
  }
  n.func = n.func.replace(anchor, replacement);
  changed++;
  console.log(`  patched ${label} (${marker})`);
}

// ── 1. extract file: stash the gateway's query params on the msg ────────────
editFunc(
  EXTRACT_ID, "extract file",
  `msg.document_id = (rawReq.query && rawReq.query.document_id) ? String(rawReq.query.document_id).trim() : '';`,
  `msg.document_id = (rawReq.query && rawReq.query.document_id) ? String(rawReq.query.document_id).trim() : '';
// [wp1a1-classify:qparam] target collection chosen+validated by kuloko-api
const _cc = (rawReq.query && rawReq.query.classification_collection) ? String(rawReq.query.classification_collection).trim() : '';
msg.classification_collection = /^[a-z0-9][a-z0-9-]{0,62}$/.test(_cc) ? _cc : '';`,
  "[wp1a1-classify:qparam]"
);

// ── 2. sidecar writers: include classificationCollection ────────────────────
// 2a. shared writeParentMeta payload line (identical in route-landing,
//     conditional-split and format-split-message; msg is in closure scope).
const PARENTMETA_ANCHOR = `    const payload = { documentId: docId, parentDisplayName: baseName };`;
const PARENTMETA_REPLACEMENT = `    const payload = { documentId: docId, parentDisplayName: baseName };
    if (msg.classification_collection) payload.classificationCollection = msg.classification_collection; /* [wp1a1-classify:parentmeta] */`;
for (const [id, label] of [
  [ROUTELANDING_ID, "route landing (general)"],
  [SPLITPDF_ID, "conditional PDF split or queue"],
  [SPLITMSG_ID, "format split message"],
]) {
  editFunc(id, label, PARENTMETA_ANCHOR, PARENTMETA_REPLACEMENT, "[wp1a1-classify:parentmeta]");
}

// 2b. route landing, non-PDF branch: the inline { documentId } sidecar.
editFunc(
  ROUTELANDING_ID, "route landing (general) [inline sidecar]",
  `fs.writeFileSync(metaDir + '/' + base + '.json', JSON.stringify({ documentId: docId }), 'utf8');`,
  `const _sc = { documentId: docId }; /* [wp1a1-classify:inline] */
            if (msg.classification_collection) _sc.classificationCollection = msg.classification_collection;
            fs.writeFileSync(metaDir + '/' + base + '.json', JSON.stringify(_sc), 'utf8');`,
  "[wp1a1-classify:inline]"
);

// 2c. route landing, .json branch: the file is RENAMED to <stem>.flow.txt and
//     historically got no sidecar at all — a classified .json upload must not
//     fall through to the default collection.
editFunc(
  ROUTELANDING_ID, "route landing (general) [.json branch]",
  `        node.warn('[upload] queued: ' + target);`,
  `        node.warn('[upload] queued: ' + target);
        // [wp1a1-classify:jsonbranch] sidecar keyed by the RENAMED pending name
        try {
          const _mj = {};
          const _dj = (msg.document_id || '').toString().trim();
          if (_dj) _mj.documentId = _dj;
          if (msg.classification_collection) _mj.classificationCollection = msg.classification_collection;
          if (Object.keys(_mj).length) {
            const metaDir = '/mnt/data/shared/rag-files/meta';
            fs.mkdirSync(metaDir, { recursive: true });
            fs.writeFileSync(metaDir + '/' + stem + '.flow.txt.json', JSON.stringify(_mj), 'utf8');
          }
        } catch (_ej) { node.warn('[wp1a1-classify] json sidecar failed: ' + (_ej && _ej.message ? _ej.message : _ej)); }`,
  "[wp1a1-classify:jsonbranch]"
);

// 2d. split-page propagation: pages inherit the parent's collection.
editFunc(
  SPLITMSG_ID, "format split message [page sidecars]",
  `      splitPageCount: splitPageCount > 0 ? splitPageCount : undefined
    });`,
  `      splitPageCount: splitPageCount > 0 ? splitPageCount : undefined,
      classificationCollection: (parentMeta && parentMeta.classificationCollection) || msg.classification_collection || undefined /* [wp1a1-classify:pagemeta] */
    });`,
  "[wp1a1-classify:pagemeta]"
);

// ── 3. poll validators: sidecar -> msg ───────────────────────────────────────
const READER_ANCHOR = `    if (meta && meta.documentId) msg.document_id = meta.documentId;`;
const READER_REPLACEMENT = `    if (meta && meta.documentId) msg.document_id = meta.documentId;
    if (meta && meta.classificationCollection) msg.classification_collection = String(meta.classificationCollection); // [wp1a1-classify:reader]`;
for (const [id, label] of [
  [POLLVALIDATE_ID, "pending poll validator"],
  [CODEVALIDATE_ID, "pending-code validator"],
]) {
  editFunc(id, label, READER_ANCHOR, READER_REPLACEMENT, "[wp1a1-classify:reader]");
}

// ── 4. accumulate embed: carry the collection per batch item ────────────────
editFunc(
  ACCUMULATE_ID, "accumulate embed (96)",
  `  parser: msg._parser /* [pre-ingest:parser] */
};`,
  `  parser: msg._parser /* [pre-ingest:parser] */,
  classification_collection: msg.classification_collection /* [wp1a1-classify:batchitem] */
};`,
  "[wp1a1-classify:batchitem]"
);

// ── 5. build qdrant req: group points by collection, one msg per target ─────
const BUILDQDRANT_FUNC = `delete msg.headers;
let embs = msg.payload.embeddings;
const items = msg._batchItemsMeta || [];
if (!embs || !Array.isArray(embs) || embs.length === 0) {
  const single = msg.payload.embedding;
  if (single && Array.isArray(single) && items.length === 1) {
    embs = [single];
  } else {
    node.error("No embeddings: " + JSON.stringify(msg.payload).slice(0, 200));
    return null;
  }
}
// [ingest-integrity]
// [hybrid-sparse]
// [wp1a1-classify:v2] one embed batch can mix files at different
// classification levels — group points by each document's target collection
// and emit ONE upsert message per collection. The PER-ITEM value (stamped by
// accumulate-embed from each chunk's own msg) is the ONLY authority: the
// batch template message belongs to whichever chunk arrived last, so a
// msg-level fallback here would leak sidecar-less legacy items into that
// file's collection (v1 bug, seen live: Counterpart chunks in
// rag-protected-b). No per-item value => rag-docs, the old behaviour.
const prefix = "rag-docs";
const DEFAULT_COLL = "rag-docs";
const groups = {};
for (let i = 0; i < embs.length; i++) {
  const emb = embs[i];
  const meta = items[i] || items[items.length - 1];
  if (!emb || !Array.isArray(emb)) continue;
  const src = meta.source_file || msg.source_file || "unknown";
  const idx = meta.parts ? meta.parts.index : i;
  const hash = crypto.createHash("sha256").update(prefix + ":" + src + ":" + idx).digest("hex");
  const uid = hash.slice(0, 8) + "-" + hash.slice(8, 12) + "-" + hash.slice(12, 16) + "-" + hash.slice(16, 20) + "-" + hash.slice(20, 32);
  const point = {
    id: uid,
    vector: emb,
    sparse_vectors: {
      sparse: (() => {
        const sp = (msg.sparse_embeddings || [])[i];
        if (sp && Array.isArray(sp.indices) && Array.isArray(sp.values)) return { indices: sp.indices, values: sp.values };
        return { indices: [], values: [] };
      })()
    },
    payload: {
      text: meta.chunk_text,
      source: src,
      chunk_index: idx,
      chunk_type: meta.chunk_type || "fragment",
      parser: meta.parser || msg._parser || "docling" /* [pre-ingest:parser] */
    }
  };
  const docId = meta.document_id || msg.document_id;
  if (docId) point.payload.doc_id = docId;
  const coll = meta.classification_collection || DEFAULT_COLL;
  if (!groups[coll]) groups[coll] = { points: [], items: [] };
  groups[coll].points.push(point);
  groups[coll].items.push(meta);
}
const colls = Object.keys(groups);
if (colls.length === 0) return null;
msg.payload = null;
msg.sparse_embeddings = null;
msg._batchItemsMeta = null;
const outs = [];
for (const coll of colls) {
  const g = groups[coll];
  const m = RED.util.cloneMessage(msg);
  m.qdrant_collection = coll;
  m.payload = { points: g.points };
  m._batchItemsMeta = g.items;
  const lastMeta = g.items.find((mm) => mm.parts && mm.parts.index === mm.parts.count - 1);
  if (lastMeta) {
    m.parts = lastMeta.parts;
    m.filepath = lastMeta.filepath || m.filepath;
    m.processed = lastMeta.processed || m.processed;
    m.source_file = lastMeta.source_file || m.source_file;
  }
  outs.push(m);
}
node.status({ fill: "green", shape: "dot", text: outs.map((m) => m.qdrant_collection + ":" + m.payload.points.length).join(" ") });
return [outs];`;

{
  const n = need(BUILDQDRANT_ID, "build qdrant req");
  // v2 supersedes the v1 grouping (msg-level fallback leak) — replace
  // anything that isn't already v2.
  if (!(n.func || "").includes("[wp1a1-classify:v2]")) {
    // Sanity: the body we replace must still be the one we analysed.
    for (const expected of ['const prefix = "rag-docs";', "_batchItemsMeta"]) {
      if (!(n.func || "").includes(expected)) {
        console.error("patch-flows-classified-ingest: build qdrant req drifted — refusing to replace");
        process.exit(1);
      }
    }
    n.func = BUILDQDRANT_FUNC;
    changed++;
    console.log("  replaced build qdrant req (per-collection grouping, v2)");
  }
}

// ── 6. qdrant upsert: collection from the message (same mustache idiom the
//      query-path search nodes already use) ─────────────────────────────────
{
  const n = need(UPSERT_ID, "qdrant upsert");
  const want = "http://qdrant:6333/collections/{{{qdrant_collection}}}/points";
  if (n.url !== want) {
    if (n.url !== "http://qdrant:6333/collections/rag-docs/points") {
      console.error(`patch-flows-classified-ingest: unexpected upsert URL: ${n.url} — refusing`);
      process.exit(1);
    }
    n.url = want;
    changed++;
    console.log("  patched qdrant upsert URL -> {{{qdrant_collection}}}");
  }
}

if (changed === 0) {
  console.log("patch-flows-classified-ingest: already patched, no changes");
  process.exit(0);
}

// Timestamped backup BEFORE writing (CLAUDE.md rule 1).
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = `${FLOWS_PATH}.bak-classified-ingest-${stamp}`;
fs.copyFileSync(FLOWS_PATH, bak);
console.log(`  backup: ${path.basename(bak)}`);

fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
console.log(`patch-flows-classified-ingest: updated ragtiny.json (${changed} change(s))`);

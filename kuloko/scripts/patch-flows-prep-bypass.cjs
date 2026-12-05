#!/usr/bin/env node
/**
 * WP-P1 — let the ingest flow use a VERIFIED workstation extraction instead
 * of calling Docling (docs/WP-P1_PrepBypass_Kickoff.md, P1-γ/δ/η).
 *
 * kuloko-api (routers/prep.py) verifies a Kuloko Prep submission and, only if
 * every check passes, writes
 *     /mnt/data/shared/rag-files/meta/<name>.prep.json
 *       { md_content, source_sha256, ... }
 * BEFORE forwarding the source through the ordinary /upload path. This patch
 * makes the flow honour it — and nothing else.
 *
 *   function 1 ──▶ [prep check] ─out0(bypass)─▶ extract + chunk (+ OCR retry)
 *                       └────out1(no sidecar / mismatch)──▶ Read file   (unchanged path)
 *
 * [prep check]:
 *   - no sidecar for this filename           -> out1, untouched (every web upload)
 *   - sidecar present: CONSUMED (deleted) at once, whatever happens next, so
 *     it can never apply to a later upload of the same name
 *   - sha256(the pending file it actually picked up) != sidecar.source_sha256
 *                                             -> out1: parse the original
 *   - match -> payload = {document:{filename, md_content}}, out0 into
 *     extract + chunk — the SAME entry the pre-ingest fast path already
 *     uses. Parser tag "prep-docling-text" | "prep-docling-ocr" from the
 *     sidecar's ocr_pass. An OCR-pass result sets _doclingOcrAttempt="ocr"
 *     (final, like the chunker's own OCR pass); a first-pass result leaves it
 *     unset, so thin/empty/placeholder text still retries through Read file
 *     -> Docling: the safe direction.
 *
 * Also patches "conditional PDF split or queue": a PDF with a sidecar is
 * queued whole (the extraction is whole-document), never page-split.
 *
 * Idempotent (stable node id + [prep-bypass] markers). Writes a timestamped
 * backup of ragtiny.json before changing anything (CLAUDE.md §7.4).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const FUNCTION1_ID = "f6ccd67155eac7a5";    // "function 1" (pending pickup)
const READFILE_ID = "7d318716ea34ab0f";     // "Read file"
const EXTRACTCHUNK_ID = "0ef066d25335f7f2"; // "extract + chunk (+ OCR retry)"
const SPLIT_ID = "ppp001splitpdf";          // "conditional PDF split or queue"
const PREPCHECK_ID = "prep001bypasscheck";  // new, stable

const META_DIR = "/mnt/data/shared/rag-files/meta";

const PREPCHECK_FUNC = `// [prep-bypass] WP-P1: use a verified Kuloko Prep extraction, else the normal path.
const metaPath = '${META_DIR}/' + msg.filename + '.prep.json';
if (!fs.existsSync(metaPath)) {
    return [null, msg];
}
let rec = null;
try {
    rec = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
} catch (e) {
    node.warn('[prep-bypass] unreadable sidecar ignored: ' + msg.filename);
}
// Consume once, whatever happens next: a sidecar never outlives its upload.
try { fs.unlinkSync(metaPath); } catch (e) { /* already gone */ }
if (!rec || typeof rec.md_content !== 'string' || typeof rec.source_sha256 !== 'string') {
    return [null, msg];
}
let actual;
try {
    actual = crypto.createHash('sha256').update(fs.readFileSync(msg.filepath)).digest('hex');
} catch (e) {
    node.warn('[prep-bypass] cannot hash pending file, parsing original: ' + msg.filename);
    return [null, msg];
}
if (actual !== rec.source_sha256) {
    node.warn('[prep-bypass] source hash mismatch, parsing original: ' + msg.filename);
    return [null, msg];
}
msg.payload = { document: { filename: msg.filename, md_content: rec.md_content } };
// The client ran the same two-pass rule. An OCR-pass result is final, exactly
// as the chunker treats its own OCR pass; a first-pass result stays 'fast', so
// any thin/empty/placeholder text still retries through Docling (safe side).
if (rec.ocr_pass === true) { msg._doclingOcrAttempt = 'ocr'; }
msg._parser = rec.ocr_pass === true ? 'prep-docling-ocr' : 'prep-docling-text';
node.status({ fill: 'green', shape: 'dot', text: 'prep bypass: ' + msg.filename });
return [msg, null];
`;

const SPLIT_ANCHOR = "\nif (!doSplit) {";
const SPLIT_GUARD =
  "\n// [prep-bypass] a document with a verified workstation extraction is queued whole (WP-P1 P1-eta)\n" +
  "if (fs.existsSync('" + META_DIR + "/' + baseName + '.prep.json')) { doSplit = false; }\n" +
  "if (!doSplit) {";

function main() {
  const raw = fs.readFileSync(FLOWS_PATH, "utf8");
  const flows = JSON.parse(raw);
  const byId = Object.fromEntries(flows.map((n) => [n.id, n]));
  for (const id of [FUNCTION1_ID, READFILE_ID, EXTRACTCHUNK_ID, SPLIT_ID]) {
    if (!byId[id]) { console.error("patch-flows-prep-bypass: node not found:", id); process.exit(1); }
  }
  const fn1 = byId[FUNCTION1_ID];
  const split = byId[SPLIT_ID];
  let changed = 0;

  // 1) the check node (create, or refresh its body/wires)
  const want = {
    id: PREPCHECK_ID, type: "function", z: fn1.z, name: "prep check",
    func: PREPCHECK_FUNC, outputs: 2, noerr: 0, initialize: "", finalize: "",
    libs: [{ var: "fs", module: "fs" }, { var: "crypto", module: "crypto" }],
    x: (fn1.x || 0) + 160, y: (fn1.y || 0) + 60,
    wires: [[EXTRACTCHUNK_ID], [READFILE_ID]],
  };
  const existing = byId[PREPCHECK_ID];
  if (!existing) {
    flows.push(want); changed++;
    console.log("  inserted node", PREPCHECK_ID, "(prep check)");
  } else if (existing.func && existing.func.includes("[video-wait]")) {
    // WP-V5: patch-flows-video-wait.cjs owns this node now (stream hashing,
    // video failure output). Re-running this script must not undo it.
    console.log("  prep check carries [video-wait]; left as it is");
  } else {
    for (const k of ["func", "wires", "libs", "outputs", "z"]) {
      if (JSON.stringify(existing[k]) !== JSON.stringify(want[k])) { existing[k] = want[k]; changed++; }
    }
  }

  // 2) function 1 -> prep check, in place of Read file (other outputs untouched)
  const rewired = fn1.wires.map((out) => out.map((t) => (t === READFILE_ID ? PREPCHECK_ID : t)));
  if (JSON.stringify(rewired) !== JSON.stringify(fn1.wires)) {
    fn1.wires = rewired; changed++;
    console.log("  rewired function 1 -> prep check");
  }

  // 3) whole-document queueing for a PDF with a sidecar
  if (!split.func.includes("[prep-bypass]")) {
    if (split.func.split(SPLIT_ANCHOR).length !== 2) {
      console.error("patch-flows-prep-bypass: split anchor not found exactly once; refusing to guess");
      process.exit(1);
    }
    split.func = split.func.replace(SPLIT_ANCHOR, SPLIT_GUARD); changed++;
    console.log("  guarded conditional PDF split");
  }

  if (!changed) {
    console.log("patch-flows-prep-bypass: already patched, no changes");
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${FLOWS_PATH}.bak-prep-bypass-${stamp}`;
  fs.writeFileSync(backup, raw);
  console.log("  backup:", path.basename(backup));
  // ragtiny.json is pure ASCII (every non-ASCII char stored as a \uXXXX
  // escape). JSON.stringify would unescape them, rewriting unrelated nodes;
  // re-escape so the diff is only this patch's changes.
  const out = JSON.stringify(flows, null, 4).replace(
    /[\u0080-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  fs.writeFileSync(FLOWS_PATH, out + "\n");
  console.log(`patch-flows-prep-bypass: updated ragtiny.json (${changed} change(s))`);
}

main();

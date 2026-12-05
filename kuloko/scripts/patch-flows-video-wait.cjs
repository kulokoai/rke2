#!/usr/bin/env node
"use strict";
/**
 * WP-V5 (V5-γ) — a video waits for its prepared text and never reaches Docling
 * (docs/WP-V5_VideoMoments_Kickoff.md).
 *
 * With video ingest on, kuloko-api forwards a video like any upload, and its
 * video worker (backend/kuloko_api/video_queue.py) later writes
 *     /mnt/data/shared/rag-files/meta/<name>.prep.json   (timed text), or
 *     /mnt/data/shared/rag-files/meta/<name>.video-failed (the reason)
 * This patch makes the flow:
 *
 *  1. function 1 — leave a video in pending/ until one of those exists
 *     ([video-wait], the [image-ingestion-pacing] idiom: return null, the
 *     next poll tick looks again).
 *  2. prep check — hash the pending file BY STREAM, for every file. The P1
 *     version read the whole file (fs.readFileSync): over 2 GiB Node refuses
 *     (ERR_FS_FILE_TOO_LARGE), and under it a whole video sat in Node-RED's
 *     memory while the flow was blocked.
 *     A video with no usable sidecar, a failure marker, or a hash mismatch
 *     goes to the FAILURE path (third output -> "route empty vs fail") with
 *     its reason - never to Read file, which would send it to docling-serve.
 *     The sidecar's `parser`, when present, becomes msg._parser
 *     (prep-video / appliance-video).
 *
 * Run AFTER patch-flows-prep-bypass.cjs and patch-flows-image-ingestion.cjs.
 * patch-flows-prep-bypass.cjs leaves a [video-wait] prep check alone.
 * Idempotent; writes a timestamped backup before changing anything
 * (CLAUDE.md §7.4). Exports patch() for fixture tests.
 */
const fs = require("node:fs");
const path = require("node:path");

const MARKER = "[video-wait]";
const PICKUP = "f6ccd67155eac7a5";      // "function 1" (pending pickup)
const PREP = "prep001bypasscheck";      // "prep check" (WP-P1)
const CHUNK = "0ef066d25335f7f2";       // "extract + chunk (+ OCR retry)"
const READFILE = "7d318716ea34ab0f";    // "Read file"
const FAILROUTE = "eee100routeingestfail"; // "route empty vs fail"
const META = "/mnt/data/shared/rag-files/meta/";
const VIDEO_RE = "/\\.(mp4|mov|avi|mkv|webm)$/i";

const hold = `// ${MARKER} WP-V5: a video waits in pending/ until the video worker has written
// its prepared text (or a failure marker). It is never sent to Docling.
if (${VIDEO_RE}.test(filename) &&
    !fs.existsSync('${META}' + filename + '.prep.json') &&
    !fs.existsSync('${META}' + filename + '.video-failed')) {
    node.status({ fill: 'yellow', shape: 'ring', text: 'video waiting: ' + filename });
    return null;
}

`;
const HOLD_ANCHOR = "\nconst now = Date.now();";

const prepCheck = `// [prep-bypass] WP-P1: use a verified Kuloko Prep extraction, else the normal path.
// ${MARKER} WP-V5: a video is never parsed by Docling. Its sidecar comes from the
// video worker; without a usable one it fails, with the worker's reason.
const META = '${META}';
const isVideo = ${VIDEO_RE}.test(msg.filename || '');
const metaPath = META + msg.filename + '.prep.json';
function failVideo(reason) {
    delete msg._ingestSkipEmpty;
    msg.error = { message: 'Video not prepared: ' + reason };
    node.warn('${MARKER} ' + reason + ': ' + msg.filename);
    return [null, null, msg];
}
if (!fs.existsSync(metaPath)) {
    if (!isVideo) return [null, msg, null];
    let reason = 'no prepared text';
    try {
        const failed = JSON.parse(fs.readFileSync(META + msg.filename + '.video-failed', 'utf8'));
        if (failed && typeof failed.reason === 'string' && failed.reason) reason = failed.reason;
    } catch (e) { /* no marker: the plain reason */ }
    return failVideo(reason);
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
    return isVideo ? failVideo('unreadable prepared text') : [null, msg, null];
}
// ${MARKER} hash by stream: never the whole file in memory (a video can be
// gigabytes; readFileSync refuses over 2 GiB and blocks the flow below it).
const hash = crypto.createHash('sha256');
const stream = fs.createReadStream(msg.filepath);
let settled = false;
function finish(out) {
    if (settled) return;
    settled = true;
    node.send(out);
    if (node.done) node.done();
}
stream.on('data', chunk => hash.update(chunk));
stream.on('error', () => {
    node.warn('[prep-bypass] cannot hash pending file: ' + msg.filename);
    finish(isVideo ? failVideo('the pending file could not be read') : [null, msg, null]);
});
stream.on('end', () => {
    if (hash.digest('hex') !== rec.source_sha256) {
        node.warn('[prep-bypass] source hash mismatch: ' + msg.filename);
        finish(isVideo ? failVideo('the file changed after it was prepared') : [null, msg, null]);
        return;
    }
    msg.payload = { document: { filename: msg.filename, md_content: rec.md_content } };
    // The client ran the same two-pass rule. An OCR-pass result is final, exactly
    // as the chunker treats its own OCR pass; a first-pass result stays 'fast', so
    // any thin/empty/placeholder text still retries through Docling (safe side).
    if (rec.ocr_pass === true) { msg._doclingOcrAttempt = 'ocr'; }
    msg._parser = (typeof rec.parser === 'string' && /^[a-z0-9.:+-]{1,64}$/.test(rec.parser))
        ? rec.parser
        : (rec.ocr_pass === true ? 'prep-docling-ocr' : 'prep-docling-text');
    node.status({ fill: 'green', shape: 'dot', text: 'prep bypass: ' + msg.filename });
    finish([msg, null, null]);
});
return null;
`;

function patch(flows) {
  const byId = new Map(flows.map(n => [n.id, n]));
  for (const id of [PICKUP, PREP, CHUNK, READFILE, FAILROUTE]) {
    if (!byId.has(id)) throw new Error(`patch-flows-video-wait: node not found: ${id}`);
  }
  const pickup = byId.get(PICKUP);
  const prep = byId.get(PREP);
  if (!pickup.func.includes(MARKER)) {
    if (pickup.func.split(HOLD_ANCHOR).length !== 2) {
      throw new Error("patch-flows-video-wait: function 1 anchor not found exactly once; refusing to guess");
    }
    pickup.func = pickup.func.replace(HOLD_ANCHOR, "\n" + hold + HOLD_ANCHOR.slice(1));
  }
  prep.func = prepCheck;
  prep.outputs = 3;
  prep.wires = [[CHUNK], [READFILE], [FAILROUTE]];
  const libs = new Map((prep.libs || []).map(l => [l.var, l]));
  libs.set("fs", { var: "fs", module: "fs" });
  libs.set("crypto", { var: "crypto", module: "crypto" });
  prep.libs = [...libs.values()];
  return flows;
}

function patchFile(filename) {
  const raw = fs.readFileSync(filename, "utf8");
  const flows = JSON.parse(raw);
  const before = JSON.stringify(flows);
  patch(flows);
  if (before === JSON.stringify(flows)) return false;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(`${filename}.bak-video-wait-${stamp}`, raw, { flag: "wx" });
  const output = JSON.stringify(flows, null, 4).replace(
    /[\u0080-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  fs.writeFileSync(filename, output + "\n");
  return true;
}

if (require.main === module) {
  const filename = process.argv[2] || path.resolve(__dirname, "..", "appliance", "ragtiny.json");
  console.log(`video wait: ${patchFile(filename) ? "patched" : "already patched"}`);
}
module.exports = { patch, patchFile };

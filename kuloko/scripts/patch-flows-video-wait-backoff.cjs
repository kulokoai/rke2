#!/usr/bin/env node
"use strict";
/**
 * WP-V5 follow-up: a video waiting for its prepared text is not a failure.
 *
 * Seen on the appliance: while a video waited, the flow ran it through the
 * failure path about once a second. Each pass recorded "Queued" (function 1 ->
 * set callback queued) and "Failed" (on failure -> set callback failed), all on
 * attempt 1. Then kuloko-api failed it as extract_failed at attempt 3, about
 * 8 minutes later. Why:
 *  - prep check (patch-flows-video-wait.cjs) sends a released video with no
 *    prepared text to the FAILURE path. The .video-failed marker is never
 *    consumed, so every later pass fails the same way.
 *  - "on failure: mv to failed" frees BOTH the in-flight lease and the dedupe
 *    key, so the next poll (GENERAL_INGEST_POLL_SEC) picks the file up again.
 *  - kuloko-api's finalize counts extract_failed as transient and counts at
 *    most one attempt per 4-minute window, so the file stays in pending/ for
 *    3 x 4 min.
 *
 * This patch, applied on top of patch-flows-video-wait.cjs:
 *  1. function 1: the [video-wait] hold backs off (2 s, then x1.5 each time,
 *     at most 30 s) and records no event while the video waits. A failure
 *     marker older than the pending file was left by an earlier upload of the
 *     same name. It is removed, never applied to this upload.
 *  2. prep check: a video with neither prepared text nor a failure marker goes
 *     back to waiting, with its leases freed. It never goes to the failure
 *     path. A video that does fail keeps its reason as the failure marker.
 *     kuloko-api's finalize then fails it terminally at once
 *     (backend/kuloko_api/routers/finalize.py). Function 1 leaves the file
 *     alone for 30 s, so one failure records one Queued/Failed pair.
 *
 * Run AFTER patch-flows-video-wait.cjs. That script rewrites the whole prep
 * check, so run this one again after it. Idempotent ([video-wait-backoff]).
 * Writes a timestamped backup before changing anything (CLAUDE.md §7.4).
 * Exports patch() for fixture tests.
 */
const fs = require("node:fs");
const path = require("node:path");

const MARKER = "[video-wait-backoff]";
const VIDEO_WAIT = "[video-wait]";
const PICKUP = "f6ccd67155eac7a5";      // "function 1" (pending pickup)
const PREP = "prep001bypasscheck";      // "prep check"
const META = "/mnt/data/shared/rag-files/meta/";
const VIDEO_RE = "/\\.(mp4|mov|avi|mkv|webm)$/i";
const FIRST_MS = 2000;
const MAX_MS = 30000;

// ── function 1: the hold patch-flows-video-wait.cjs wrote, exactly ──────────
const OLD_HOLD = `// [video-wait] WP-V5: a video waits in pending/ until the video worker has written
// its prepared text (or a failure marker). It is never sent to Docling.
if (${VIDEO_RE}.test(filename) &&
    !fs.existsSync('${META}' + filename + '.prep.json') &&
    !fs.existsSync('${META}' + filename + '.video-failed')) {
    node.status({ fill: 'yellow', shape: 'ring', text: 'video waiting: ' + filename });
    return null;
}
`;

const NEW_HOLD = `// [video-wait] WP-V5: a video waits in pending/ until the video worker has written
// its prepared text (or a failure marker). It is never sent to Docling.
// ${MARKER} Waiting is not a failure and records no event. The check backs off:
// ${FIRST_MS / 1000} s, then x1.5 each time, at most ${MAX_MS / 1000} s (the prep check sets ${MAX_MS / 1000} s after a
// failure). A failure marker older than the pending file was left by an earlier
// upload of this name: it is removed, never applied to this one.
if (${VIDEO_RE}.test(filename)) {
    const vmeta = '${META}' + filename;
    const vmtime = p => { try { return fs.statSync(p).mtimeMs; } catch (e) { return null; } };
    const vwaits = flow.get('videoWait') || {};
    const vfile = vmtime(msg.filepath);
    let vwait = vwaits[msg.filepath];
    if (vwait && vwait.mtime !== vfile) vwait = null;   // a new upload of this name
    if (vwait && Date.now() < vwait.next) return null;  // backing off
    let vfailed = fs.existsSync(vmeta + '.video-failed');
    if (vfailed) {
        const vmark = vmtime(vmeta + '.video-failed');
        if (vmark !== null && vfile !== null && vmark < vfile) {
            try { fs.unlinkSync(vmeta + '.video-failed'); } catch (e) { /* already gone */ }
            node.warn('${MARKER} removed a failure marker left by an earlier upload: ' + filename);
            vfailed = false;
        }
    }
    if (!vfailed && !fs.existsSync(vmeta + '.prep.json')) {
        const delay = vwait ? Math.min(Math.round(vwait.delay * 1.5), ${MAX_MS}) : ${FIRST_MS};
        vwaits[msg.filepath] = { mtime: vfile, delay: delay, next: Date.now() + delay };
        for (const k of Object.keys(vwaits)) {
            if (k !== msg.filepath && !fs.existsSync(k)) delete vwaits[k];
        }
        flow.set('videoWait', vwaits);
        node.status({ fill: 'yellow', shape: 'ring', text: 'video waiting: ' + filename });
        return null;
    }
    if (vwaits[msg.filepath]) {
        delete vwaits[msg.filepath];
        flow.set('videoWait', vwaits);
    }
}
`;

// ── prep check: the two pieces of patch-flows-video-wait.cjs's version ───────
const OLD_FAIL = `function failVideo(reason) {
    delete msg._ingestSkipEmpty;
    msg.error = { message: 'Video not prepared: ' + reason };
    node.warn('${VIDEO_WAIT} ' + reason + ': ' + msg.filename);
    return [null, null, msg];
}
`;

const NEW_FAIL = `// ${MARKER} A video fails once, and finally. Its reason is kept as the failure
// marker: kuloko-api's finalize fails a video that has one at once, never as a
// transient retry. Function 1 leaves the file alone for ${MAX_MS / 1000} s.
function videoClock(delay) {
    const waits = flow.get('videoWait') || {};
    let mtime = null;
    try { mtime = fs.statSync(msg.filepath).mtimeMs; } catch (e) { /* gone */ }
    waits[msg.filepath] = { mtime: mtime, delay: delay, next: Date.now() + delay };
    flow.set('videoWait', waits);
}
function failVideo(reason, fromMarker) {
    delete msg._ingestSkipEmpty;
    msg.error = { message: 'Video not prepared: ' + reason };
    node.warn('${VIDEO_WAIT} ' + reason + ': ' + msg.filename);
    if (!fromMarker) {
        const marker = META + msg.filename + '.video-failed';
        const tmp = META + '.' + msg.filename + '.video-failed.' + Date.now() + '.tmp';
        try {
            fs.writeFileSync(tmp, JSON.stringify({ reason: reason, at: Date.now() / 1000 }));
            fs.renameSync(tmp, marker);
        } catch (e) {
            node.warn('${MARKER} the failure could not be recorded: ' + msg.filename);
        }
    }
    videoClock(${MAX_MS});
    return [null, null, msg];
}
`;

const OLD_NO_SIDECAR = `if (!fs.existsSync(metaPath)) {
    if (!isVideo) return [null, msg, null];
    let reason = 'no prepared text';
    try {
        const failed = JSON.parse(fs.readFileSync(META + msg.filename + '.video-failed', 'utf8'));
        if (failed && typeof failed.reason === 'string' && failed.reason) reason = failed.reason;
    } catch (e) { /* no marker: the plain reason */ }
    return failVideo(reason);
}
`;

const NEW_NO_SIDECAR = `if (!fs.existsSync(metaPath)) {
    if (!isVideo) return [null, msg, null];
    const failedPath = META + msg.filename + '.video-failed';
    if (fs.existsSync(failedPath)) {
        let reason = 'the video could not be prepared';
        try {
            const failed = JSON.parse(fs.readFileSync(failedPath, 'utf8'));
            if (failed && typeof failed.reason === 'string' && failed.reason) reason = failed.reason;
        } catch (e) { /* unreadable marker: the plain reason */ }
        return failVideo(reason, true);
    }
    // ${MARKER} Nothing to apply yet, so the video is still waiting. That is not a
    // failure. Free this pass's leases so that function 1 holds the video
    // (recording nothing) and releases it once its prepared text or failure
    // marker exists.
    const lease = msg._ingestInflightPath || msg.filepath;
    const active = flow.get('ingestInflightActive') || {};
    delete active[lease];
    flow.set('ingestInflightActive', active);
    const seen = flow.get('ingestDedupeSeen') || {};
    delete seen[(msg._ingestDedupePrefix || 'general') + ':' + lease];
    flow.set('ingestDedupeSeen', seen);
    videoClock(${FIRST_MS});
    node.warn('${MARKER} not prepared yet, still waiting: ' + msg.filename);
    return [null, null, null];
}
`;

function replaceOnce(text, from, to, what) {
  const parts = text.split(from);
  if (parts.length !== 2) {
    throw new Error(`patch-flows-video-wait-backoff: ${what} anchor not found exactly once; refusing to guess`);
  }
  return parts[0] + to + parts[1];
}

function patch(flows) {
  const byId = new Map(flows.map(n => [n.id, n]));
  for (const id of [PICKUP, PREP]) {
    if (!byId.has(id)) throw new Error(`patch-flows-video-wait-backoff: node not found: ${id}`);
  }
  const pickup = byId.get(PICKUP);
  const prep = byId.get(PREP);
  for (const n of [pickup, prep]) {
    if (typeof n.func !== "string" || !n.func.includes(VIDEO_WAIT)) {
      throw new Error(`patch-flows-video-wait-backoff: ${n.name} has no ${VIDEO_WAIT}; run patch-flows-video-wait.cjs first`);
    }
  }
  if (!pickup.func.includes(MARKER)) {
    pickup.func = replaceOnce(pickup.func, OLD_HOLD, NEW_HOLD, "function 1 hold");
  }
  if (!prep.func.includes(MARKER)) {
    let func = replaceOnce(prep.func, OLD_FAIL, NEW_FAIL, "prep check failVideo");
    func = replaceOnce(func, OLD_NO_SIDECAR, NEW_NO_SIDECAR, "prep check no-sidecar");
    prep.func = func;
  }
  return flows;
}

function patchFile(filename) {
  const raw = fs.readFileSync(filename, "utf8");
  const flows = JSON.parse(raw);
  const before = JSON.stringify(flows);
  patch(flows);
  if (before === JSON.stringify(flows)) return false;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(`${filename}.bak-video-wait-backoff-${stamp}`, raw, { flag: "wx" });
  const output = JSON.stringify(flows, null, 4).replace(
    /[\u0080-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  fs.writeFileSync(filename, output + "\n");
  return true;
}

if (require.main === module) {
  const filename = process.argv[2] || path.resolve(__dirname, "..", "appliance", "ragtiny.json");
  console.log(`video wait backoff: ${patchFile(filename) ? "patched" : "already patched"}`);
}
// The anchors are exported so tests can rebuild the pre-patch flow from the repo's.
module.exports = { patch, patchFile, MARKER, anchors: { OLD_HOLD, NEW_HOLD } };

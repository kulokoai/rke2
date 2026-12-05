"use strict";
// node --test tests/video_wait_backoff_flow.test.cjs
// WP-V5 follow-up: scripts/patch-flows-video-wait-backoff.cjs on top of
// scripts/patch-flows-video-wait.cjs, against the repo's flow. The patched node
// code runs on a temporary stand-in for the shared volume and on a fake clock.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const videoWait = require("../scripts/patch-flows-video-wait.cjs");
const backoff = require("../scripts/patch-flows-video-wait-backoff.cjs");

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, "../appliance/ragtiny.json"), "utf8"));
const byId = (flows, id) => flows.find(n => n.id === id);
const PICKUP = "f6ccd67155eac7a5";
// The flow as patch-flows-video-wait.cjs leaves it, whether or not the repo's
// flow already carries this patch: video-wait rewrites the prep check whole, and
// function 1's original hold is put back here.
const waited = () => {
  const flows = videoWait.patch(structuredClone(seed));
  const pickupNode = byId(flows, PICKUP);
  pickupNode.func = pickupNode.func.split(backoff.anchors.NEW_HOLD).join(backoff.anchors.OLD_HOLD);
  return flows;
};
const fresh = () => backoff.patch(waited());
const PREP = "prep001bypasscheck";
const FAILED = "eee101prepfailed";
const SHARED = "/mnt/data/shared/rag-files";
const PENDING = name => `${SHARED}/pending/${name}`;

function volume() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kuloko-video-backoff-"));
  for (const d of ["pending", "meta", "failed"]) fs.mkdirSync(path.join(root, d));
  const map = p => (typeof p === "string" && p.startsWith(SHARED)) ? root + p.slice(SHARED.length) : p;
  const vfs = {
    existsSync: p => fs.existsSync(map(p)),
    statSync: p => fs.statSync(map(p)),
    readFileSync: (p, ...a) => fs.readFileSync(map(p), ...a),
    writeFileSync: (p, ...a) => fs.writeFileSync(map(p), ...a),
    renameSync: (a, b) => fs.renameSync(map(a), map(b)),
    unlinkSync: p => fs.unlinkSync(map(p)),
    createReadStream: p => fs.createReadStream(map(p)),
    openSync: (p, ...a) => fs.openSync(map(p), ...a),
    fstatSync: fs.fstatSync, readSync: fs.readSync, closeSync: fs.closeSync,
  };
  const at = rel => path.join(root, rel);
  const put = (rel, data) => fs.writeFileSync(at(rel), data);
  // Set a file's mtime, in seconds relative to now (negative = older).
  const age = (rel, seconds) => {
    const t = new Date(Date.now() + seconds * 1000);
    fs.utimesSync(at(rel), t, t);
  };
  return { root, vfs, put, age, at, exists: rel => fs.existsSync(at(rel)) };
}

function node() {
  const n = { warnings: [], statuses: [], sent: [], doneCalls: 0 };
  n.warn = m => n.warnings.push(m);
  n.status = s => n.statuses.push(s);
  n.send = m => n.sent.push(m);
  n.done = () => { n.doneCalls += 1; };
  return n;
}

function store() {
  const state = new Map();
  return { state, get: k => state.get(k), set: (k, v) => state.set(k, v) };
}

const env = { get: () => undefined };
function run(flows, id, msg, vfs, n, flow) {
  const fn = new Function("msg", "env", "node", "fs", "crypto", "flow", byId(flows, id).func);
  return fn(msg, env, n || node(), vfs, crypto, flow);
}

// The prep check answers asynchronously when it hashes; resolve with its output.
async function prepCheck(flows, msg, vfs, flow) {
  const n = node();
  const returned = run(flows, PREP, msg, vfs, n, flow);
  if (returned !== null) return { out: returned, n };
  for (let i = 0; i < 200 && !n.sent.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(n.sent.length, 1, "exactly one answer");
  return { out: n.sent[0], n };
}

// A fake clock for Date.now(), the only time source the patched code reads.
function withClock(fn) {
  const real = Date.now;
  const clock = { t: real() };
  Date.now = () => clock.t;
  const restore = () => { Date.now = real; };
  try {
    const result = fn(clock);
    if (result && typeof result.then === "function") return result.finally(restore);
    restore();
    return result;
  } catch (e) {
    restore();
    throw e;
  }
}

const sha = data => crypto.createHash("sha256").update(data).digest("hex");
const pickup = (flows, name, vfs, flow, n) => run(flows, PICKUP, { payload: name }, vfs, n, flow);

test("the patch applies on top of video-wait, touches only two nodes, and is idempotent", () => {
  const before = waited();
  for (const id of [PICKUP, PREP]) {
    assert.ok(!byId(before, id).func.includes("[video-wait-backoff]"), `${id}: a true pre-patch baseline`);
  }
  const once = backoff.patch(structuredClone(before));
  const changed = once.filter((n, i) => JSON.stringify(n) !== JSON.stringify(before[i])).map(n => n.id);
  assert.deepEqual(changed.sort(), [PICKUP, PREP].sort());
  for (const id of [PICKUP, PREP]) {
    const a = byId(before, id), b = byId(once, id);
    assert.deepEqual({ ...a, func: "" }, { ...b, func: "" }, `${id}: only func changes`);
    assert.ok(b.func.includes("[video-wait-backoff]"));
    assert.ok(b.func.includes("[video-wait]"), "the deploy check's marker stays");
  }
  assert.deepEqual(backoff.patch(structuredClone(once)), once);
});

test("the patch refuses a flow that video-wait has not patched", () => {
  const flows = [
    { id: PICKUP, name: "function 1", func: "return msg;" },
    { id: PREP, name: "prep check", func: "return [null, msg, null];" },
  ];
  assert.throws(() => backoff.patch(flows), /run patch-flows-video-wait\.cjs first/);
});

test("positive control: a video whose prepared text is already there does not wait", async () => {
  await withClock(async () => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "the video bytes");
    v.put("meta/clip.mp4.prep.json", JSON.stringify({
      md_content: "Video: clip.mp4\n\n[00:00:39] Text on screen: VAN 4471\n",
      source_sha256: sha("the video bytes"), ocr_pass: true, parser: "prep-video" }));
    const msg = pickup(flows, "clip.mp4", v.vfs, flow);
    assert.notEqual(msg, null, "released at the first look");
    assert.deepEqual(flow.get("videoWait") || {}, {}, "no wait recorded");
    const { out } = await prepCheck(flows, msg, v.vfs, flow);
    assert.equal(out[1], null);
    assert.equal(out[2], null);
    assert.match(out[0].payload.document.md_content, /VAN 4471/);
    assert.equal(out[0]._parser, "prep-video");
  });
});

test("waiting records nothing, backs off from 2 s to at most 30 s, and a document never waits", () => {
  withClock(clock => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "video");
    const delays = [];
    for (let i = 0; i < 10; i++) {
      const n = node();
      assert.equal(pickup(flows, "clip.mp4", v.vfs, flow, n), null);
      assert.match(n.statuses.at(-1).text, /video waiting/);
      assert.deepEqual(n.warnings, [], "waiting writes no warning");
      const w = flow.get("videoWait")[PENDING("clip.mp4")];
      delays.push(w.delay);
      assert.equal(w.next, clock.t + w.delay);
      // Between looks the hold does not even look.
      clock.t += w.delay - 1;
      const between = node();
      assert.equal(pickup(flows, "clip.mp4", v.vfs, flow, between), null);
      assert.deepEqual(between.statuses, [], "backing off: no look");
      clock.t += 1;
    }
    assert.deepEqual(delays, [2000, 3000, 4500, 6750, 10125, 15188, 22782, 30000, 30000, 30000]);
    // Nothing claimed while waiting: no lease, no dedupe key.
    assert.equal((flow.get("ingestInflightActive") || {})[PENDING("clip.mp4")], undefined);
    assert.equal((flow.get("ingestDedupeSeen") || {})["general:" + PENDING("clip.mp4")], undefined);

    v.put("pending/report.pdf", "pdf");
    const doc = pickup(flows, "report.pdf", v.vfs, flow);
    assert.equal(doc.filename, "report.pdf");
    assert.equal(flow.get("videoWait")[PENDING("report.pdf")], undefined);
  });
});

test("the good case: prepared text written at 8 s is picked up within a few seconds, with no failure", () => {
  withClock(clock => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "video");
    const start = clock.t;
    let released = null;
    for (let s = 0; s <= 60 && !released; s++) {
      clock.t = start + s * 1000;
      if (s === 8) v.put("meta/clip.mp4.prep.json", "{}");
      const msg = pickup(flows, "clip.mp4", v.vfs, flow);
      if (msg) released = { s, msg };
    }
    assert.ok(released, "released");
    assert.ok(released.s >= 8 && released.s <= 12, `released at ${released.s} s`);
    assert.equal(flow.get("videoWait")[PENDING("clip.mp4")], undefined, "the wait is cleared");
  });
});

test("a failure marker fails the video once: one Queued/Failed pair, not one per poll", () => {
  withClock(clock => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "video");
    v.put("meta/clip.mp4.video-failed", JSON.stringify({ reason: "the video service is unavailable (ConnectError)" }));
    v.age("pending/clip.mp4", -60);   // the marker is newer than the upload: it is this upload's
    const start = clock.t;
    let queued = 0, failed = 0;
    // Old kuloko-api, or one that cannot be reached: the file stays in pending/.
    for (let s = 0; s <= 60; s++) {
      clock.t = start + s * 1000;
      const msg = pickup(flows, "clip.mp4", v.vfs, flow);
      if (!msg) continue;
      queued += 1;               // function 1 -> set callback queued
      const out = run(flows, PREP, msg, v.vfs, node(), flow);
      assert.equal(out[0], null);
      assert.equal(out[1], null, "never Read file, never Docling");
      assert.match(out[2].error.message, /Video not prepared: the video service is unavailable/);
      failed += 1;               // on failure -> set callback failed
      run(flows, FAILED, out[2], v.vfs, node(), flow);   // frees its lease and dedupe key
    }
    // At 0, 30 and 60 s: paced, where the unpatched flow failed it every poll.
    assert.equal(queued, 3);
    assert.equal(failed, 3);
    assert.ok(v.exists("meta/clip.mp4.video-failed"), "the worker's marker is kept for finalize");
  });
});

test("with kuloko-api finalizing at once, a failed video records exactly one Failed", () => {
  withClock(clock => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "video");
    v.put("meta/clip.mp4.video-failed", JSON.stringify({ reason: "the video service is unavailable (ConnectError)" }));
    v.age("pending/clip.mp4", -60);
    const start = clock.t;
    let failed = 0;
    for (let s = 0; s <= 120; s++) {
      clock.t = start + s * 1000;
      if (!v.exists("pending/clip.mp4")) break;
      const msg = pickup(flows, "clip.mp4", v.vfs, flow);
      if (!msg) continue;
      const out = run(flows, PREP, msg, v.vfs, node(), flow);
      failed += out[2] ? 1 : 0;
      run(flows, FAILED, out[2], v.vfs, node(), flow);
      // finalize.py: a marker makes extract_failed terminal; the file moves to failed/.
      fs.renameSync(v.at("pending/clip.mp4"), v.at("failed/clip.mp4"));
    }
    assert.equal(failed, 1);
  });
});

test("a failure marker older than the pending file is an earlier upload's: removed, never applied", () => {
  withClock(() => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "the new upload");
    v.put("meta/clip.mp4.video-failed", JSON.stringify({ reason: "from the last upload" }));
    v.age("meta/clip.mp4.video-failed", -600);
    const n = node();
    assert.equal(pickup(flows, "clip.mp4", v.vfs, flow, n), null, "still waiting");
    assert.equal(v.exists("meta/clip.mp4.video-failed"), false, "the stale marker is gone");
    assert.match(n.warnings.join("\n"), /\[video-wait-backoff\] removed a failure marker left by an earlier upload: clip\.mp4/);
  });
});

test("a re-upload of the same name starts its wait afresh", () => {
  withClock(clock => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "first");
    v.age("pending/clip.mp4", -100);
    for (let i = 0; i < 8; i++) {
      pickup(flows, "clip.mp4", v.vfs, flow);
      clock.t = flow.get("videoWait")[PENDING("clip.mp4")].next;
    }
    assert.equal(flow.get("videoWait")[PENDING("clip.mp4")].delay, 30000);
    v.put("pending/clip.mp4", "second");   // a new upload: a new mtime
    v.put("meta/clip.mp4.prep.json", "{}");
    assert.notEqual(pickup(flows, "clip.mp4", v.vfs, flow), null, "not held by the old upload's clock");
  });
});

test("a video released with nothing to apply goes back to waiting: no failure, leases freed", () => {
  withClock(clock => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "video");
    const fp = PENDING("clip.mp4");
    flow.set("ingestInflightActive", { [fp]: clock.t, "/other": clock.t });
    flow.set("ingestDedupeSeen", { ["general:" + fp]: clock.t, "general:/other": clock.t });
    const n = node();
    const out = run(flows, PREP, { filename: "clip.mp4", filepath: fp, payload: fp,
      _ingestInflightPath: fp, _ingestDedupePrefix: "general" }, v.vfs, n, flow);
    assert.deepEqual(out, [null, null, null], "nothing on any output: not the failure path");
    assert.deepEqual(Object.keys(flow.get("ingestInflightActive")), ["/other"]);
    assert.deepEqual(Object.keys(flow.get("ingestDedupeSeen")), ["general:/other"]);
    assert.equal(flow.get("videoWait")[fp].delay, 2000);
    assert.equal(v.exists("meta/clip.mp4.video-failed"), false, "waiting is not recorded as a failure");
    assert.match(n.warnings.join("\n"), /not prepared yet, still waiting/);
  });
});

test("prepared text that cannot be used fails once and leaves its reason as the marker", async () => {
  await withClock(async () => {
    const flows = fresh();
    const v = volume();
    const flow = store();
    v.put("pending/clip.mp4", "bytes");
    v.put("meta/clip.mp4.prep.json", JSON.stringify({ md_content: "x", source_sha256: sha("other") }));
    const { out } = await prepCheck(flows, { filename: "clip.mp4", filepath: PENDING("clip.mp4"),
      payload: "clip.mp4" }, v.vfs, flow);
    assert.equal(out[1], null);
    assert.match(out[2].error.message, /changed after it was prepared/);
    const marker = JSON.parse(fs.readFileSync(v.at("meta/clip.mp4.video-failed"), "utf8"));
    assert.equal(marker.reason, "the file changed after it was prepared");
    assert.equal(v.exists("meta/clip.mp4.prep.json"), false, "the sidecar is consumed");
    assert.deepEqual(fs.readdirSync(v.at("meta")), ["clip.mp4.video-failed"], "no temp file left");
    assert.equal(flow.get("videoWait")[PENDING("clip.mp4")].delay, 30000);
  });
});

test("documents keep the P1 behaviour and never touch the video clock", async () => {
  const flows = fresh();
  const v = volume();
  v.put("pending/report.pdf", "pdf bytes");
  // No flow context at all: a document's path must not need one.
  const { out } = await prepCheck(flows, { filename: "report.pdf", filepath: PENDING("report.pdf"),
    payload: "report.pdf" }, v.vfs, undefined);
  assert.deepEqual([out[0], out[2]], [null, null]);
  assert.equal(out[1].filename, "report.pdf");
});

test("patchFile backs up once and the second run writes nothing", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kuloko-video-backoff-file-"));
  const file = path.join(directory, "flows.json");
  const raw = JSON.stringify(waited(), null, 4) + "\n";
  fs.writeFileSync(file, raw);
  assert.equal(backoff.patchFile(file), true);
  const backups = fs.readdirSync(directory).filter(name => name.includes(".bak-video-wait-backoff-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(directory, backups[0]), "utf8"), raw);
  const after = fs.readFileSync(file, "utf8");
  assert.equal(backoff.patchFile(file), false);
  assert.equal(fs.readFileSync(file, "utf8"), after);
  assert.equal(fs.readdirSync(directory).length, 2);
});

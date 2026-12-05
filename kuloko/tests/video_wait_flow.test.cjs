"use strict";
// node --test tests/video_wait_flow.test.cjs
// WP-V5: scripts/patch-flows-video-wait.cjs against the repo's flow, with the
// patched node code run on a temporary stand-in for the shared volume.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { patch } = require("../scripts/patch-flows-video-wait.cjs");

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, "../appliance/ragtiny.json"), "utf8"));
const fresh = () => patch(structuredClone(seed));
const byId = (flows, id) => flows.find(n => n.id === id);
const PICKUP = "f6ccd67155eac7a5";
const PREP = "prep001bypasscheck";
const SHARED = "/mnt/data/shared/rag-files";

function volume() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kuloko-video-wait-"));
  for (const d of ["pending", "meta"]) fs.mkdirSync(path.join(root, d));
  const map = p => (typeof p === "string" && p.startsWith(SHARED)) ? root + p.slice(SHARED.length) : p;
  const vfs = {
    existsSync: p => fs.existsSync(map(p)),
    readFileSync: (p, ...a) => fs.readFileSync(map(p), ...a),
    unlinkSync: p => fs.unlinkSync(map(p)),
    createReadStream: p => fs.createReadStream(map(p)),
    openSync: (p, ...a) => fs.openSync(map(p), ...a),
    fstatSync: fs.fstatSync, readSync: fs.readSync, closeSync: fs.closeSync,
  };
  const put = (rel, data) => fs.writeFileSync(path.join(root, rel), data);
  return { root, vfs, put, exists: rel => fs.existsSync(path.join(root, rel)) };
}

function node() {
  const n = { warnings: [], statuses: [], sent: [], doneCalls: 0 };
  n.warn = m => n.warnings.push(m);
  n.status = s => n.statuses.push(s);
  n.send = m => n.sent.push(m);
  n.done = () => { n.doneCalls += 1; };
  return n;
}

const env = { get: () => undefined };
function store() {
  const state = new Map();
  return { get: k => state.get(k), set: (k, v) => state.set(k, v) };
}

function run(flows, id, msg, vfs, n) {
  const fn = new Function("msg", "env", "node", "fs", "crypto", "flow", byId(flows, id).func);
  return fn(msg, env, n, vfs, crypto, store());
}

// The prep check answers asynchronously when it hashes; resolve with its output.
async function prepCheck(flows, msg, vfs) {
  const n = node();
  const returned = run(flows, PREP, msg, vfs, n);
  if (returned !== null) return { out: returned, n };
  for (let i = 0; i < 200 && !n.sent.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(n.sent.length, 1, "exactly one answer");
  assert.equal(n.doneCalls, 1);
  return { out: n.sent[0], n };
}

const pending = name => ({ filename: name, filepath: `${SHARED}/pending/${name}`,
                           payload: name, document_id: "d-1" });
const sha = data => crypto.createHash("sha256").update(data).digest("hex");

test("the patch applies to the repo's flow, rewires the prep check, and is idempotent", () => {
  const once = fresh();
  const prep = byId(once, PREP);
  assert.equal(prep.outputs, 3);
  assert.deepEqual(prep.wires, [["0ef066d25335f7f2"], ["7d318716ea34ab0f"], ["eee100routeingestfail"]]);
  assert.ok(byId(once, PICKUP).func.includes("[video-wait]"));
  assert.ok(!prep.func.includes("readFileSync(msg.filepath)"), "no whole-file read");
  assert.ok(prep.func.includes("createReadStream(msg.filepath)"));
  assert.deepEqual(patch(structuredClone(once)), once);
});

test("function 1 holds a video until its prepared text or failure marker exists", () => {
  const flows = fresh();
  const v = volume();
  v.put("pending/clip.mp4", "video");
  let n = node();
  assert.equal(run(flows, PICKUP, { payload: "clip.mp4" }, v.vfs, n), null);
  assert.match(n.statuses.at(-1).text, /video waiting/);
  for (const marker of ["clip.mp4.prep.json", "clip.mp4.video-failed"]) {
    const w = volume();
    w.put("pending/clip.mp4", "video");
    w.put(`meta/${marker}`, "{}");
    n = node();
    const out = run(flows, PICKUP, { payload: "clip.mp4" }, w.vfs, n);
    assert.notEqual(out, null, `released by ${marker}`);
    assert.ok(!n.statuses.some(s => /video waiting/.test(s.text || "")));
  }
  // A document is never held.
  const d = volume();
  d.put("pending/report.pdf", "pdf");
  n = node();
  assert.notEqual(run(flows, PICKUP, { payload: "report.pdf" }, d.vfs, n), null);
});

test("a video with its prepared text is indexed from it, with its parser", async () => {
  const flows = fresh();
  const v = volume();
  v.put("pending/clip.mp4", "the video bytes");
  v.put("meta/clip.mp4.prep.json", JSON.stringify({
    md_content: "Video: clip.mp4\n\n[00:00:39] Text on screen: VAN 4471\n",
    source_sha256: sha("the video bytes"), ocr_pass: true, parser: "prep-video" }));
  const { out } = await prepCheck(flows, pending("clip.mp4"), v.vfs);
  assert.equal(out[1], null);
  assert.equal(out[2], null);
  assert.equal(out[0].payload.document.md_content.includes("VAN 4471"), true);
  assert.equal(out[0]._parser, "prep-video");
  assert.equal(out[0]._doclingOcrAttempt, "ocr");   // final: never retried through Docling
  assert.equal(v.exists("meta/clip.mp4.prep.json"), false, "consumed");
});

test("a video never goes to Read file: no text, a failure marker, or a changed file all fail it", async () => {
  const flows = fresh();
  let v = volume();
  v.put("pending/clip.mp4", "bytes");
  let { out } = await prepCheck(flows, pending("clip.mp4"), v.vfs);
  assert.equal(out[0], null);
  assert.equal(out[1], null);
  assert.match(out[2].error.message, /no prepared text/);

  v = volume();
  v.put("pending/clip.mp4", "bytes");
  v.put("meta/clip.mp4.video-failed", JSON.stringify({ reason: "the video service is unavailable" }));
  ({ out } = await prepCheck(flows, pending("clip.mp4"), v.vfs));
  assert.match(out[2].error.message, /the video service is unavailable/);
  assert.equal(out[1], null);

  v = volume();
  v.put("pending/clip.mp4", "bytes");
  v.put("meta/clip.mp4.prep.json", JSON.stringify({ md_content: "x", source_sha256: sha("other") }));
  ({ out } = await prepCheck(flows, pending("clip.mp4"), v.vfs));
  assert.match(out[2].error.message, /changed after it was prepared/);
  assert.equal(out[1], null);
});

test("documents keep the P1 behaviour: no sidecar or a mismatch goes to Read file", async () => {
  const flows = fresh();
  let v = volume();
  v.put("pending/report.pdf", "pdf bytes");
  let { out } = await prepCheck(flows, pending("report.pdf"), v.vfs);
  assert.deepEqual([out[0], out[2]], [null, null]);
  assert.equal(out[1].filename, "report.pdf");

  v = volume();
  v.put("pending/report.pdf", "pdf bytes");
  v.put("meta/report.pdf.prep.json", JSON.stringify({ md_content: "x", source_sha256: sha("nope") }));
  ({ out } = await prepCheck(flows, pending("report.pdf"), v.vfs));
  assert.equal(out[1].filename, "report.pdf");

  v = volume();
  v.put("pending/report.pdf", "pdf bytes");
  v.put("meta/report.pdf.prep.json", JSON.stringify({
    md_content: "the text", source_sha256: sha("pdf bytes"), ocr_pass: false }));
  ({ out } = await prepCheck(flows, pending("report.pdf"), v.vfs));
  assert.equal(out[0]._parser, "prep-docling-text");
  assert.equal(out[0]._doclingOcrAttempt, undefined);
});

test("the stream hash equals the whole-file hash on a multi-megabyte file", async () => {
  const flows = fresh();
  const v = volume();
  const big = crypto.randomBytes(9 * 1024 * 1024 + 7);
  v.put("pending/big.mp4", big);
  v.put("meta/big.mp4.prep.json", JSON.stringify({
    md_content: "Video: big.mp4\n", source_sha256: sha(big), ocr_pass: true, parser: "appliance-video" }));
  const { out } = await prepCheck(flows, pending("big.mp4"), v.vfs);
  assert.equal(out[0]._parser, "appliance-video");
});

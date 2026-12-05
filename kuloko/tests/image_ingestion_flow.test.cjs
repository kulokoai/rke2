"use strict";
// node --test tests/image_ingestion_flow.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { patch, patchFile } = require("../scripts/patch-flows-image-ingestion.cjs");
const seed = JSON.parse(fs.readFileSync(path.join(__dirname, "../appliance/ragtiny.json"), "utf8"));
const fresh = () => patch(structuredClone(seed));
const byId = (flows, id) => flows.find(n => n.id === id);
const env = { get: () => undefined };
const node = { warn() {}, status() {} };
function run(flows, id, msg, vars = env, filesystem = fs, flow = undefined) {
  const fn = new Function("msg", "env", "node", "fs", "crypto", "flow", byId(flows, id).func);
  return fn(msg, vars, node, filesystem, crypto, flow);
}
const image = () => ({
  filename: "diagram.PNG",
  filepath: "/mnt/data/shared/rag-files/pending/diagram.PNG",
  payload: "/mnt/data/shared/rag-files/pending/diagram.PNG",
  document_id: "document-id", classification_collection: "rag-protected-b",
  _parser: "docling-ocr",
});
function admission() {
  const state = new Map();
  const flow = { get: key => state.get(key), set: (key, value) => state.set(key, value) };
  const filesystem = { existsSync: name => !name.endsWith(".json") };
  const flows = fresh();
  const admit = (filename, vars = env) =>
    run(flows, "f6ccd67155eac7a5", { payload: filename }, vars, filesystem, flow);
  const finalize = payload => run(flows, "nf003check", { statusCode: 200, payload },
    env, filesystem, flow);
  return { state, admit, finalize };
}

test("batch images wait on disk without claiming dedupe or in-flight leases", () => {
  const { state, admit, finalize } = admission();
  const first = admit("100.jpg");
  assert.equal(first.filename, "100.jpg");
  for (const filename of ["99.jpg", "98.JPEG", "97.png", "96.PNG"]) {
    assert.equal(admit(filename), null);
    assert.equal(state.get("ingestInflightActive")[image().filepath.replace("diagram.PNG", filename)], undefined);
    assert.equal(state.get("ingestDedupeSeen")["general:" + image().filepath.replace("diagram.PNG", filename)], undefined);
  }
  finalize({ terminal_paths: [first.filepath] });
  assert.equal(admit("99.jpg").filename, "99.jpg");
});

test("transient image failures release capacity while retaining retry pacing", () => {
  const { state, admit, finalize } = admission();
  const first = admit("100.jpg");
  finalize({ retry_paths: [first.filepath] });
  assert.equal(state.get("ingestInflightActive")[first.filepath], undefined);
  assert.ok(state.get("ingestDedupeSeen")["general:" + first.filepath]);
  assert.equal(admit("100.jpg"), null);
  assert.equal(admit("99.jpg").filename, "99.jpg");
});

test("image pacing leaves non-images, code paths and disabled enrichment unchanged", () => {
  const { state, admit } = admission();
  state.set("ingestInflightActive", {
    "/mnt/data/shared/rag-files/pending-code/source.png": Date.now(),
  });
  assert.equal(admit("100.jpg").filename, "100.jpg");
  assert.equal(admit("report.pdf").filename, "report.pdf");
  assert.equal(admit("99.jpg", {
    get: key => key === "IMAGE_INGEST_ENABLED" ? "0" : undefined,
  }).filename, "99.jpg");
});

test("expired image leases do not permanently block pending images", () => {
  const { state, admit } = admission();
  state.set("ingestInflightActive", {
    "/mnt/data/shared/rag-files/pending/old.jpg": Date.now() - 26 * 60 * 1000,
  });
  assert.equal(admit("99.jpg").filename, "99.jpg");
});

test("missing image pacing anchor rejects the patch before mutation", () => {
  const flows = structuredClone(seed);
  const pickup = byId(flows, "f6ccd67155eac7a5");
  pickup.func = pickup.func.replace(/\/\/ \[image-ingestion-pacing\][\s\S]*?(?=const ttlMs)/, "")
    .replace("const ttlMs = parseInt(", "const ttlMs = Number.parseInt(");
  const snapshot = JSON.stringify(flows);
  assert.throws(() => patch(flows), /pacing anchor missing/);
  assert.equal(JSON.stringify(flows), snapshot);
});

test("JPG and JPEG visual descriptions are requested without OCR text", () => {
  for (const extension of ["jpg", "jpeg", "JPG", "JPEG"]) {
    const filename = `photo.${extension}`;
    const msg = { ...image(), filename,
      filepath: `/mnt/data/shared/rag-files/pending/${filename}` };
    assert.equal(run(fresh(), "image_ingest_build", msg, env, mockFs())[0], msg);
    assert.equal(msg.url, "http://pre-ingest:8090/v1/describe-image");
    assert.ok(Buffer.isBuffer(msg.payload));
  }
});
const mockFs = (size = 8) => ({
  openSync: () => 1, fstatSync: () => ({ size }), closeSync() {},
  readSync(fd, buffer) { buffer.fill(1, 0, size); return size; },
});

test("patch is idempotent and preserves callbacks and prep branches", () => {
  const flows = fresh();
  const snapshot = JSON.stringify(flows);
  patch(flows);
  assert.equal(JSON.stringify(flows), snapshot);
  assert.deepEqual(byId(flows, "f6ccd67155eac7a5").wires,
    [["image_ingest_build", "cb_set_queued"]]);
  assert.deepEqual(byId(flows, "image_ingest_apply").wires, [["prep001bypasscheck"]]);
  // WP-V5 (patch-flows-video-wait.cjs): a third output, failure, for a video
  // that has no prepared text; it never goes to Read file.
  assert.deepEqual(byId(flows, "prep001bypasscheck").wires,
    [["0ef066d25335f7f2"], ["7d318716ea34ab0f"], ["eee100routeingestfail"]]);
  assert.deepEqual(byId(flows, "image_ingest_catch").scope, ["image_ingest_http"]);
});

test("patch creates an exact backup and no second write", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kuloko-image-flow-"));
  try {
    const file = path.join(directory, "flows.json");
    // Remove this patch when testing against an already-generated seed.
    const flows = structuredClone(seed);
    const pickup = byId(flows, "f6ccd67155eac7a5");
    pickup.wires = pickup.wires.map(out => out.map(id =>
      id === "image_ingest_build" ? "prep001bypasscheck" : id));
    const minimal = flows.filter(n => !n.id.startsWith("image_ingest_"));
    // A marker in the chunker is fine: wiring and added nodes still change.
    const raw = JSON.stringify(minimal);
    fs.writeFileSync(file, raw);
    assert.equal(patchFile(file), true);
    const backups = fs.readdirSync(directory).filter(name => name.includes(".bak-"));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(directory, backups[0]), "utf8"), raw);
    assert.equal(patchFile(file), false);
    assert.equal(fs.readdirSync(directory).length, 2);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("all patched function nodes compile and wires resolve", () => {
  const flows = fresh();
  const ids = new Set(flows.map(n => n.id));
  for (const flow of flows.filter(n => n.id.startsWith("image_ingest_") || n.id === "0ef066d25335f7f2")) {
    if (flow.func) new Function("msg", "env", "node", "fs", flow.func);
    for (const out of flow.wires) for (const target of out) assert.ok(ids.has(target));
  }
});

test("unsupported prerequisite wiring fails before mutation", () => {
  const flows = structuredClone(seed);
  byId(flows, "f6ccd67155eac7a5").wires = [["unknown"]];
  const snapshot = JSON.stringify(flows);
  assert.throws(() => patch(flows), /anchor missing/);
  assert.equal(JSON.stringify(flows), snapshot);
});

test("existing image flows upgrade once and reject missing retry anchors atomically", () => {
  const flows = fresh();
  const chunk = byId(flows, "0ef066d25335f7f2");
  const stripRetry = () => {
    const start = chunk.func.indexOf("// [image-ingestion-retry-empty]");
    const end = chunk.func.indexOf("if (!text.trim()) {", start);
    chunk.func = chunk.func.slice(0, start) + chunk.func.slice(end);
  };
  stripRetry();
  patch(flows);
  assert.match(chunk.func, /\[image-ingestion-retry-empty\]/);
  const snapshot = JSON.stringify(flows);
  patch(flows);
  assert.equal(JSON.stringify(flows), snapshot);
  stripRetry();
  chunk.func = chunk.func.replace("if (!text.trim()) {", "if (text.trim() === '') {");
  const invalid = JSON.stringify(flows);
  assert.throws(() => patch(flows), /empty-retry anchor missing/);
  assert.equal(JSON.stringify(flows), invalid);
});

test("non-images and disabled enrichment bypass unchanged", () => {
  const flows = fresh();
  for (const filename of ["report.pdf", "notes.md", "archive.zip"]) {
    const msg = { filename, payload: "original" };
    assert.deepEqual(run(flows, "image_ingest_build", msg), [null, msg]);
    assert.deepEqual(msg, { filename, payload: "original" });
  }
  const msg = image();
  const before = structuredClone(msg);
  assert.deepEqual(run(flows, "image_ingest_build", msg,
    { get: key => key === "IMAGE_INGEST_ENABLED" ? "0" : undefined }), [null, msg]);
  assert.deepEqual(msg, before);
});

test("request reads bounded bytes and rejects oversized images and wrong paths", () => {
  const flows = fresh();
  const msg = image();
  const result = run(flows, "image_ingest_build", msg, env, mockFs());
  assert.equal(result[0], msg);
  assert.ok(Buffer.isBuffer(msg.payload));
  assert.equal(msg.url, "http://pre-ingest:8090/v1/describe-image");
  assert.equal(msg.requestTimeout, 136000);
  const large = image();
  assert.equal(run(flows, "image_ingest_build", large, env, mockFs(30 * 1024 * 1024))[1], large);
  const invalid = { ...image(), filepath: "/etc/passwd" };
  assert.equal(run(flows, "image_ingest_build", invalid, env, mockFs())[1], invalid);
});

for (const failure of [false, true, "invalid", "oversized"]) {
  test(`HTTP result restores source and security metadata (${failure || "success"})`, () => {
    const flows = fresh();
    const msg = image();
    msg.headers = { original: "header" };
    const before = structuredClone(msg);
    run(flows, "image_ingest_build", msg, env, mockFs());
    msg.statusCode = failure === true ? 503 : 200;
    msg.payload = failure === "invalid" ? {} : {
      ok: true, model: "qwen2.5vl:3b",
      description: failure === "oversized" ? "x".repeat(6001) : "Two routers.",
    };
    if (failure === true) msg.error = { message: "network error" };
    msg.responseUrl = "http://pre-ingest:8090/v1/describe-image";
    run(flows, "image_ingest_apply", msg);
    for (const [key, value] of Object.entries(before)) assert.deepEqual(msg[key], value);
    assert.equal(msg._imageOriginal, undefined);
    assert.equal(msg.error, undefined);
    assert.equal(msg.statusCode, undefined);
    assert.equal(msg.responseUrl, undefined);
    assert.equal(msg._imageDescription, failure ? undefined : "Two routers.");
    // Never send a second description request on the same message.
    assert.equal(run(flows, "image_ingest_build", msg)[1], msg);
  });
}

test("OCR text and description are indexed under the original source", () => {
  const flows = fresh();
  const msg = { ...image(), _imageDescription: "Two routers linked by a switch.",
    _imageVisionModel: "qwen2.5vl:3b", _doclingOcrAttempt: "ocr",
    payload: { md_content: "Router A, Switch B, Router C." } };
  const result = run(flows, "0ef066d25335f7f2", msg);
  assert.equal(result[0], msg);
  assert.match(msg.payload[0].t, /Router A/);
  assert.match(msg.payload[0].t, /AI-generated/);
  assert.match(msg.payload[0].t, /Two routers/);
  assert.equal(msg.source_file, "diagram.PNG");
  assert.equal(msg.classification_collection, "rag-protected-b");
  assert.equal(msg._parser, "docling-ocr+vision:qwen2.5vl:3b");
});

test("textless and placeholder-only final images can use valid descriptions", () => {
  for (const text of ["", "<!-- image -->", "![figure](data:image/png;base64,AAAA)"]) {
    const msg = { ...image(), _doclingOcrAttempt: "ocr", _imageDescription: "A server rack.",
      _imageVisionModel: "qwen2.5vl:3b", payload: { md_content: text } };
    const result = run(fresh(), "0ef066d25335f7f2", msg);
    assert.equal(result[0], msg);
    assert.match(msg.payload[0].t, /A server rack/);
    assert.doesNotMatch(msg.payload[0].t, /image omitted|base64/);
    assert.equal(msg._ingestSkipEmpty, undefined);
  }
});

test("descriptions do not suppress OCR retries or duplicate on final pass", () => {
  const flows = fresh();
  for (const text of ["", "thin text", "<!-- image -->"]) {
    const msg = { ...image(), _imageDescription: "A network diagram.",
      _imageVisionModel: "qwen2.5vl:3b", payload: { md_content: text } };
    const retry = run(flows, "0ef066d25335f7f2", msg);
    assert.equal(retry[1], msg);
    assert.equal(msg._imageDescription, "A network diagram.");
    msg.payload = { md_content: text };
    const result = run(flows, "0ef066d25335f7f2", msg);
    assert.equal(result[0], msg);
    assert.equal(msg.payload[0].t.split("A network diagram.").length, 2);
    assert.equal(msg._imageDescription, undefined);
  }
});

test("verified workstation extraction retains enrichment and source identity", async () => {
  const flows = fresh();
  const bytes = Buffer.from("source");
  const rec = { source_sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    md_content: "Workstation OCR text", ocr_pass: true };
  const { Readable } = require("node:stream");
  const filesystem = {
    existsSync: () => true, unlinkSync() {},
    readFileSync: (name, encoding) => encoding ? JSON.stringify(rec) : bytes,
    // WP-V5: the prep check hashes the pending file by stream.
    createReadStream: () => Readable.from([bytes]),
  };
  const msg = { ...image(), _imageDescription: "A rising chart.", _imageVisionModel: "qwen2.5vl:3b" };
  const sent = [];
  const answering = { warn() {}, status() {}, send: out => sent.push(out), done() {} };
  const fn = new Function("msg", "env", "node", "fs", "crypto", "flow",
    byId(flows, "prep001bypasscheck").func);
  assert.equal(fn(msg, env, answering, filesystem, crypto, undefined), null);
  for (let i = 0; i < 200 && !sent.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], msg);
  assert.equal(run(flows, "0ef066d25335f7f2", msg)[0], msg);
  assert.match(msg.payload[0].t, /Workstation OCR text/);
  assert.match(msg.payload[0].t, /A rising chart/);
  assert.equal(msg._parser, "prep-docling-ocr+vision:qwen2.5vl:3b");
  assert.equal(msg.document_id, "document-id");
});

for (const reason of ["busy", "timeout", "model_unavailable", "invalid_response"]) {
  test(`empty OCR after ${reason} uses bounded extraction retry, not skip-empty`, () => {
    const flows = fresh();
    for (const text of ["", "<!-- image -->", "![figure](data:image/jpeg;base64,AAAA)"]) {
      const msg = image();
      run(flows, "image_ingest_build", msg, env, mockFs());
      msg.statusCode = 200;
      msg.payload = { ok: false, reason };
      run(flows, "image_ingest_apply", msg);
      // The normal OCR pass still runs before deciding to retry the whole file.
      msg.payload = { md_content: text };
      assert.equal(run(flows, "0ef066d25335f7f2", msg)[1], msg);
      msg.payload = { md_content: text };
      assert.equal(run(flows, "0ef066d25335f7f2", msg)[2], msg);
      assert.equal(msg._ingestSkipEmpty, undefined);
      assert.match(msg.error.message, /Visual extraction/);
      assert.equal(run(flows, "eee100routeingestfail", msg)[1], msg);
      run(flows, "nf005failreport", msg);
      assert.equal(msg.payload.items[0].outcome, "extract_failed");
      assert.equal(msg.payload.items[0].filepath, image().filepath);
    }
  });
}

test("network failures and unavailable endpoints retry even with two-pass OCR disabled", () => {
  for (const statusCode of [undefined, 404, 503]) {
    const flows = fresh();
    const msg = image();
    run(flows, "image_ingest_build", msg, env, mockFs());
    msg.statusCode = statusCode;
    msg.payload = "untrusted upstream body";
    if (statusCode === undefined) msg.error = { message: "connection reset" };
    run(flows, "image_ingest_apply", msg);
    assert.equal(msg._imageEnrichmentFailure, "unavailable");
    msg.payload = { md_content: "" };
    assert.equal(run(flows, "0ef066d25335f7f2", msg,
      { get: key => key === "DOCLING_TWO_PASS_OCR" ? "0" : undefined })[2], msg);
    assert.equal(msg._ingestSkipEmpty, undefined);
    assert.doesNotMatch(msg.error.message, /untrusted|connection reset/);
  }
});

test("useful OCR still indexes when visual extraction is busy", () => {
  const msg = { ...image(), _imageEnrichmentFailure: "busy", _doclingOcrAttempt: "ocr",
    payload: { md_content: "Router A connects to switch B." } };
  assert.equal(run(fresh(), "0ef066d25335f7f2", msg)[0], msg);
  assert.match(msg.payload[0].t, /Router A/);
});

test("successful visual extraction clears a previous transient failure", () => {
  const flows = fresh();
  const msg = { ...image(), _imageEnrichmentFailure: "busy" };
  run(flows, "image_ingest_build", msg, env, mockFs());
  msg.statusCode = 200;
  msg.payload = { ok: true, description: "A network diagram.", model: "qwen2.5vl:3b" };
  run(flows, "image_ingest_apply", msg);
  assert.equal(msg._imageEnrichmentFailure, undefined);
  msg._doclingOcrAttempt = "ocr";
  msg.payload = { md_content: "" };
  assert.equal(run(flows, "0ef066d25335f7f2", msg)[0], msg);
  assert.match(msg.payload[0].t, /A network diagram/);
});

test("permanent visual rejections retain ordinary no-content behavior", () => {
  for (const reason of ["disabled", "invalid_image", "too_large"]) {
    const flows = fresh();
    const msg = image();
    run(flows, "image_ingest_build", msg, env, mockFs());
    msg.statusCode = reason === "too_large" ? 413 : 200;
    msg.payload = { ok: false, reason };
    run(flows, "image_ingest_apply", msg);
    assert.equal(msg._imageEnrichmentFailure, undefined);
    msg._doclingOcrAttempt = "ocr";
    msg.payload = { md_content: "" };
    assert.equal(run(flows, "0ef066d25335f7f2", msg)[2], msg);
    assert.equal(msg._ingestSkipEmpty, true);
  }
});

test("without a description, no-content and non-image behavior are unchanged", () => {
  const flows = fresh();
  const empty = { ...image(), _doclingOcrAttempt: "ocr", payload: { md_content: "" } };
  assert.equal(run(flows, "0ef066d25335f7f2", empty)[2], empty);
  assert.equal(empty._ingestSkipEmpty, true);
  const original = { ...image(), filename: "report.pdf", payload: { md_content: "Long text ".repeat(20) } };
  const comparison = structuredClone(original);
  const patched = run(flows, "0ef066d25335f7f2", original);
  const baseline = byId(seed, "0ef066d25335f7f2");
  new Function("msg", "env", "node", baseline.func)(comparison, env, node);
  assert.equal(patched[0], original);
  assert.deepEqual(original, comparison);
});

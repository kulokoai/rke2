#!/usr/bin/env node
"use strict";

// Run after the existing pre-ingest/prep patches. No fetch in Node-RED's
// sandbox: use its core HTTP node. Export patch() for isolated fixture tests.
const fs = require("node:fs");
const path = require("node:path");
const MARKER = "[image-ingestion]";
const PICKUP = "f6ccd67155eac7a5";
const PREP = "prep001bypasscheck";
const CHUNK = "0ef066d25335f7f2";
const BUILD = "image_ingest_build";
const HTTP = "image_ingest_http";
const APPLY = "image_ingest_apply";
const CATCH = "image_ingest_catch";
const pacing = `// [image-ingestion-pacing] leave excess images on disk, before dedupe/admission.
// One image pipeline at a time matches the sidecar's default vision capacity.
// Existing finalization/failure release and lease expiry free this slot.
if ((env.get("IMAGE_INGEST_ENABLED") || "1").toString() !== "0" &&
    /\\.(png|jpe?g)$/i.test(filename) &&
    Object.keys(active).some(fp =>
        fp.startsWith("/mnt/data/shared/rag-files/pending/") && /\\.(png|jpe?g)$/i.test(fp))) {
    node.status({ fill: 'yellow', shape: 'ring', text: 'waiting for image capacity' });
    return null;
}

`;

const build = `// ${MARKER} describe standalone images once, before either parser path.
if ((env.get("IMAGE_INGEST_ENABLED") || "1").toString() === "0" ||
    !/\\.(png|jpe?g)$/i.test(msg.filename || "") || msg._imageEnrichmentAttempted) {
    return [null, msg];
}
msg._imageEnrichmentAttempted = true;
const maxBytes = Number(env.get("IMAGE_INGEST_MAX_BYTES") || 20971520);
if (!Number.isFinite(maxBytes) || maxBytes <= 0 ||
    msg.filepath !== "/mnt/data/shared/rag-files/pending/" + msg.filename) {
    return [null, msg];
}
let bytes;
let fd;
try {
    fd = fs.openSync(msg.filepath, "r");
    const size = fs.fstatSync(fd).size;
    if (size <= 0 || size > maxBytes) return [null, msg];
    bytes = Buffer.alloc(size + 1);
    const read = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (read !== size) return [null, msg];
    bytes = bytes.subarray(0, read);
} catch (_) {
    node.warn("${MARKER} image unavailable; using OCR");
    return [null, msg];
} finally {
    if (fd !== undefined) fs.closeSync(fd);
}
// Save only HTTP-mutated properties, never copy req/res or document contents.
msg._imageOriginal = {};
for (const key of ["payload", "url", "method", "headers", "requestTimeout",
                   "statusCode", "responseUrl", "responseCookies", "redirectList", "error"]) {
    msg._imageOriginal[key] = { present: Object.prototype.hasOwnProperty.call(msg, key), value: msg[key] };
}
msg.payload = bytes;
msg.url = (env.get("PRE_INGEST_URL") || "http://pre-ingest:8090").toString().replace(/\\/$/, "") + "/v1/describe-image";
msg.method = "POST";
msg.headers = { "Content-Type": "application/octet-stream" };
const seconds = Number(env.get("IMAGE_INGEST_TIMEOUT_SECONDS") || 120);
const queue = Number(env.get("IMAGE_INGEST_QUEUE_SECONDS") || 1);
msg.requestTimeout = (seconds + queue + 15) * 1000;
return [msg, null];`;

const apply = `// ${MARKER} both HTTP failures and normal responses restore the source message.
const result = msg.payload;
delete msg._imageEnrichmentFailure;
const accepted = !msg.error && Number(msg.statusCode) === 200 &&
    result && result.ok === true && typeof result.description === "string" &&
    result.description.trim() && typeof result.model === "string" &&
    result.model.length > 0 && result.model.length <= 200;
if (accepted && result.description.length <= Number(env.get("IMAGE_INGEST_MAX_CHARS") || 6000)) {
    msg._imageDescription = result.description.trim();
    msg._imageVisionModel = result.model.replace(/[\\r\\n]/g, " ");
} else {
    // Retain only fixed reason codes, never upstream response bodies.
    const permanent = ["disabled", "invalid_image", "too_large"];
    const reason = !msg.error && Number(msg.statusCode) < 500 &&
        result && permanent.includes(result.reason) ? result.reason :
        (result && result.reason === "busy" ? "busy" : "unavailable");
    if (!permanent.includes(reason)) msg._imageEnrichmentFailure = reason;
    node.warn("${MARKER} visual description unavailable (" + reason + "); using OCR");
}
const original = msg._imageOriginal || {};
for (const [key, saved] of Object.entries(original)) {
    if (saved.present) msg[key] = saved.value;
    else delete msg[key];
}
delete msg._imageOriginal;
return msg;`;

const merge = `// ${MARKER} retain the OCR retry decision before adding generated text.
// Function declarations are hoisted: reuse the chunker's existing hollow rule.
if (typeof msg._imageDescription === "string" && msg._imageDescription.trim()) {
    const ocrText = text.replace(/data:image\\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\\r\\n]+/g, "[image omitted]");
    const hollow = !ocrText.trim() || ux3IsPlaceholderOnly(ocrText);
    const needsRetry = hollow || ocrText.trim().length < minChars;
    if (!(twoPass && attempt !== "ocr" && needsRetry)) {
        const caption = msg._imageDescription.trim();
        text = (hollow ? "" : ocrText.trim()) +
            "\\n\\nVisual description (AI-generated; verify against the original image):\\n" +
            caption;
        msg._parser = (msg._parser || "docling") + "+vision:" + msg._imageVisionModel;
        delete msg._imageDescription;
        delete msg._imageVisionModel;
    }
}

`;

const retryEmpty = `// [image-ingestion-retry-empty] empty OCR is not a completed visual extraction.
// Use native-finalize's paced, bounded extract_failed retries on transient errors.
if (msg._imageEnrichmentFailure &&
    /\\.(png|jpe?g)$/i.test(filename) &&
    (!twoPass || attempt === "ocr")) {
    const visible = text.replace(/data:image\\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\\r\\n]+/g, "[image omitted]");
    if (!visible.trim() || ux3IsPlaceholderOnly(visible)) {
        delete msg._ingestSkipEmpty;
        msg.error = { message: "Visual extraction " + msg._imageEnrichmentFailure +
            " and OCR returned no text" };
        node.warn("${MARKER} retrying empty image after transient visual extraction failure: " + filename);
        return [null, null, msg];
    }
}

`;

function patch(flows) {
  const byId = new Map(flows.map(n => [n.id, n]));
  for (const id of [PICKUP, PREP, CHUNK]) {
    if (!byId.has(id)) throw new Error(`Missing prerequisite flow node: ${id}`);
  }
  const pickup = byId.get(PICKUP);
  const chunk = byId.get(CHUNK);
  // Validate all anchors before mutation; fail rather than ship a partial patch.
  const pacingAnchor = "const ttlMs = parseInt(";
  if (!pickup.func.includes("[image-ingestion-pacing]") &&
      pickup.func.split(pacingAnchor).length !== 2) {
    throw new Error("Image ingestion pacing anchor missing");
  }
  if (!pickup.wires.some(out => out.includes(PREP) || out.includes(BUILD))) {
    throw new Error("Image ingestion pickup wiring anchor missing");
  }
  if (!chunk.func.includes(MARKER) &&
      (chunk.func.split("if (!text.trim()) {").length !== 2 ||
       !chunk.func.includes("function ux3IsPlaceholderOnly("))) {
    throw new Error("Image ingestion chunk/hollow anchor missing");
  }
  if (!chunk.func.includes("[image-ingestion-retry-empty]") &&
      (chunk.func.split("if (!text.trim()) {").length !== 2 ||
       !chunk.func.includes("function ux3IsPlaceholderOnly("))) {
    throw new Error("Image ingestion empty-retry anchor missing");
  }
  const z = pickup.z;
  const func = (id, name, body, outputs, wires, x, y, libs = []) => ({
    id, type: "function", z, name, func: body, outputs, noerr: 0,
    initialize: "", finalize: "", libs, wires, x, y,
  });
  const nodes = [
    func(BUILD, "image description request", build, 2, [[HTTP], [PREP]], 1060, 220,
      [{ var: "fs", module: "fs" }]),
    { id: HTTP, type: "http request", z, name: "local image description",
      method: "POST", ret: "obj", paytoqs: "ignore", url: "", tls: "",
      persist: false, proxy: "", insecureHTTPParser: false, authType: "",
      senderr: false, headers: [], x: 1280, y: 220, wires: [[APPLY]] },
    func(APPLY, "apply image description", apply, 1, [[PREP]], 1500, 220),
    { id: CATCH, type: "catch", z, name: "image description fallback",
      scope: [HTTP], uncaught: false, x: 1280, y: 280, wires: [[APPLY]] },
  ];
  for (const want of nodes) {
    const existing = byId.get(want.id);
    if (existing) Object.assign(existing, want);
    else flows.push(want);
  }
  pickup.wires = pickup.wires.map(out => out.map(id => id === PREP ? BUILD : id));
  if (!pickup.func.includes("[image-ingestion-pacing]")) {
    pickup.func = pickup.func.replace(pacingAnchor, pacing + pacingAnchor);
  }
  if (!chunk.func.includes(MARKER)) {
    chunk.func = chunk.func.replace("if (!text.trim()) {", merge + "if (!text.trim()) {");
  }
  if (!chunk.func.includes("[image-ingestion-retry-empty]")) {
    chunk.func = chunk.func.replace("if (!text.trim()) {", retryEmpty + "if (!text.trim()) {");
  }
  return flows;
}

function patchFile(filename) {
  const raw = fs.readFileSync(filename, "utf8");
  const flows = JSON.parse(raw);
  const before = JSON.stringify(flows);
  patch(flows);
  if (before === JSON.stringify(flows)) return false;
  // Backup before changing the source; preserve the flow's ASCII escape style.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(`${filename}.bak-image-ingestion-${stamp}`, raw, { flag: "wx" });
  const output = JSON.stringify(flows, null, 4).replace(
    /[\u0080-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  fs.writeFileSync(filename, output + "\n");
  return true;
}

if (require.main === module) {
  const filename = process.argv[2] || path.resolve(__dirname, "..", "appliance", "ragtiny.json");
  console.log(`image ingestion: ${patchFile(filename) ? "patched" : "already patched"}`);
}
module.exports = { patch, patchFile };

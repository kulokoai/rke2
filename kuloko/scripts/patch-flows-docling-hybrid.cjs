#!/usr/bin/env node
/**
 * Hybrid Docling ingest: fast text extract first, OCR retry for thin/empty PDFs.
 *
 * Tunable via container env (auto/16-node-red.yaml):
 *   DOCLING_TWO_PASS_OCR=1          — 1=two-pass (default), 0=single hybrid pass (do_ocr true)
 *   DOCLING_OCR_RETRY_MIN_CHARS=80  — min chars on fast pass before OCR retry
 *
 * Idempotent — safe to run from deploy.sh before seeding the ConfigMap.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const TAB = "46cb20a269d8ac49";

const MULTIPART_NODE_ID = "51bbf359af917365";
const EXTRACT_CHUNK_NODE_ID = "0ef066d25335f7f2";
const READ_FILE_NODE_ID = "7d318716ea34ab0f";
const VALIDATE_GENERAL_ID = "f6ccd67155eac7a5";

const MULTIPART_FUNC = `const attempt = (msg._doclingOcrAttempt || "fast").toString();
const twoPass = (env.get("DOCLING_TWO_PASS_OCR") || "1").toString() !== "0";
const doOcr = twoPass ? (attempt === "ocr") : true;
const options = {
  to_formats: ["md"],
  do_ocr: doOcr,
  force_ocr: false,
  ocr_engine: "easyocr",
  ocr_lang: ["en"],
  pdf_backend: "dlparse_v2",
  table_mode: "fast",
  do_table_structure: true
};
const optionsJson = JSON.stringify(options);
const boundary = "----FormBoundary" + Math.random().toString(36).substr(2);

const header = Buffer.from(
    \`--\${boundary}\\r\\n\` +
    \`Content-Disposition: form-data; name="files"; filename="\${msg.filename}"\\r\\n\` +
    \`Content-Type: application/octet-stream\\r\\n\\r\\n\`
);

const footer = Buffer.from(
    \`\\r\\n--\${boundary}\\r\\n\` +
    \`Content-Disposition: form-data; name="options"\\r\\n\\r\\n\` +
    optionsJson +
    \`\\r\\n--\${boundary}--\\r\\n\`
);

msg.payload = Buffer.concat([header, msg.payload, footer]);
msg.headers = { "Content-Type": \`multipart/form-data; boundary=\${boundary}\` };
node.status({
  fill: doOcr ? "yellow" : "blue",
  shape: "dot",
  text: twoPass ? ("docling " + attempt) : "docling hybrid"
});
return msg;`;

const EXTRACT_CHUNK_FUNC = `const p = msg.payload || {};
let doc = p.document || p.doc || p;

if (!doc) {
    node.warn("No document object in payload; keys=" + JSON.stringify(Object.keys(p)));
    return [null, null, msg];
}

const filename = doc.filename || msg.filename || "unknown";
const minChars = parseInt((env.get("DOCLING_OCR_RETRY_MIN_CHARS") || "80").toString(), 10);
const twoPass = (env.get("DOCLING_TWO_PASS_OCR") || "1").toString() !== "0";
const attempt = (msg._doclingOcrAttempt || "fast").toString();

let text = doc.md_content || doc.text || doc.content || "";
text = (text || "").toString();

function routeOcrRetry(reason) {
    node.warn("[docling] " + reason + ", OCR retry: " + filename);
    msg._doclingOcrAttempt = "ocr";
    msg.payload = msg.filepath;
    delete msg.task_id;
    delete msg.url;
    delete msg.headers;
    return [null, msg, null];
}

if (!text.trim()) {
    if (twoPass && attempt !== "ocr") {
        return routeOcrRetry("no text on fast pass");
    }
    // [ingest-skip-empty] blank pages are not ingestion failures
    node.warn("[ingest-skip-empty] no extractable text: " + filename);
    msg._ingestSkipEmpty = true;
    return [null, null, msg];
}

text = text.replace(/data:image\\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\\r\\n]+/g, "[image omitted]");

if (twoPass && attempt !== "ocr" && text.trim().length < minChars) {
    return routeOcrRetry("thin text (" + text.trim().length + " < " + minChars + ") on fast pass");
}

msg.source_file = filename;

text = text
  .replace(/\\r\\n/g, "\\n")
  .replace(/\\n{3,}/g, "\\n\\n")
  .trim();

const MAX = 1800;
const OVERLAP = 200;
const blocks = text.split(/\\n\\n+/).map(b => b.trim()).filter(Boolean);

function pushWithOverlap(out, chunk) {
  const c = chunk.trim();
  if (!c) return;
  if (!out.length) { out.push(c); return; }
  const prev = out[out.length - 1];
  const tail = prev.slice(Math.max(0, prev.length - OVERLAP));
  out.push((tail + "\\n" + c).trim());
}

if (text.length <= 8000) {
  const smallChunks = [];
  let cur = "";
  for (const b of blocks) {
    const next = cur ? (cur + "\\n\\n" + b) : b;
    if (next.length <= MAX) { cur = next; continue; }
    if (cur) { pushWithOverlap(smallChunks, cur); cur = ""; }
    if (b.length > MAX) {
      for (let i = 0; i < b.length; i += (MAX - OVERLAP)) {
        pushWithOverlap(smallChunks, b.slice(i, i + MAX));
      }
    } else { cur = b; }
  }
  if (cur) pushWithOverlap(smallChunks, cur);
  const full = { t: text, full: true };
  const fragments = smallChunks.map(c => ({ t: c, full: false }));
  msg.payload = [full, ...fragments];
  node.warn("Dual: 1 full + " + fragments.length + " fragments from " + filename + " (" + text.length + " chars, pass=" + attempt + ")");
  return [msg, null, null];
}

const chunks = [];
let cur = "";
for (const b of blocks) {
  const next = cur ? (cur + "\\n\\n" + b) : b;
  if (next.length <= MAX) { cur = next; continue; }
  if (cur) { pushWithOverlap(chunks, cur); cur = ""; }
  if (b.length > MAX) {
    for (let i = 0; i < b.length; i += (MAX - OVERLAP)) {
      pushWithOverlap(chunks, b.slice(i, i + MAX));
    }
  } else { cur = b; }
}
if (cur) pushWithOverlap(chunks, cur);
msg.payload = chunks.map(c => ({ t: c, full: false }));
node.warn("Chunks: " + chunks.length + " from " + filename + " (pass=" + attempt + ")");
return [msg, null, null];`;

const VALIDATE_CLEAR_ATTEMPT_SNIPPET = `delete msg._doclingOcrAttempt;
delete msg.task_id;
`;

function patchValidateFunc(existingFunc) {
  if (existingFunc.includes("delete msg._doclingOcrAttempt")) {
    return existingFunc;
  }
  const marker = "msg.filename = filename;";
  if (!existingFunc.includes(marker)) {
    return null;
  }
  return existingFunc.replace(marker, marker + "\n" + VALIDATE_CLEAR_ATTEMPT_SNIPPET);
}

function main() {
  if (!fs.existsSync(FLOWS_PATH)) {
    console.error("patch-flows-docling-hybrid: missing", FLOWS_PATH);
    process.exit(1);
  }

  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const byId = new Map(flows.map((n) => [n.id, n]));
  let changed = 0;

  const multipart = byId.get(MULTIPART_NODE_ID);
  if (multipart) {
    if (multipart.func !== MULTIPART_FUNC) {
      multipart.func = MULTIPART_FUNC;
      changed += 1;
      console.log("  updated func", MULTIPART_NODE_ID);
    }
    if (multipart.name !== "build Docling multipart") {
      multipart.name = "build Docling multipart";
      changed += 1;
    }
  } else {
    console.warn("  missing node", MULTIPART_NODE_ID);
  }

  const extract = byId.get(EXTRACT_CHUNK_NODE_ID);
  if (extract) {
    if (extract.func !== EXTRACT_CHUNK_FUNC) {
      extract.func = EXTRACT_CHUNK_FUNC;
      changed += 1;
      console.log("  updated func", EXTRACT_CHUNK_NODE_ID);
    }
    if (extract.name !== "extract + chunk (+ OCR retry)") {
      extract.name = "extract + chunk (+ OCR retry)";
      changed += 1;
    }
    if (extract.outputs !== 3) {
      extract.outputs = 3;
      changed += 1;
    }
    const wantWires = [
      ["aaa001splitchunks", "44e862c6c2fd2ab2"],
      [READ_FILE_NODE_ID],
      ["eee100routeingestfail"]
    ];
    const wiresJson = JSON.stringify(extract.wires || []);
    const wantJson = JSON.stringify(wantWires);
    if (wiresJson !== wantJson) {
      extract.wires = wantWires;
      changed += 1;
      console.log("  rewire", EXTRACT_CHUNK_NODE_ID, "-> OCR retry -> read file");
    }
  } else {
    console.warn("  missing node", EXTRACT_CHUNK_NODE_ID);
  }

  const validate = byId.get(VALIDATE_GENERAL_ID);
  if (validate && validate.func) {
    const patched = patchValidateFunc(validate.func);
    if (patched && patched !== validate.func) {
      validate.func = patched;
      changed += 1;
      console.log("  clear _doclingOcrAttempt on validate", VALIDATE_GENERAL_ID);
    }
  }

  if (changed === 0) {
    console.log("patch-flows-docling-hybrid: already patched, no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-docling-hybrid: updated ragtiny.json (${changed} change(s))`);
}

main();

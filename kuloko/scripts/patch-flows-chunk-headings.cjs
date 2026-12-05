#!/usr/bin/env node
/**
 * Heading-aware chunking for the Docling ingest path.
 *
 * Replaces the "extract + chunk (+ OCR retry)" function so that:
 *   1. Markdown is split into sections at headings (#..######), tracking the
 *      heading path (e.g. "Install > Firmware Upgrade").
 *   2. Each chunk gets the heading path prepended, so retrieval knows which
 *      section a fragment came from. This is the single highest-impact
 *      retrieval-quality improvement for structured documents.
 *   3. Oversized blocks (long tables/paragraphs) fall back to line-boundary
 *      packing before raw character slicing — table rows stay intact.
 *
 * Preserves all prior behavior: two-pass OCR retry, base64 image stripping,
 * empty-page skip (not failed/), dual indexing (full doc + fragments for docs
 * <= 8000 chars), MAX=1800 / OVERLAP=200 sizing, 3-output wiring.
 *
 * MUST run AFTER patch-flows-docling-hybrid.cjs in deploy.sh (that script
 * also rewrites this node's func; this one wins by running last).
 *
 * Idempotent — safe to run from deploy.sh before seeding the ConfigMap.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const EXTRACT_CHUNK_NODE_ID = "0ef066d25335f7f2";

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

// [chunk-headings] heading-aware chunking with heading-path context prefix.
const MAX = parseInt((env.get("INGEST_CHUNK_MAX_CHARS") || "1800").toString(), 10) || 1800;
const OVERLAP = parseInt((env.get("INGEST_CHUNK_OVERLAP_CHARS") || "200").toString(), 10) || 200;
const dualMax = parseInt((env.get("INGEST_CHUNK_DUAL_MAX_CHARS") || "8000").toString(), 10) || 8000;

// 1. Split the markdown into sections at headings, tracking the heading path.
const sections = [];
{
  const stack = [];
  let buf = [];
  let curPath = "";
  const flushSection = () => {
    const body = buf.join("\\n").trim();
    if (body) sections.push({ path: curPath, body });
    buf = [];
  };
  for (const ln of text.split("\\n")) {
    const m = ln.match(/^(#{1,6})\\s+(.*)$/);
    if (m) {
      flushSection();
      const lvl = m[1].length;
      while (stack.length && stack[stack.length - 1].level >= lvl) stack.pop();
      stack.push({ level: lvl, title: m[2].trim().slice(0, 120) });
      curPath = stack.map((s) => s.title).filter(Boolean).join(" > ");
    } else {
      buf.push(ln);
    }
  }
  flushSection();
}
if (!sections.length) sections.push({ path: "", body: text });

// 2. Pack each section's paragraphs into chunks; oversized blocks split on
//    line boundaries first, raw character windows only as a last resort.
function packOversized(out, block, effMax) {
  const lines = block.split("\\n");
  if (lines.length > 1) {
    let cur = "";
    for (const ln of lines) {
      const next = cur ? cur + "\\n" + ln : ln;
      if (next.length <= effMax) { cur = next; continue; }
      if (cur) { out.push(cur); cur = ""; }
      if (ln.length > effMax) {
        for (let i = 0; i < ln.length; i += (effMax - OVERLAP)) {
          out.push(ln.slice(i, i + effMax));
        }
      } else { cur = ln; }
    }
    if (cur) out.push(cur);
  } else {
    for (let i = 0; i < block.length; i += (effMax - OVERLAP)) {
      out.push(block.slice(i, i + effMax));
    }
  }
}

function chunkSection(body, prefix) {
  // Reserve room for the heading-path prefix inside the MAX budget.
  const effMax = Math.max(600, MAX - (prefix ? prefix.length + 2 : 0));
  const raw = [];
  let cur = "";
  for (const b of body.split(/\\n\\n+/).map((x) => x.trim()).filter(Boolean)) {
    const next = cur ? cur + "\\n\\n" + b : b;
    if (next.length <= effMax) { cur = next; continue; }
    if (cur) { raw.push(cur); cur = ""; }
    if (b.length > effMax) { packOversized(raw, b, effMax); }
    else { cur = b; }
  }
  if (cur) raw.push(cur);
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    let c = raw[i];
    if (i > 0) {
      const prev = raw[i - 1];
      c = (prev.slice(Math.max(0, prev.length - OVERLAP)) + "\\n" + c).trim();
    }
    out.push(prefix ? prefix + "\\n\\n" + c : c);
  }
  return out;
}

let chunks = [];
for (const s of sections) {
  chunks = chunks.concat(chunkSection(s.body, s.path));
}

// 3. Dual indexing: small docs also index the full text for whole-doc queries.
if (text.length <= dualMax) {
  const full = { t: text, full: true };
  const fragments = chunks.map((c) => ({ t: c, full: false }));
  msg.payload = [full, ...fragments];
  node.warn("[chunk-headings] dual: 1 full + " + fragments.length + " fragments from " + filename + " (" + text.length + " chars, " + sections.length + " section(s), pass=" + attempt + ")");
  return [msg, null, null];
}

msg.payload = chunks.map((c) => ({ t: c, full: false }));
node.warn("[chunk-headings] " + chunks.length + " chunks from " + filename + " (" + sections.length + " section(s), pass=" + attempt + ")");
return [msg, null, null];`;

function main() {
  if (!fs.existsSync(FLOWS_PATH)) {
    console.error("patch-flows-chunk-headings: missing", FLOWS_PATH);
    process.exit(1);
  }

  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const node = flows.find((n) => n.id === EXTRACT_CHUNK_NODE_ID);
  if (!node) {
    console.error("patch-flows-chunk-headings: node not found:", EXTRACT_CHUNK_NODE_ID);
    process.exit(1);
  }

  if (node.func === EXTRACT_CHUNK_FUNC) {
    console.log("patch-flows-chunk-headings: already patched, no changes");
    return;
  }

  // Upgrade prior patch (hardcoded MAX/OVERLAP/8000) to env-driven limits.
  if (node.func.includes("[chunk-headings]") && node.func.includes("const MAX = 1800;")) {
    node.func = EXTRACT_CHUNK_FUNC;
    fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
    console.log("patch-flows-chunk-headings: upgraded chunk limits to env-driven");
    return;
  }

  node.func = EXTRACT_CHUNK_FUNC;
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log("patch-flows-chunk-headings: updated extract + chunk node (heading-aware chunking)");
}

main();

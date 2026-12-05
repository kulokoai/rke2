#!/usr/bin/env node
/**
 * Wire the pre-ingest profiler sidecar into the Docling convert path.
 *
 * Node-RED function nodes run in a vm sandbox WITHOUT global fetch /
 * AbortController, so the profile HTTP call uses a core `http request` node —
 * the same idiom the flow already uses for docling / sparse-embed / ollama.
 *
 * Inserted between "Read file" and "build Docling multipart" (all on the same
 * tab), wiring topology around them is otherwise unchanged:
 *
 *   Read file ─▶ [pi build req] ─out0(profile)─▶ [pi profile (http)] ─▶ [pi apply] ─▶ build Docling multipart
 *                      └────────out1(skip)──────────────────────────────────────────▶ build Docling multipart
 *                                       [pi http catch] ──(network error)──▶ [pi apply]   (fail-safe)
 *
 *   - "pi build req": on the FIRST (fast) pass, stash the raw PDF bytes and set
 *     up a POST to PRE_INGEST_URL/v1/profile. Skips (out1) when disabled, on an
 *     OCR retry, or when payload isn't a Buffer.
 *   - "pi profile": POSTs the bytes, parses the JSON profile.
 *   - "pi apply": restores the raw bytes and applies the decision — a scanned
 *     doc sets _doclingOcrAttempt="ocr" so it jumps straight to do_ocr=true,
 *     skipping the wasteful fast-pass -> OCR-retry round-trip.
 *   - "pi http catch": any network error -> pi apply with no profile, i.e. the
 *     existing two-pass behaviour. Fail-safe: profiling never blocks ingest.
 *
 * Two existing function bodies are also patched:
 *   - "build Docling multipart": table_mode from the profile (env-gated), and a
 *     status tag — still fully synchronous (no fetch).
 *   - "docling convert URL (routed)": reconcile the backend pick with the
 *     measured GPU-no-speedup finding (compose/COMPARISON.md). OCR passes
 *     default to the CPU Docling replica; the GPU pod handles OCR ONLY when the
 *     mode-lock opted in (GPU_DOCLING_ACTIVE=1 — ./mode.sh ingest --gpu-docling
 *     / dual-GPU). This replaces the old "OCR always on the GPU pod" rule.
 *
 * Idempotent — guarded by the inserted node ids / [pre-ingest] marker.
 *
 * Env consumed by the patched flow (set by compose/docker-compose.yml):
 *   PRE_INGEST_URL          sidecar base URL (default http://pre-ingest:8090)
 *   PRE_INGEST_ENABLED      "0" disables profiling (pure two-pass fallback)
 *   PRE_INGEST_TIMEOUT_MS   per-file profile timeout (default 8000)
 *   PRE_INGEST_ACCURATE_TABLES  "1" => table-bearing docs use Docling
 *                           table_mode "accurate" (default "0" = unchanged "fast")
 *   GPU_DOCLING_ACTIVE      "1" only when the mode-lock gave Docling the GPU
 *   DOCLING_BASE_URL / DOCLING_CPU_BASE_URL / DOCLING_CPU_SHARE  (as before)
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const READFILE_ID = "7d318716ea34ab0f";   // "Read file" (file in)
const MULTIPART_ID = "51bbf359af917365";  // "build Docling multipart"
const CONVERT_ID = "0c52117d087235f8";    // "docling convert URL (routed)"
const EXTRACTCHUNK_ID = "0ef066d25335f7f2"; // "extract + chunk (+ OCR retry)" (fast-path entry)
const ACCUMULATE_ID = "aaa001embedbatch";  // "accumulate embed (96)" (carries parser per chunk)
const BUILDQDRANT_ID = "aaa004buildqdrant"; // "build qdrant req" (writes parser into payload)

// New node ids (stable so the patch is idempotent).
const BUILDREQ_ID = "preingest_buildreq";
const HTTP_ID = "preingest_http";
const APPLY_ID = "preingest_apply";
const CATCH_ID = "preingest_catch";

const BUILDREQ_FUNC = `// [pre-ingest] set up the profile POST, or skip straight to build-multipart.
const PRE_ENABLED = (env.get("PRE_INGEST_ENABLED") || "1").toString() !== "0";
const attempt = (msg._doclingOcrAttempt || "fast").toString();
if (!PRE_ENABLED || attempt === "ocr" || !Buffer.isBuffer(msg.payload)) {
  return [null, msg];                                  // out1: skip profiling
}
msg._piPdf = msg.payload;                              // stash raw bytes
const base = (env.get("PRE_INGEST_URL") || "http://pre-ingest:8090").toString().replace(/\\/$/, "");
msg.url = base + "/v1/profile";
msg.method = "POST";
msg.headers = { "Content-Type": "application/pdf", "X-Filename": (msg.filename || "").toString() };
msg.requestTimeout = parseInt((env.get("PRE_INGEST_TIMEOUT_MS") || "8000").toString(), 10) || 8000;
return [msg, null];                                    // out0: -> http profile`;

const APPLY_FUNC = `// [pre-ingest] restore raw bytes and apply the routing decision. Two outputs:
//   out0 -> build Docling multipart  (unchanged Docling path; OCR + tables + fallback)
//   out1 -> extract + chunk          (FAST-PATH: index PyMuPDF text, skip Docling)
// Reached from the http node (msg.payload = parsed profile) OR from the catch
// node on a network error (no valid profile) -> Docling two-pass fallback (out0).
const resp = msg.payload;
if (msg._piPdf) { msg.payload = msg._piPdf; delete msg._piPdf; }   // restore bytes for the Docling path
if (resp && typeof resp === "object" && (resp.route || resp.needs_ocr !== undefined)) {
  msg._preProfile = resp;
  msg._preTables = !!resp.has_tables;
  const FP_MIN = parseInt((env.get("PRE_INGEST_FASTPATH_MIN_CHARS") || "200").toString(), 10) || 200;
  const md = (resp.fast_path && resp.route === "text_fast" && !resp.has_tables && typeof resp.markdown === "string") ? resp.markdown : "";
  if (md && md.trim().length >= FP_MIN) {
    // FAST-PATH: born-digital, no tables, usable extracted text -> skip Docling entirely.
    msg._parser = "pymupdf";
    msg._fastPath = true;
    // basename, not full path: matches Docling's result .filename so the qdrant
    // "source" key is identical whichever route a given doc takes (dedup,
    // document-tracking and max-per-source grouping all key on it).
    const fnBase = (msg.filename || "").toString().split("/").pop();
    msg.payload = { md_content: md, filename: fnBase };            // shape "extract + chunk" expects
    const s = resp.signals || {};
    const cp = (s.chars_per_page != null) ? Math.round(s.chars_per_page) : "?";
    const ic = (s.img_coverage != null) ? s.img_coverage : "?";
    const tc = (s.table_coverage != null) ? s.table_coverage : "?";
    node.warn("[pre-ingest] routed " + (msg.filename || "?") + " -> text_fast (pymupdf, chars/page=" + cp + ", img_cov=" + ic + ", table_cov=" + tc + ", md_chars=" + md.trim().length + ")");
    node.status({ fill: "green", shape: "ring", text: "fast-path pymupdf" });
    return [null, msg];                                           // out1 -> extract + chunk
  }
  // Not fast-pathed -> Docling. Record route + reason for the per-file log.
  if (resp.needs_ocr) msg._doclingOcrAttempt = "ocr";            // scanned -> OCR on first convert
  const why = (resp.route !== "text_fast") ? resp.route
            : (resp.has_tables ? "has_tables" : (resp.fast_path_skip || "no_markdown"));
  node.warn("[pre-ingest] routed " + (msg.filename || "?") + " -> docling (" + why + ")");
} else {
  node.warn("[pre-ingest] no profile (sidecar error?) -> two-pass Docling fallback");
}
return [msg, null];                                              // out0 -> build Docling multipart`;

const MULTIPART_FUNC = `// [pre-ingest] table_mode + status tag from the profile (pi apply set the
// fields upstream); fully synchronous — the HTTP profile call is the http node.
const attempt = (msg._doclingOcrAttempt || "fast").toString();
const twoPass = (env.get("DOCLING_TWO_PASS_OCR") || "1").toString() !== "0";
const doOcr = twoPass ? (attempt === "ocr") : true;
const accurateTables = (env.get("PRE_INGEST_ACCURATE_TABLES") || "0").toString() !== "0";
const tableMode = (accurateTables && msg._preTables) ? "accurate" : "fast";
// [pre-ingest:parser] tag the Docling provenance for the qdrant payload. Re-runs
// on the OCR retry pass (attempt flips to "ocr"), so the final tag is correct.
msg._parser = (attempt === "ocr") ? "docling-ocr" : (msg._preTables ? "docling-tables" : "docling-text");
const options = {
  to_formats: ["md"],
  do_ocr: doOcr,
  force_ocr: false,
  ocr_engine: "easyocr",
  ocr_lang: ["en"],
  pdf_backend: "dlparse_v2",
  table_mode: tableMode,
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
const tag = msg._preProfile ? (" [" + msg._preProfile.route + (msg._preTables ? "+tbl" : "") + "]") : "";
node.status({
  fill: doOcr ? "yellow" : "blue",
  shape: "dot",
  text: (twoPass ? ("docling " + attempt) : "docling hybrid") + tag
});
return msg;`;

const CONVERT_FUNC = `// [pre-ingest] [docling-route] pick a backend per file; tasks are pod-local so
// status/result must reuse it. Reconciled with the measured GPU-no-speedup
// finding (compose/COMPARISON.md): OCR passes default to the CPU Docling replica;
// the GPU pod handles OCR ONLY when the mode-lock opted in (GPU_DOCLING_ACTIVE=1
// / ./mode.sh ingest --gpu-docling / dual-GPU). Fast text-extraction passes are
// cheap on CPU, so DOCLING_CPU_SHARE% of them go to the CPU replica.
const primary = (env.get("DOCLING_BASE_URL") || "http://docling.rag.svc.cluster.local:5001").replace(/\\/$/, "");
const cpuBase = (env.get("DOCLING_CPU_BASE_URL") || "").toString().replace(/\\/$/, "");
const share = parseInt((env.get("DOCLING_CPU_SHARE") || "0").toString(), 10) || 0;
const gpuActive = (env.get("GPU_DOCLING_ACTIVE") || "0").toString() === "1";
const attempt = (msg._doclingOcrAttempt || "fast").toString();
let base = primary;
if (attempt === "ocr") {
  // Default scanned/OCR route is CPU Docling; GPU pod only when opted in.
  base = gpuActive ? primary : (cpuBase || primary);
} else {
  // Fast text-extraction pass: cheap on CPU, send a share to the CPU replica.
  if (cpuBase && share > 0) {
    const name = (msg.filename || msg.filepath || "").toString();
    let h = 0;
    for (let i = 0; i < name.length; i++) h = ((h * 31) + name.charCodeAt(i)) >>> 0;
    if ((h % 100) < share) base = cpuBase;
  }
}
msg._doclingBase = base;
msg.url = \`\${base}/v1/convert/file/async\`;
return msg;`;

function main() {
  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  const byId = new Map(flows.filter((n) => n && n.id).map((n) => [n.id, n]));

  const readfile = byId.get(READFILE_ID);
  const multipart = byId.get(MULTIPART_ID);
  const convert = byId.get(CONVERT_ID);
  for (const [n, id] of [[readfile, READFILE_ID], [multipart, MULTIPART_ID], [convert, CONVERT_ID]]) {
    if (!n) { console.error("patch-flows-preingest: node not found:", id); process.exit(1); }
  }
  const z = multipart.z;

  let changed = 0;

  // 1) function-body patches (idempotent: only write when different)
  if (multipart.func !== MULTIPART_FUNC) { multipart.func = MULTIPART_FUNC; changed++; console.log("  patched build Docling multipart"); }
  if (convert.func !== CONVERT_FUNC) { convert.func = CONVERT_FUNC; changed++; console.log("  patched docling convert URL (routed)"); }

  // 2) insert the profile nodes (idempotent: create only if absent, else refresh func)
  function upsert(node) {
    const existing = byId.get(node.id);
    if (!existing) {
      flows.push(node);
      byId.set(node.id, node);
      changed++;
      console.log("  inserted node", node.id, `(${node.name})`);
      return node;
    }
    // refresh mutable fields on re-run
    for (const k of ["func", "wires", "scope", "z", "url", "method", "ret", "outputs"]) {
      if (k in node && JSON.stringify(existing[k]) !== JSON.stringify(node[k])) { existing[k] = node[k]; changed++; }
    }
    return existing;
  }

  upsert({ id: BUILDREQ_ID, type: "function", z, name: "pi build req", func: BUILDREQ_FUNC, outputs: 2, noerr: 0, initialize: "", finalize: "", libs: [], x: 760, y: 120, wires: [[HTTP_ID], [MULTIPART_ID]] });
  upsert({ id: HTTP_ID, type: "http request", z, name: "pi profile", method: "POST", ret: "obj", paytoqs: "ignore", url: "", tls: "", persist: false, proxy: "", insecureHTTPParser: false, authType: "", senderr: false, headers: [], x: 940, y: 120, wires: [[APPLY_ID]] });
  upsert({ id: APPLY_ID, type: "function", z, name: "pi apply", func: APPLY_FUNC, outputs: 2, noerr: 0, initialize: "", finalize: "", libs: [], x: 1120, y: 120, wires: [[MULTIPART_ID], [EXTRACTCHUNK_ID]] });
  upsert({ id: CATCH_ID, type: "catch", z, name: "pi http catch", scope: [HTTP_ID], uncaught: false, x: 940, y: 180, wires: [[APPLY_ID]] });

  // 2b) thread the parser tag (pymupdf | docling-ocr | docling-tables | docling-text)
  //     into the qdrant chunk payload. msg._parser is set by pi apply (fast-path)
  //     or build Docling multipart (Docling paths); carried per chunk through the
  //     batcher into the upsert. Idempotent: marker-guarded string injections into
  //     two nodes other patches own (this patch runs last, so it has the final say).
  function injectOnce(id, label, find, replace) {
    const n = byId.get(id);
    if (!n) { console.error("patch-flows-preingest: node not found:", id, label); process.exit(1); }
    if (n.func && n.func.includes("[pre-ingest:parser]")) return;     // already injected
    if (!n.func || !n.func.includes(find)) {
      console.error("patch-flows-preingest: parser-inject anchor missing in", label, "- aborting (refusing partial patch)");
      process.exit(1);
    }
    n.func = n.func.replace(find, replace);
    changed++;
    console.log("  injected parser tag into", label);
  }

  // "accumulate embed (96)": capture msg._parser onto the per-chunk meta item.
  injectOnce(ACCUMULATE_ID, "accumulate embed (96)",
    "  processed: msg.processed,\n  document_id: msg.document_id\n};",
    "  processed: msg.processed,\n  document_id: msg.document_id,\n  parser: msg._parser /* [pre-ingest:parser] */\n};");

  // "build qdrant req": write the captured parser into each point's payload.
  injectOnce(BUILDQDRANT_ID, "build qdrant req",
    "      chunk_type: meta.chunk_type || \"fragment\"\n    }",
    "      chunk_type: meta.chunk_type || \"fragment\",\n      parser: meta.parser || msg._parser || \"docling\" /* [pre-ingest:parser] */\n    }");

  // 3) rewire Read file -> pi build req (was -> build multipart)
  const want = [[BUILDREQ_ID]];
  if (JSON.stringify(readfile.wires) !== JSON.stringify(want)) {
    readfile.wires = want;
    changed++;
    console.log("  rewired Read file -> pi build req");
  }

  if (changed === 0) {
    console.log("patch-flows-preingest: already patched, no changes");
    return;
  }
  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-preingest: updated ragtiny.json (${changed} change(s))`);
}

main();

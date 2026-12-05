#!/usr/bin/env node
/**
 * Phase 2 ingest-latency fixes in appliance/ragtiny.json — stop blocking the
 * Node-RED event loop and stop doing redundant per-claim / per-tick work.
 *
 * 1. [p2-async-qpdf] "conditional PDF split or queue" (ppp001splitpdf):
 *    the qpdf --show-npages page inspect used cp.execSync with a 60s timeout,
 *    freezing the WHOLE Node-RED event loop (queries included) while a PDF was
 *    inspected. Rewritten to cp.exec with async node.send()/node.done(); the
 *    three-output routing contract (queued-whole / split-cmd / error) is
 *    unchanged.
 *
 * 2. [p2-inflight-cache] "claim pending file" (f6ccd67155eac7a5) re-scanned
 *    processing/ with readdirSync+statSync on EVERY claim — O(n^2) across a
 *    400-file poll batch. The poller now counts processing/ once per cycle and
 *    caches it in flow context; claims consume the cache and bump it per
 *    successful claim (self-corrects from disk on the next poll). A cold/stale
 *    (>60s) cache falls back to one directory scan.
 *    Bonus fix: the stale-processing reclaim (and the count refresh) now runs
 *    BEFORE the empty-pending early return, so files stuck in processing/ are
 *    reclaimed even when pending/ is empty (previously they never drained).
 *
 * 3. [p2-poll-backoff] the 2s inject fired a `find` shell-out every tick
 *    forever. A new gate node (ingest002pollgate) passes every tick while
 *    work is flowing, but after INGEST_POLL_IDLE_AFTER consecutive empty
 *    polls (default 10) only 1 in INGEST_POLL_IDLE_EVERY ticks passes
 *    (default 15 -> one poll per ~30s when idle). The upload-path kick node
 *    (ingest001kickpoll) is wired straight to the exec — it bypasses the gate
 *    and now also resets the idle streak, so a fresh upload is picked up
 *    within one tick regardless of backoff state.
 *
 * Writes with the file's existing serialization (4-space indent, ASCII-safe
 * \uXXXX escaping, CRLF). Idempotent.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// ---- Edit 1: ppp001splitpdf — async qpdf inspect ----------------------------

const OLD_SPLIT_TAIL =
  "let doSplit = true;\n" +
  "let pages = -1;\n" +
  "let sizeMb = 0;\n" +
  "\n" +
  'if (mode === "never" || mode === "0" || mode === "false" || mode === "off") {\n' +
  "    doSplit = false;\n" +
  '} else if (mode === "always" || mode === "1" || mode === "true" || mode === "on") {\n' +
  "    doSplit = true;\n" +
  "} else {\n" +
  "    try {\n" +
  '        const out = cp.execSync("qpdf --show-npages " + JSON.stringify(inFile), {\n' +
  '            encoding: "utf8",\n' +
  "            timeout: 60000,\n" +
  "            maxBuffer: 1024 * 1024\n" +
  "        });\n" +
  "        pages = parseInt(String(out).trim(), 10);\n" +
  "        sizeMb = fs.statSync(inFile).size / (1024 * 1024);\n" +
  "    } catch (e) {\n" +
  '        node.warn("[pdf-conditional-split] pdf inspect failed, splitting: " + (e.message || e));\n' +
  "        doSplit = true;\n" +
  "    }\n" +
  "    if (pages >= 0) {\n" +
  "        const overPages = Number.isFinite(pages) && pages >= minPages;\n" +
  "        const overSize = maxMb > 0 && sizeMb > maxMb;\n" +
  "        doSplit = overPages || overSize;\n" +
  "        if (!doSplit) {\n" +
  "            node.warn(`[pdf-conditional-split] whole PDF (${pages} pages, ${sizeMb.toFixed(1)} MiB): ${baseName}`);\n" +
  "        } else {\n" +
  "            node.warn(`[pdf-conditional-split] split PDF (${pages} pages, ${sizeMb.toFixed(1)} MiB, minPages=${minPages}): ${baseName}`);\n" +
  "        }\n" +
  "    }\n" +
  "}\n" +
  "\n" +
  "if (!doSplit) {\n" +
  "    try {\n" +
  "        fs.mkdirSync(pendingDir, { recursive: true });\n" +
  "        fs.copyFileSync(landingPath, `${pendingDir}/${baseName}`);\n" +
  "        writeParentMeta(baseName, (msg.document_id || '').toString().trim());\n" +
  "    } catch (e) {\n" +
  '        node.error("[pdf-conditional-split] copy whole pdf failed: " + e.message);\n' +
  "        msg.payload = { error: `COPY FAILED: ${baseName} (${e.message})` };\n" +
  "        msg.statusCode = 500;\n" +
  "        msg.headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };\n" +
  "        return [null, null, msg];\n" +
  "    }\n" +
  "    msg.payload = `QUEUED WHOLE PDF: ${baseName}`;\n" +
  "    return [msg, null, null];\n" +
  "}\n" +
  "\n" +
  "const outPattern = `${pendingDir}/${base}-page-%d.pdf`;\n" +
  "const cmd = `qpdf --split-pages \"${inFile}\" \"${outPattern}\"`;\n" +
  "msg.payload = `'${cmd.replace(/'/g, \"'\\\\''\")}'`;\n" +
  "return [null, msg, null];";

const NEW_SPLIT_TAIL =
  "// [p2-async-qpdf] route the decision through node.send() so the page\n" +
  "// inspect can run via async cp.exec — execSync here froze the whole\n" +
  "// Node-RED event loop (queries included) for up to 60s per PDF.\n" +
  "function decide(doSplit) {\n" +
  "    if (!doSplit) {\n" +
  "        try {\n" +
  "            fs.mkdirSync(pendingDir, { recursive: true });\n" +
  "            fs.copyFileSync(landingPath, `${pendingDir}/${baseName}`);\n" +
  "            writeParentMeta(baseName, (msg.document_id || '').toString().trim());\n" +
  "        } catch (e) {\n" +
  '            node.error("[pdf-conditional-split] copy whole pdf failed: " + e.message);\n' +
  "            msg.payload = { error: `COPY FAILED: ${baseName} (${e.message})` };\n" +
  "            msg.statusCode = 500;\n" +
  "            msg.headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };\n" +
  "            node.send([null, null, msg]);\n" +
  "            return;\n" +
  "        }\n" +
  "        msg.payload = `QUEUED WHOLE PDF: ${baseName}`;\n" +
  "        node.send([msg, null, null]);\n" +
  "        return;\n" +
  "    }\n" +
  "    const outPattern = `${pendingDir}/${base}-page-%d.pdf`;\n" +
  "    const cmd = `qpdf --split-pages \"${inFile}\" \"${outPattern}\"`;\n" +
  "    msg.payload = `'${cmd.replace(/'/g, \"'\\\\''\")}'`;\n" +
  "    node.send([null, msg, null]);\n" +
  "}\n" +
  "\n" +
  'if (mode === "never" || mode === "0" || mode === "false" || mode === "off") {\n' +
  "    decide(false);\n" +
  "    return null;\n" +
  "}\n" +
  'if (mode === "always" || mode === "1" || mode === "true" || mode === "on") {\n' +
  "    decide(true);\n" +
  "    return null;\n" +
  "}\n" +
  "\n" +
  'cp.exec("qpdf --show-npages " + JSON.stringify(inFile), {\n' +
  '    encoding: "utf8",\n' +
  "    timeout: 60000,\n" +
  "    maxBuffer: 1024 * 1024\n" +
  "}, (err, stdout) => {\n" +
  "    let doSplit = true;\n" +
  "    if (err) {\n" +
  '        node.warn("[pdf-conditional-split] pdf inspect failed, splitting: " + (err.message || err));\n' +
  "    } else {\n" +
  "        const pages = parseInt(String(stdout).trim(), 10);\n" +
  "        let sizeMb = 0;\n" +
  "        try { sizeMb = fs.statSync(inFile).size / (1024 * 1024); } catch (statErr) {}\n" +
  "        if (!Number.isFinite(pages) || pages < 0) {\n" +
  '            node.warn("[pdf-conditional-split] unparseable page count, splitting: " + baseName);\n' +
  "        } else {\n" +
  "            const overPages = pages >= minPages;\n" +
  "            const overSize = maxMb > 0 && sizeMb > maxMb;\n" +
  "            doSplit = overPages || overSize;\n" +
  "            node.warn(`[pdf-conditional-split] ${doSplit ? \"split\" : \"whole\"} PDF (${pages} pages, ${sizeMb.toFixed(1)} MiB, minPages=${minPages}): ${baseName}`);\n" +
  "        }\n" +
  "    }\n" +
  "    decide(doSplit);\n" +
  "    if (node.done) node.done();\n" +
  "});\n" +
  "return null;";

// ---- Edit 2a: poll pending — reclaim/count before empty-return, idle streak --

const OLD_POLL_HEAD =
  'const raw = (msg.payload || "").trim();\n' +
  'const pendingDir = "/mnt/data/shared/rag-files/pending";\n' +
  'const processingDir = "/mnt/data/shared/rag-files/processing";\n' +
  'const failedDir = "/mnt/data/shared/rag-files/failed";\n' +
  "\n" +
  "if (!raw) {\n" +
  '  node.warn("No files in pending");\n' +
  '  node.status({ fill: "grey", shape: "ring", text: "empty" });\n' +
  "  return null;\n" +
  "}\n" +
  "\n" +
  "try { fs.mkdirSync(processingDir, { recursive: true }); } catch (e) {}\n" +
  "try { fs.mkdirSync(pendingDir, { recursive: true }); } catch (e) {}\n";

const NEW_POLL_HEAD =
  'const raw = (msg.payload || "").trim();\n' +
  'const pendingDir = "/mnt/data/shared/rag-files/pending";\n' +
  'const processingDir = "/mnt/data/shared/rag-files/processing";\n' +
  'const failedDir = "/mnt/data/shared/rag-files/failed";\n' +
  "\n" +
  "try { fs.mkdirSync(processingDir, { recursive: true }); } catch (e) {}\n" +
  "try { fs.mkdirSync(pendingDir, { recursive: true }); } catch (e) {}\n" +
  "\n" +
  "// [p2-inflight-cache] refresh the shared inflight count and reclaim stale\n" +
  "// processing/ files on EVERY poll — including when pending/ is empty, so\n" +
  "// stuck files still drain (previously the empty early-return skipped this).\n" +
  "refreshProcessing();\n" +
  "\n" +
  "if (!raw) {\n" +
  '  const idleStreak = (flow.get("ingestPollIdleStreak") || 0) + 1;\n' +
  '  flow.set("ingestPollIdleStreak", idleStreak);\n' +
  '  if (idleStreak === 1) node.warn("No files in pending");\n' +
  '  node.status({ fill: "grey", shape: "ring", text: "empty" });\n' +
  "  return null;\n" +
  "}\n" +
  'flow.set("ingestPollIdleStreak", 0);\n';

// ---- Edit 2b: poll pending — wrap the reclaim loop into refreshProcessing() -

const OLD_POLL_RECLAIM =
  "const staleMs = ingestProcessingStaleMs();\n" +
  "const now = Date.now();\n" +
  'const claimedAt = flow.get("ingestClaimedAt") || {};\n' +
  "try {\n" +
  "  for (const name of fs.readdirSync(processingDir)) {\n" +
  '    if (!name || name.startsWith(".")) continue;\n' +
  '    const procPath = processingDir + "/" + name;\n' +
  "    try {\n" +
  "      const st = fs.statSync(procPath);\n" +
  "      if (!st.isFile()) continue;\n" +
  "      const ageBase = claimedAt[procPath] || st.mtimeMs;\n" +
  "      if (now - ageBase > staleMs) {\n" +
  '        fs.renameSync(procPath, pendingDir + "/" + name);\n' +
  "        clearIngestFileState(procPath, pendingDir, name);\n" +
  '        node.warn("[ingest] reclaimed stale processing (" + Math.round((now - ageBase) / 1000) + "s): " + name);\n' +
  "      }\n" +
  "    } catch (reclaimErr) {}\n" +
  "  }\n" +
  "} catch (readErr) {}\n" +
  'flow.set("ingestClaimedAt", claimedAt);';

const NEW_POLL_RECLAIM =
  "// [p2-inflight-cache] single processing/ scan per poll: reclaims stale files\n" +
  "// AND publishes the inflight count that the claim node consumes (the claim\n" +
  "// node used to rescan the directory on every single claim — O(n^2)/batch).\n" +
  "function refreshProcessing() {\n" +
  "  const staleMs = ingestProcessingStaleMs();\n" +
  "  const now = Date.now();\n" +
  '  const claimedAt = flow.get("ingestClaimedAt") || {};\n' +
  "  let inflightCount = 0;\n" +
  "  try {\n" +
  "    for (const name of fs.readdirSync(processingDir)) {\n" +
  '      if (!name || name.startsWith(".")) continue;\n' +
  '      const procPath = processingDir + "/" + name;\n' +
  "      try {\n" +
  "        const st = fs.statSync(procPath);\n" +
  "        if (!st.isFile()) continue;\n" +
  "        const ageBase = claimedAt[procPath] || st.mtimeMs;\n" +
  "        if (now - ageBase > staleMs) {\n" +
  '          fs.renameSync(procPath, pendingDir + "/" + name);\n' +
  "          clearIngestFileState(procPath, pendingDir, name);\n" +
  '          node.warn("[ingest] reclaimed stale processing (" + Math.round((now - ageBase) / 1000) + "s): " + name);\n' +
  "          continue;\n" +
  "        }\n" +
  "        inflightCount++;\n" +
  "      } catch (reclaimErr) {}\n" +
  "    }\n" +
  "  } catch (readErr) {}\n" +
  '  flow.set("ingestClaimedAt", claimedAt);\n' +
  '  flow.set("ingestInflightCount", inflightCount);\n' +
  '  flow.set("ingestInflightCountAt", now);\n' +
  "}";

// ---- Edit 3: claim pending file — consume the cached inflight count ---------

const OLD_CLAIM_COUNT =
  'const maxInflight = parseInt((env.get("INGEST_MAX_INFLIGHT") || "160").toString(), 10);\n' +
  "let inflight = 0;\n" +
  "try {\n" +
  "  for (const name of fs.readdirSync(processingDir)) {\n" +
  '    if (!name || name.startsWith(".")) continue;\n' +
  "    try {\n" +
  '      if (fs.statSync(processingDir + "/" + name).isFile()) inflight++;\n' +
  "    } catch (statErr) {}\n" +
  "  }\n" +
  "} catch (readErr) {}\n" +
  "if (inflight >= maxInflight) {\n" +
  '  node.status({ fill: "yellow", shape: "ring", text: "backpressure " + inflight + "/" + maxInflight });\n' +
  "  return null;\n" +
  "}";

const NEW_CLAIM_COUNT =
  'const maxInflight = parseInt((env.get("INGEST_MAX_INFLIGHT") || "160").toString(), 10);\n' +
  "// [p2-inflight-cache] the poller refreshes this count from disk once per\n" +
  "// cycle; each successful claim bumps it below. Only fall back to a full\n" +
  "// directory scan when the cache is cold or stale (>60s).\n" +
  'let inflight = flow.get("ingestInflightCount");\n' +
  'const inflightAt = flow.get("ingestInflightCountAt") || 0;\n' +
  'if (typeof inflight !== "number" || Date.now() - inflightAt > 60000) {\n' +
  "  inflight = 0;\n" +
  "  try {\n" +
  "    for (const name of fs.readdirSync(processingDir)) {\n" +
  '      if (!name || name.startsWith(".")) continue;\n' +
  "      try {\n" +
  '        if (fs.statSync(processingDir + "/" + name).isFile()) inflight++;\n' +
  "      } catch (statErr) {}\n" +
  "    }\n" +
  "  } catch (readErr) {}\n" +
  '  flow.set("ingestInflightCount", inflight);\n' +
  '  flow.set("ingestInflightCountAt", Date.now());\n' +
  "}\n" +
  "if (inflight >= maxInflight) {\n" +
  '  node.status({ fill: "yellow", shape: "ring", text: "backpressure " + inflight + "/" + maxInflight });\n' +
  "  return null;\n" +
  "}";

const OLD_CLAIM_BUMP =
  'const _claimed = flow.get("ingestClaimedAt") || {};\n' +
  "_claimed[processingPath] = Date.now();\n" +
  'flow.set("ingestClaimedAt", _claimed);';

const NEW_CLAIM_BUMP =
  'const _claimed = flow.get("ingestClaimedAt") || {};\n' +
  "_claimed[processingPath] = Date.now();\n" +
  'flow.set("ingestClaimedAt", _claimed);\n' +
  "// [p2-inflight-cache] keep backpressure accurate within a poll batch\n" +
  'flow.set("ingestInflightCount", (flow.get("ingestInflightCount") || 0) + 1);';

// ---- Edit 4: kick node — reset idle backoff on upload ------------------------

const OLD_KICK =
  "// Upload queued a file \u2014 poll pending dirs immediately instead of waiting for inject interval.\n" +
  "node.status({ fill: 'blue', shape: 'ring', text: 'kick poll' });\n" +
  "return msg;";

const NEW_KICK =
  "// Upload queued a file \u2014 poll pending dirs immediately instead of waiting for inject interval.\n" +
  "// [p2-poll-backoff] also drop the idle backoff so follow-up ticks poll at\n" +
  "// full rate while the new work drains (the kick itself bypasses the gate).\n" +
  'flow.set("ingestPollIdleStreak", 0);\n' +
  'flow.set("ingestPollGateSkips", 0);\n' +
  "node.status({ fill: 'blue', shape: 'ring', text: 'kick poll' });\n" +
  "return msg;";

// ---- Edit 5: new poll gate node + inject rewire ------------------------------

const GATE_NODE_ID = "ingest002pollgate";

const GATE_FUNC =
  "// [p2-poll-backoff] While pending/ has been empty for a while, let only\n" +
  "// 1 in INGEST_POLL_IDLE_EVERY ticks spawn the `find` shell-out (the 2s\n" +
  "// inject otherwise forks a process forever on an idle box). Uploads bypass\n" +
  "// this gate entirely via ingest001kickpoll, so pickup latency is unchanged.\n" +
  'const idleAfter = parseInt((env.get("INGEST_POLL_IDLE_AFTER") || "10").toString(), 10) || 10;\n' +
  'const idleEvery = parseInt((env.get("INGEST_POLL_IDLE_EVERY") || "15").toString(), 10) || 15;\n' +
  'const streak = flow.get("ingestPollIdleStreak") || 0;\n' +
  "if (streak >= idleAfter) {\n" +
  '  const skipped = (flow.get("ingestPollGateSkips") || 0) + 1;\n' +
  "  if (skipped < idleEvery) {\n" +
  '    flow.set("ingestPollGateSkips", skipped);\n' +
  '    node.status({ fill: "grey", shape: "ring", text: "idle backoff" });\n' +
  "    return null;\n" +
  "  }\n" +
  "}\n" +
  'flow.set("ingestPollGateSkips", 0);\n' +
  "return msg;";

// ---- driver ------------------------------------------------------------------

function serializeLikeFile(flows, eol) {
  let out = JSON.stringify(flows, null, 4);
  out = out.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return out + eol;
}

function replaceOnce(node, oldStr, newStr, label, results) {
  const occ = node.func.split(oldStr).length - 1;
  if (occ !== 1) {
    results.push({ label, status: occ === 0 ? "anchor-missing" : `ambiguous(${occ})` });
    return;
  }
  node.func = node.func.split(oldStr).join(newStr);
  results.push({ label, status: "patched" });
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const flows = JSON.parse(raw);

  const split = flows.find((n) => n && n.id === "ppp001splitpdf");
  const poll = flows.find((n) => n && n.id === "ba85b2bd571cfa5b");
  const claim = flows.find((n) => n && n.id === "f6ccd67155eac7a5");
  const kick = flows.find((n) => n && n.id === "ingest001kickpoll");
  const inject = flows.find((n) => n && n.id === "009ed8e2861c3f85");
  if (!split || !poll || !claim || !kick || !inject) {
    console.error("ERROR: one of split/poll/claim/kick/inject nodes not found.");
    process.exit(2);
  }

  const alreadyGate = flows.some((n) => n && n.id === GATE_NODE_ID);
  if (
    split.func.includes("[p2-async-qpdf]") &&
    poll.func.includes("[p2-inflight-cache]") &&
    claim.func.includes("[p2-inflight-cache]") &&
    kick.func.includes("[p2-poll-backoff]") &&
    alreadyGate
  ) {
    console.log("Already patched. Nothing to do.");
    return;
  }

  const results = [];
  if (!split.func.includes("[p2-async-qpdf]")) {
    replaceOnce(split, OLD_SPLIT_TAIL, NEW_SPLIT_TAIL, "split pdf: async qpdf inspect", results);
  }
  if (!poll.func.includes("[p2-inflight-cache]")) {
    replaceOnce(poll, OLD_POLL_HEAD, NEW_POLL_HEAD, "poll pending: head reorder + idle streak", results);
    replaceOnce(poll, OLD_POLL_RECLAIM, NEW_POLL_RECLAIM, "poll pending: refreshProcessing()", results);
  }
  if (!claim.func.includes("[p2-inflight-cache]")) {
    replaceOnce(claim, OLD_CLAIM_COUNT, NEW_CLAIM_COUNT, "claim: cached inflight count", results);
    replaceOnce(claim, OLD_CLAIM_BUMP, NEW_CLAIM_BUMP, "claim: bump count on claim", results);
  }
  if (!kick.func.includes("[p2-poll-backoff]")) {
    replaceOnce(kick, OLD_KICK, NEW_KICK, "kick poll: reset idle backoff", results);
  }

  const bad = results.filter((r) => r.status !== "patched");
  if (bad.length) {
    console.error("ERROR: aborting without writing. Problem anchors:");
    for (const r of bad) console.error(`  - ${r.label}: ${r.status}`);
    process.exit(3);
  }

  if (!alreadyGate) {
    const injectIdx = flows.indexOf(inject);
    const gate = {
      id: GATE_NODE_ID,
      type: "function",
      z: inject.z,
      name: "poll gate (idle backoff)",
      func: GATE_FUNC,
      outputs: 1,
      timeout: "",
      noerr: 0,
      initialize: "",
      finalize: "",
      libs: [],
      x: 250,
      y: 100,
      wires: [["8a840bf55d70b167"]],
    };
    flows.splice(injectIdx + 1, 0, gate);
    inject.wires = [[GATE_NODE_ID]];
    results.push({ label: "poller: inject -> gate -> exec (kick bypasses gate)", status: "patched" });
  }

  fs.writeFileSync(FLOW_PATH, serializeLikeFile(flows, eol));
  for (const r of results) console.log(`  ${r.status.padEnd(8)} ${r.label}`);
  console.log("Done. Phase 2 event-loop + polling edits applied.");
}

main();

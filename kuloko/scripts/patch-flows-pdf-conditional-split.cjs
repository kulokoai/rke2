#!/usr/bin/env node
/**
 * Conditional PDF page-split on upload: small/text PDFs queue whole file; large PDFs split.
 *
 * Tunable via container env (auto/16-node-red.yaml):
 *   PDF_PAGE_SPLIT=conditional   — conditional | always | never
 *   PDF_SPLIT_MIN_PAGES=80         — split when page count exceeds this (conditional mode)
 *   PDF_SPLIT_MAX_MB=0             — optional size gate; split when file exceeds this MiB (0=ignore)
 *
 * Idempotent — safe to run from deploy.sh before seeding the ConfigMap.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");
const TAB = "46cb20a269d8ac49";
const SPLIT_NODE_ID = "ppp001splitpdf";
const EXEC_SPLIT_ID = "ppp002execsplit";
const KICK_POLL_ID = "ingest001kickpoll";
const MARKER = "[pdf-conditional-split]";

const CONDITIONAL_FUNC = `const full = msg.filename;
if (!full || !full.toLowerCase().endsWith('.pdf')) {
    return null;
}

const landingDir = '/mnt/data/shared/rag-files/landing';
const pendingDir = '/mnt/data/shared/rag-files/pending';
const baseName = full.split('/').pop();
const base = baseName.replace(/\\.pdf$/i, '');
const inFile = \`\${landingDir}/\${baseName}\`;
const landingPath = full;

const mode = (env.get("PDF_PAGE_SPLIT") || "conditional").toString().trim().toLowerCase();
const minPages = Math.max(1, parseInt((env.get("PDF_SPLIT_MIN_PAGES") || "80").toString(), 10) || 80);
const maxMb = Math.max(0, parseInt((env.get("PDF_SPLIT_MAX_MB") || "0").toString(), 10) || 0);

let doSplit = true;
let pages = -1;
let sizeMb = 0;

if (mode === "never" || mode === "0" || mode === "false" || mode === "off") {
    doSplit = false;
} else if (mode === "always" || mode === "1" || mode === "true" || mode === "on") {
    doSplit = true;
} else {
    try {
        const out = cp.execSync("qpdf --show-npages " + JSON.stringify(inFile), {
            encoding: "utf8",
            timeout: 60000,
            maxBuffer: 1024 * 1024
        });
        pages = parseInt(String(out).trim(), 10);
        sizeMb = fs.statSync(inFile).size / (1024 * 1024);
    } catch (e) {
        node.warn("${MARKER} pdf inspect failed, splitting: " + (e.message || e));
        doSplit = true;
    }
    if (pages >= 0) {
        const overPages = Number.isFinite(pages) && pages > minPages;
        const overSize = maxMb > 0 && sizeMb > maxMb;
        doSplit = overPages || overSize;
        if (!doSplit) {
            node.warn(\`${MARKER} whole PDF (\${pages} pages, \${sizeMb.toFixed(1)} MiB): \${baseName}\`);
        } else {
            node.warn(\`${MARKER} split PDF (\${pages} pages, \${sizeMb.toFixed(1)} MiB, minPages=\${minPages}): \${baseName}\`);
        }
    }
}

if (!doSplit) {
    try {
        fs.mkdirSync(pendingDir, { recursive: true });
        fs.copyFileSync(landingPath, \`\${pendingDir}/\${baseName}\`);
    } catch (e) {
        node.error("${MARKER} copy whole pdf failed: " + e.message);
        msg.payload = \`COPY FAILED: \${baseName} (\${e.message})\`;
        return [msg, null];
    }
    msg.payload = \`QUEUED WHOLE PDF: \${baseName}\`;
    return [msg, null];
}

const outPattern = \`\${pendingDir}/\${base}-page-%d.pdf\`;
const cmd = \`qpdf --split-pages "\${inFile}" "\${outPattern}"\`;
msg.payload = \`'\${cmd.replace(/'/g, "'\\\\''")}'\`;
return [null, msg];`;

function patch() {
  const raw = fs.readFileSync(FLOWS_PATH, "utf8");
  const flows = JSON.parse(raw);
  const splitNode = flows.find((n) => n.id === SPLIT_NODE_ID && n.z === TAB);
  if (!splitNode) {
    console.error(`patch-flows-pdf-conditional-split: node ${SPLIT_NODE_ID} not found`);
    process.exit(1);
  }

  const already = splitNode.func && splitNode.func.includes(MARKER);
  splitNode.name = "conditional PDF split or queue";
  splitNode.outputs = 2;
  splitNode.func = CONDITIONAL_FUNC;
  splitNode.libs = [
    { var: "fs", module: "fs" },
    { var: "cp", module: "child_process" },
  ];
  splitNode.wires = [[KICK_POLL_ID], [EXEC_SPLIT_ID]];

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n", "utf8");
  console.log(
    already
      ? "patch-flows-pdf-conditional-split: refreshed conditional PDF split node"
      : "patch-flows-pdf-conditional-split: applied conditional PDF split node"
  );
}

patch();

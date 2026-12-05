#!/usr/bin/env node
/**
 * Apply site tuning from custom.conf (already exported into process.env by deploy.sh)
 * to the checked-in Node-RED flow before seeding the ConfigMap.
 *
 * Only properties that are not read via env.get() at runtime:
 *   - /query HTTP request node timeouts (QUERY_TIMEOUT_*)
 *   - ingest inject/rate-limit node repeat/rate/timeout fields
 *
 * Usage:
 *   node scripts/apply-flow-custom-conf.cjs appliance/ragtiny.json [/tmp/flows.json]
 *
 * If output path is omitted, overwrites the input file (legacy behavior).
 */

"use strict";

const fs = require("fs");
const path = require("path");

const inputPath = path.resolve(process.argv[2] || path.join(__dirname, "..", "appliance", "ragtiny.json"));
const outputPath = process.argv[3] ? path.resolve(process.argv[3]) : inputPath;

const TIMEOUTS = {
  fff003ollamaembed: process.env.QUERY_TIMEOUT_EMBED_MS || "180000",
  fff005qdrantsearch: process.env.QUERY_TIMEOUT_QDRANT_MS || "60000",
  fff005qdrantsearch_kw: process.env.QUERY_TIMEOUT_QDRANT_MS || "60000",
  fff007ollamagenerate: process.env.QUERY_TIMEOUT_GENERATE_MS || "600000"
};

const TUNING = {
  codePollSec: process.env.CODE_INGEST_POLL_SEC || "5",
  codeFilesPerSec: process.env.CODE_INGEST_FILES_PER_SEC || "10",
  codeChunksPerSec: process.env.CODE_INGEST_CHUNKS_PER_SEC || "40",
  generalPollSec: process.env.GENERAL_INGEST_POLL_SEC || "2",
  generalFilesPerSec: process.env.GENERAL_INGEST_FILES_PER_SEC || "60",
  generalChunksPerSec: process.env.GENERAL_INGEST_CHUNKS_PER_SEC || "300",
  doclingPollSec: process.env.DOCLING_POLL_SEC || "0.5"
};

const CODE_INGEST_ENABLED = (process.env.CODE_INGEST_ENABLED || "0").toString() !== "0";

const DELAY_NODES = {
  "009ed8e2861c3f85": { field: "repeat", value: TUNING.generalPollSec },
  "1254ff648116074f": { field: "timeout", value: TUNING.doclingPollSec },
  rrr001ratelimit: { field: "rate", value: TUNING.generalFilesPerSec },
  aaa001embedratelimit: { field: "rate", value: TUNING.generalChunksPerSec }
};

if (CODE_INGEST_ENABLED) {
  DELAY_NODES.code001inject = { field: "repeat", value: TUNING.codePollSec };
  DELAY_NODES.code005ratelimit = { field: "rate", value: TUNING.codeFilesPerSec };
  DELAY_NODES.code010embedrl = { field: "rate", value: TUNING.codeChunksPerSec };
}

const NAME_HINTS = {
  code005ratelimit: (v) => `${v} code files / 1s`,
  code010embedrl: (v) => `${v} code chunks / s`,
  rrr001ratelimit: (v) => `${v} files / 1s`,
  aaa001embedratelimit: (v) => `${v} chunks / second`
};

function ensureQueryErrorWiring(flows, id) {
  const node = flows.find((n) => n && n.id === id);
  if (!node) return;
  node.senderr = true;
  node.wires = node.wires || [[], []];
  if (!node.wires[1]) node.wires[1] = [];
  if (!node.wires[1].includes("fff008formatresponse")) {
    node.wires[1].push("fff008formatresponse");
  }
}

function main() {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`missing flow file: ${inputPath}`);
  }

  const flows = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  let changed = 0;

  for (const [id, msRaw] of Object.entries(TIMEOUTS)) {
    const ms = parseInt(msRaw.toString(), 10);
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new Error(`invalid timeout for ${id}: ${msRaw}`);
    }
    const node = flows.find((n) => n && n.id === id);
    if (!node) continue;
    if (node.timeout !== ms) {
      console.log(`  ${id}: timeout ${node.timeout ?? "unset"} -> ${ms}`);
      node.timeout = ms;
      changed += 1;
    }
  }

  ensureQueryErrorWiring(flows, "fff003ollamaembed");
  ensureQueryErrorWiring(flows, "fff007ollamagenerate");

  for (const node of flows) {
    if (!CODE_INGEST_ENABLED && node.id === "code001inject") {
      if (node.repeat !== "") {
        console.log(`  ${node.id}: repeat ${node.repeat} -> (disabled)`);
        node.repeat = "";
        node.crontab = "";
        node.once = false;
        node.wires = [[]];
        changed += 1;
      } else if (node.wires?.[0]?.length) {
        console.log(`  ${node.id}: disconnect wires (code ingest disabled)`);
        node.wires = [[]];
        changed += 1;
      }
      continue;
    }
    const spec = DELAY_NODES[node.id];
    if (!spec) continue;
    const prev = node[spec.field];
    if (String(prev) === String(spec.value)) continue;
    console.log(`  ${node.id} (${node.name}): ${spec.field} ${prev} -> ${spec.value}`);
    node[spec.field] = spec.value;
    const nameFn = NAME_HINTS[node.id];
    if (nameFn && node.name) {
      node.name = nameFn(spec.value);
    }
    changed += 1;
  }

  fs.writeFileSync(outputPath, JSON.stringify(flows, null, 4) + "\n", "utf8");
  if (changed === 0) {
    console.log("[apply-flow-custom-conf] no flow property changes (already at custom.conf values).");
  } else {
    console.log(`[apply-flow-custom-conf] applied ${changed} custom.conf override(s) -> ${outputPath}`);
  }
}

try {
  main();
} catch (err) {
  console.error("[apply-flow-custom-conf] FAILED:", err.message);
  process.exit(1);
}

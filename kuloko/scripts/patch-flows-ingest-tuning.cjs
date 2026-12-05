#!/usr/bin/env node
/**
 * Raise ingestion throughput limits in appliance/ragtiny.json.
 *
 * Code docs bypass Docling; general PDFs use Docling async + poll loop.
 * Ollama embeds are batched via patch-flows-ingest-throughput.cjs (/api/embed).
 *
 * Tunable via env before deploy (defaults shown):
 *   CODE_INGEST_POLL_SEC=5
 *   CODE_INGEST_FILES_PER_SEC=10
 *   CODE_INGEST_CHUNKS_PER_SEC=40
 *   GENERAL_INGEST_POLL_SEC=2
 *   GENERAL_INGEST_FILES_PER_SEC=60
 *   GENERAL_INGEST_CHUNKS_PER_SEC=300
 *   DOCLING_POLL_SEC=0.5
 *
 * Idempotent — safe to run from deploy.sh before seeding the ConfigMap.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const FLOWS_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const TUNING = {
  codePollSec: process.env.CODE_INGEST_POLL_SEC || "5",
  codeFilesPerSec: process.env.CODE_INGEST_FILES_PER_SEC || "10",
  codeChunksPerSec: process.env.CODE_INGEST_CHUNKS_PER_SEC || "40",
  generalPollSec: process.env.GENERAL_INGEST_POLL_SEC || "2",
  generalFilesPerSec: process.env.GENERAL_INGEST_FILES_PER_SEC || "60",
  generalChunksPerSec: process.env.GENERAL_INGEST_CHUNKS_PER_SEC || "300",
  doclingPollSec: process.env.DOCLING_POLL_SEC || "0.5"
};

const DELAY_NODES = {
  code001inject: { field: "repeat", value: TUNING.codePollSec },
  "009ed8e2861c3f85": { field: "repeat", value: TUNING.generalPollSec },
  "1254ff648116074f": { field: "timeout", value: TUNING.doclingPollSec },
  code005ratelimit: { field: "rate", value: TUNING.codeFilesPerSec },
  code010embedrl: { field: "rate", value: TUNING.codeChunksPerSec },
  rrr001ratelimit: { field: "rate", value: TUNING.generalFilesPerSec },
  aaa001embedratelimit: { field: "rate", value: TUNING.generalChunksPerSec }
};

const NAME_HINTS = {
  code005ratelimit: (v) => `${v} code files / 1s`,
  code010embedrl: (v) => `${v} code chunks / s`,
  rrr001ratelimit: (v) => `${v} files / 1s`,
  aaa001embedratelimit: (v) => `${v} chunks / second`
};

function main() {
  if (!fs.existsSync(FLOWS_PATH)) {
    console.error("patch-flows-ingest-tuning: missing", FLOWS_PATH);
    process.exit(1);
  }

  const flows = JSON.parse(fs.readFileSync(FLOWS_PATH, "utf8"));
  let changed = 0;

  for (const node of flows) {
    const spec = DELAY_NODES[node.id];
    if (!spec) continue;
    const prev = node[spec.field];
    if (String(prev) === String(spec.value)) continue;
    node[spec.field] = spec.value;
    changed += 1;
    console.log(`  ${node.id} (${node.name}): ${spec.field} ${prev} -> ${spec.value}`);
    const nameFn = NAME_HINTS[node.id];
    if (nameFn && node.name) {
      node.name = nameFn(spec.value);
    }
  }

  if (changed === 0) {
    console.log("patch-flows-ingest-tuning: already tuned, no changes");
    return;
  }

  fs.writeFileSync(FLOWS_PATH, JSON.stringify(flows, null, 4) + "\n");
  console.log(`patch-flows-ingest-tuning: updated ${changed} node(s) in ragtiny.json`);
}

main();

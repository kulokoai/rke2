#!/usr/bin/env node
/*
 Fix the embed-model mismatch between the query and ingest paths in
 appliance/ragtiny.json.

 Problem:
   - Ingest embeds with OLLAMA_EMBED_MODEL (default nomic-embed-text:137m-v1.5-fp16).
   - The query intake node ("extract query", fff002extractquery) was left
     hardcoded to the bare "nomic-embed-text" tag.
   Ollama has the :137m-v1.5-fp16 tag pulled (ingest works) but not the bare
   tag, so every query fails with: model "nomic-embed-text" not found.

 Fix:
   Make the query path read the SAME OLLAMA_EMBED_MODEL env var with the SAME
   default as ingest, so query and document vectors always come from the
   identical model (correct retrieval) and only one model needs to be pulled.

 The func is a JSON-escaped single-line string; we replace the escaped form in
 the raw file text to preserve the file's exact formatting (4-space indent,
 CRLF) and produce a minimal diff.

 Idempotent: re-running is a no-op once the env-driven form is present.
 Run:  node scripts/patch-flows-query-embed-model.cjs
*/

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

// Strings as they appear in the raw JSON file (double quotes escaped as \").
const OLD = 'msg.payload = { model: \\"nomic-embed-text\\", prompt: msg.query };';
const NEW =
  'msg.payload = { model: (env.get(\\"OLLAMA_EMBED_MODEL\\") || \\"nomic-embed-text:137m-v1.5-fp16\\").toString(), prompt: msg.query };';

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");

  if (raw.includes(NEW)) {
    console.log("Already patched (query path reads OLLAMA_EMBED_MODEL). Nothing to do.");
    return;
  }

  const count = raw.split(OLD).length - 1;
  if (count === 0) {
    console.error(
      "ERROR: expected hardcoded query embed line not found. Flow may have changed; aborting without writing."
    );
    process.exit(1);
  }
  if (count > 1) {
    console.error(`ERROR: expected exactly 1 occurrence, found ${count}; aborting to avoid unintended edits.`);
    process.exit(1);
  }

  fs.writeFileSync(FLOW_PATH, raw.split(OLD).join(NEW));
  console.log(`Done: query path now uses OLLAMA_EMBED_MODEL (default nomic-embed-text:137m-v1.5-fp16). Wrote ${FLOW_PATH}.`);
}

main();

#!/usr/bin/env node
/*
 Enhance the [token-emit-on-embed] telemetry nodes in appliance/ragtiny.json
 with clearer failure diagnostics:

   - log the resolved target URL (protocol//host/path) and the payload category
   - map common socket error codes (ETIMEDOUT / ECONNREFUSED / ENOTFOUND /
     EAI_AGAIN) to a one-line remediation hint
   - add a 5s request timeout so best-effort telemetry never holds a socket
     open for the OS default (~minutes) when the BFF IP is a black hole
   - include the target URL on non-204 HTTP responses too

 The telemetry code uses only single-quoted strings (no JSON-escaped chars),
 so we patch the raw file text directly. This preserves the file's exact
 formatting (4-space indent, CRLF) and produces a minimal diff.

 Idempotent: re-running is a no-op once the `tt_diag_v1` marker is present.
 Run:  node scripts/patch-flows-token-telemetry-diag.cjs
*/

const fs = require("fs");
const path = require("path");

const FLOW_PATH = path.resolve(__dirname, "..", "appliance", "ragtiny.json");

const OLD_ERR =
  "req.on('error', (err) => { node.warn('[token-telemetry] BFF post failed: ' + (err && err.message ? err.message : err)); });";

const NEW_ERR =
  "req.on('error', (err) => { /* tt_diag_v1 */ const code = (err && err.code) ? err.code : ''; " +
  "const target = url.protocol + '//' + url.host + url.pathname; let hint = ''; " +
  "if (code === 'ETIMEDOUT') hint = ' | BFF unreachable: confirm the rag-ui pod is Ready and BFF_CALLBACK_URL is a live service DNS name, not a stale ClusterIP'; " +
  "else if (code === 'ECONNREFUSED') hint = ' | connection refused: is rag-ui listening on this port?'; " +
  "else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') hint = ' | DNS resolution failed for ' + url.hostname + ': check BFF_CALLBACK_URL and cluster DNS'; " +
  "node.warn('[token-telemetry] BFF post failed: ' + (err && err.message ? err.message : err) + ' [target=' + target + ' category=' + (payload && payload.category) + ' code=' + (code || 'n/a') + ']' + hint); }); " +
  "req.setTimeout(5000, () => { req.destroy(new Error('timeout after 5000ms')); });";

const OLD_STATUS =
  "node.warn('[token-telemetry] BFF returned HTTP ' + res.statusCode + ' for ' + payload.category);";

const NEW_STATUS =
  "node.warn('[token-telemetry] BFF returned HTTP ' + res.statusCode + ' for ' + payload.category + ' [target=' + (url.protocol + '//' + url.host + url.pathname) + ']');";

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

function main() {
  const raw = fs.readFileSync(FLOW_PATH, "utf8");

  if (raw.includes("tt_diag_v1")) {
    console.log("Already patched (tt_diag_v1 marker present). Nothing to do.");
    return;
  }

  const errCount = countOccurrences(raw, OLD_ERR);
  const statusCount = countOccurrences(raw, OLD_STATUS);

  if (errCount === 0) {
    console.error(
      "ERROR: expected token-telemetry error line not found. Flow may have changed; aborting without writing."
    );
    process.exit(1);
  }

  let next = raw.split(OLD_ERR).join(NEW_ERR);
  next = next.split(OLD_STATUS).join(NEW_STATUS);

  fs.writeFileSync(FLOW_PATH, next);
  console.log(
    `Done: enhanced ${errCount} error handler(s) and ${statusCount} status warning(s). Wrote ${FLOW_PATH}.`
  );
}

main();

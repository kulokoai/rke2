"use strict";
// node --test tests/document_name_payload.test.cjs
// WP-AC1 (AC1-γ): scripts/patch-flows-document-name-payload.cjs against the
// repo's flow. The stamped line is run as shipped, on the same source ->
// document_name table kuloko-api's parent_of is tested against
// (backend/tests/fixtures/document_name_cases.json).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const docName = require("../scripts/patch-flows-document-name-payload.cjs");

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, "../appliance/ragtiny.json"), "utf8"));
const CASES = JSON.parse(fs.readFileSync(
  path.join(__dirname, "../backend/tests/fixtures/document_name_cases.json"), "utf8")).cases;
const BUILD = "aaa004buildqdrant";
const build = flows => flows.find(n => n.id === BUILD);
// The flow as it was before this patch, whether or not the repo's flow carries it.
const unpatched = () => {
  const flows = structuredClone(seed);
  const node = build(flows);
  node.func = node.func.split(docName.anchors.INSERT).join(docName.anchors.ANCHOR);
  return flows;
};
// The one stamped line, lifted out of the patched node and run on its own.
const stampOf = func => {
  const line = func.split("\n").find(l => l.includes("point.payload.document_name ="));
  assert.ok(line, "no document_name stamp in build qdrant req");
  return new Function("src", "point", line);
};

test("the repo's flow already carries the stamp", () => {
  assert.ok(build(seed).func.includes(docName.MARKER));
});

test("patching the unpatched flow adds the stamp once, and only to build qdrant req", () => {
  const before = unpatched();
  const after = docName.patch(structuredClone(before));
  assert.ok(build(after).func.includes(docName.MARKER));
  for (let i = 0; i < before.length; i++) {
    if (before[i].id !== BUILD) assert.deepEqual(after[i], before[i]);
  }
  const again = docName.patch(structuredClone(after));
  assert.deepEqual(again, after, "second run must be a no-op");
});

test("the stamp equals kuloko-api's parent_of on the shared table", () => {
  const stamp = stampOf(build(seed).func);
  for (const [source, expected] of CASES) {
    const point = { payload: {} };
    stamp(source, point);
    assert.equal(point.payload.document_name, expected, source);
  }
});

test("a flow without the anchor is refused, not guessed at", () => {
  const flows = unpatched();
  build(flows).func = build(flows).func.split(docName.anchors.ANCHOR).join("");
  assert.throws(() => docName.patch(flows), /anchor not found exactly once/);
});

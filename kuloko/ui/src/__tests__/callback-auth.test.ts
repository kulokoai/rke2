import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeCallbackSignature, verifyCallbackSignature } from "@/lib/ingestion/callbackAuth";

const SECRET = "test-secret-1234567890-abcdefghijklmnop";

describe("callbackAuth", () => {
  const originalSecret = process.env.INGESTION_CALLBACK_SECRET;

  beforeEach(() => {
    process.env.INGESTION_CALLBACK_SECRET = SECRET;
  });

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.INGESTION_CALLBACK_SECRET;
    else process.env.INGESTION_CALLBACK_SECRET = originalSecret;
  });

  it("accepts a signature computed with the same secret", () => {
    const body = JSON.stringify({ stage: "indexed", documentId: "doc1", chunkCount: 4 });
    const sig = computeCallbackSignature(body, SECRET);
    expect(verifyCallbackSignature(body, sig)).toEqual({ ok: true });
  });

  it("rejects a tampered body", () => {
    const body = JSON.stringify({ stage: "indexed", documentId: "doc1", chunkCount: 4 });
    const sig = computeCallbackSignature(body, SECRET);
    const tampered = body.replace("doc1", "doc2");
    expect(verifyCallbackSignature(tampered, sig)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("rejects when no header is provided", () => {
    expect(verifyCallbackSignature("anything", null)).toEqual({
      ok: false,
      reason: "missing_header"
    });
  });

  it("rejects when header has wrong format", () => {
    expect(verifyCallbackSignature("anything", "md5=deadbeef")).toEqual({
      ok: false,
      reason: "malformed_header"
    });
    expect(verifyCallbackSignature("anything", "sha256=zzz")).toEqual({
      ok: false,
      reason: "malformed_header"
    });
  });

  it("rejects when secret is missing from env", () => {
    delete process.env.INGESTION_CALLBACK_SECRET;
    expect(verifyCallbackSignature("anything", "sha256=abcd")).toEqual({
      ok: false,
      reason: "missing_secret"
    });
  });

  it("rejects when digest length differs", () => {
    expect(verifyCallbackSignature("anything", "sha256=" + "ab".repeat(10))).toEqual({
      ok: false,
      reason: "length_mismatch"
    });
  });

  it("is case-insensitive on the header", () => {
    const body = JSON.stringify({ stage: "queued", documentId: "doc1" });
    const sig = computeCallbackSignature(body, SECRET).toUpperCase();
    expect(verifyCallbackSignature(body, sig)).toEqual({ ok: true });
  });
});

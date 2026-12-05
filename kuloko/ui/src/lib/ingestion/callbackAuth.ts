import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * HMAC-SHA256 verification for the Node-RED → BFF ingestion callback.
 *
 * Contract:
 *   - shared secret is provided via INGESTION_CALLBACK_SECRET env var
 *   - signature header value is "sha256=<lowercase hex>" computed over the
 *     raw (untouched) request body bytes
 *   - constant-time comparison via crypto.timingSafeEqual to defeat timing
 *     side-channels
 *
 * Returns:
 *   - { ok: true } when the signature matches
 *   - { ok: false, reason } with one of:
 *       missing_secret  → server is misconfigured (no env var); 503-equivalent
 *       missing_header  → caller didn't send X-Signature
 *       malformed_header → header isn't sha256=<hex>
 *       length_mismatch → header has wrong digest length
 *       mismatch         → signature did not match the body
 */
export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: "missing_secret" | "missing_header" | "malformed_header" | "length_mismatch" | "mismatch" };

export function getCallbackSecret(): string | null {
  const value = process.env.INGESTION_CALLBACK_SECRET;
  if (!value || value.trim().length === 0) return null;
  return value;
}

export function verifyCallbackSignature(
  rawBody: string,
  signatureHeader: string | null
): VerifyResult {
  const secret = getCallbackSecret();
  if (!secret) return { ok: false, reason: "missing_secret" };
  if (!signatureHeader) return { ok: false, reason: "missing_header" };

  const lower = signatureHeader.trim().toLowerCase();
  if (!lower.startsWith("sha256=")) return { ok: false, reason: "malformed_header" };
  const providedHex = lower.slice(7);
  if (!/^[0-9a-f]+$/.test(providedHex)) return { ok: false, reason: "malformed_header" };

  const expectedHex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

  if (providedHex.length !== expectedHex.length) {
    return { ok: false, reason: "length_mismatch" };
  }

  const match = timingSafeEqual(
    Buffer.from(providedHex, "hex"),
    Buffer.from(expectedHex, "hex")
  );
  return match ? { ok: true } : { ok: false, reason: "mismatch" };
}

export function computeCallbackSignature(rawBody: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

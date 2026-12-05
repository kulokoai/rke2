import { NextRequest, NextResponse } from "next/server";
import { getCallbackSecret, verifyCallbackSignature } from "@/lib/ingestion/callbackAuth";

/**
 * WP6 — ingestion callback RELAY (SQLite retirement).
 *
 * Node-RED still POSTs progress callbacks here (BFF_CALLBACK_URL on Mike's
 * node-red service is untouched), HMAC-signed exactly as before. Instead of
 * writing Document/IngestionAttempt/AuditEvent rows into SQLite, the verified
 * event is forwarded to kuloko-api, which stores it in the control-plane
 * Postgres (ingestion_events) where the Data Ingestion screen reads it.
 *
 * Responses mirror the old contract: 401 bad signature, 503 missing secret,
 * 204 accepted (idempotent from the flow's perspective — never a retry storm).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KULOKO_API_URL = process.env.KULOKO_API_URL || "http://kuloko-api:8000";

export async function POST(req: NextRequest) {
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return NextResponse.json({ error: "Failed to read request body" }, { status: 400 });
  }

  const verification = verifyCallbackSignature(rawBody, req.headers.get("x-signature"));
  if (!verification.ok) {
    if (verification.reason === "missing_secret") {
      return NextResponse.json(
        { error: "INGESTION_CALLBACK_SECRET is not configured on the server." },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Body is not valid JSON" }, { status: 400 });
  }

  try {
    const response = await fetch(`${KULOKO_API_URL}/internal/ingestion/callback`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Internal-network hop; kuloko-api compares the shared secret in
        // constant time. Never exposed through Caddy (/internal/* unrouted).
        "X-Ingestion-Secret": getCallbackSecret() ?? ""
      },
      body: JSON.stringify({
        documentId: event.documentId ?? event.contentHash ?? null,
        displayName: event.displayName ?? null,
        stage: String(event.stage ?? "unknown"),
        attemptNumber: typeof event.attemptNumber === "number" ? event.attemptNumber : null,
        chunkCount: typeof event.chunkCount === "number" ? event.chunkCount : null,
        occurredAt: typeof event.occurredAt === "string" ? event.occurredAt : null,
        detail: {
          errorStage: event.errorStage ?? null,
          errorMessage: event.errorMessage ?? null,
          triggeredBy: event.triggeredBy ?? null
        }
      })
    });
    if (!response.ok) {
      console.error(`[ingestion-relay] kuloko-api returned ${response.status}`);
    }
  } catch (err) {
    // Swallow relay failures with a log line: the flow must never see retry
    // storms, and indexing itself is unaffected (chunks land in Qdrant).
    console.error("[ingestion-relay] forward failed", err);
  }

  return new NextResponse(null, { status: 204 });
}

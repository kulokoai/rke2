import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyCallbackSignature } from "@/lib/ingestion/callbackAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const eventSchema = z.object({
  category: z.enum(["ingestion", "query", "inference", "bm25_ingestion", "bm25_query"]),
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  estimated: z.boolean().optional(),
  model: z.string().optional().nullable(),
  resourceType: z.string().optional().nullable(),
  resourceId: z.string().optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional()
});

const bodySchema = z.union([
  eventSchema,
  z.object({
    events: z.array(eventSchema).min(1)
  })
]);

/**
 * Internal token telemetry endpoint for Node-RED ingestion batches.
 * Auth: HMAC-SHA256 via INGESTION_CALLBACK_SECRET (same as ingestion callbacks).
 */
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
    return NextResponse.json(
      { error: `Signature verification failed: ${verification.reason}` },
      { status: 401 }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Body is not valid JSON" }, { status: 400 });
  }

  const validation = bodySchema.safeParse(parsedJson);
  if (!validation.success) {
    return NextResponse.json(
      { error: "Invalid token payload", issues: validation.error.issues },
      { status: 400 }
    );
  }

  // WP7 (SQLite retirement, close-out): events are validated and acknowledged
  // but NOT persisted. This was the last writer of /data/db.sqlite — the flow
  // fire-and-forgets and only needs the 204; the usage dashboard this data fed
  // is parked to Phase 1, which gets a control-plane sink instead.
  return new NextResponse(null, { status: 204 });
}

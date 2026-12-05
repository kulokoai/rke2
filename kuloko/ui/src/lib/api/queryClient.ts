import { QueryRequest, QueryResponse } from "@/lib/types/query";
import { withDisplayName } from "@/lib/chat/sources";

export async function submitQuery(request: QueryRequest): Promise<QueryResponse> {
  const response = await fetch("/api/query", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(request)
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Query failed (${response.status}): ${details}`);
  }

  const payload = (await response.json()) as QueryResponse | Record<string, unknown>;
  if ("type" in payload && payload.type === "dashboard") {
    return {
      answer: JSON.stringify(payload),
      model: "dashboard"
    };
  }

  if (!("answer" in payload) || !payload.answer || !("model" in payload) || !payload.model) {
    throw new Error("Backend returned an unexpected query response payload.");
  }

  return {
    answer: typeof payload.answer === "string" ? payload.answer : JSON.stringify(payload.answer),
    model: String(payload.model),
    // WP-AC2: each source shows its display name; `source` stays the identity.
    sources: Array.isArray(payload.sources)
      ? (payload.sources as NonNullable<QueryResponse["sources"]>).map((s) => withDisplayName(s))
      : undefined,
    images: Array.isArray(payload.images) ? (payload.images as QueryResponse["images"]) : undefined
  };
}

/**
 * WP-AC2 — documents are named by their display name everywhere; the
 * identity (`report__a1b2c3d4e5f6.pdf`) stays in links, keys and API calls.
 *
 * - The query stream stamps `displayName` onto answer sources from each
 *   source's own `display_name`, else the classification frame's
 *   `display_names` map. `source` stays the identity.
 * - The retrieval frame's sources carry it too (the Search tabs).
 * - An answer whose text names the display name (the gateway rewrites
 *   identities, γ) still marks that source as used.
 * - Face results name the photo by its display name.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/components/media/EvidenceImage", () => ({
  EvidenceImage: ({ alt }: { alt: string }) => <img alt={alt} />
}));

import { submitQueryStream } from "@/lib/api/queryStreamClient";
import { citedSourceKeys, dedupeSources, withDisplayName } from "@/lib/chat/sources";
import { sourcesFromFrame } from "@/lib/search/results";
import { FaceResults } from "@/components/search/FaceResults";

const ID = "report__a1b2c3d4e5f6.pdf";
const ID2 = "memo__0123456789ab.txt";

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WP-AC2 — query sources carry the display name", () => {
  it("stamps displayName from the frame's display_names and from a source's own display_name", async () => {
    const frames = [
      `data: ${JSON.stringify({
        type: "classification",
        sources: {
          [ID]: { code: "PA", rank: 1, display_label: "Protected A" },
          [ID2]: { code: "PA", rank: 1, display_label: "Protected A" }
        },
        display_names: { [ID]: "report.pdf" }
      })}\n\n`,
      `data: ${JSON.stringify({
        type: "answer",
        answer: "See report.pdf and memo.txt.",
        model: "m",
        sources: [{ source: ID }, { source: ID2, display_name: "memo.txt" }, { source: "legacy.pdf" }]
      })}\n\n`
    ];
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(frames)));
    const res = await submitQueryStream({ query: "q" });
    const [a, b, c] = res.sources ?? [];
    expect(a.source).toBe(ID); // the identity, for links
    expect(a.displayName).toBe("report.pdf");
    expect(a.classification?.code).toBe("PA");
    expect(b.displayName).toBe("memo.txt");
    // Positive control: a legacy source with no display name is left as is.
    expect(c.displayName).toBeUndefined();
    expect(c.source).toBe("legacy.pdf");
  });

  it("the retrieval frame's sources show their display names", () => {
    const sources = sourcesFromFrame({
      type: "classification",
      sources: { [ID]: { code: "PA", rank: 1, display_label: "Protected A" } },
      display_names: { [ID]: "report.pdf" }
    });
    expect(sources[0]).toMatchObject({ source: ID, displayName: "report.pdf" });
  });

  it("an answer naming the display name marks the source as used (γ)", () => {
    const sources = [withDisplayName({ source: ID, display_name: "report.pdf" })];
    expect(citedSourceKeys(sources, "Sources: report.pdf").has(ID)).toBe(true);
    // Positive control: a name the answer does not use marks nothing.
    expect(citedSourceKeys(sources, "Sources: other.pdf").size).toBe(0);
  });

  it("dedupe keeps the display name a duplicate carries", () => {
    const out = dedupeSources([
      { source: ID, displayName: "report.pdf" },
      { source: ID, byteSize: 10, indexedAt: "2026-11-04T00:00:00Z" }
    ]);
    expect(out[0].displayName).toBe("report.pdf");
  });
});

describe("WP-AC2 — face results name the photo by its display name", () => {
  it("shows display_name, not the identity", () => {
    render(
      <FaceResults
        state={{
          status: "done",
          matches: [
            {
              id: "f1",
              score: null,
              source: "photo__a1b2c3d4e5f6.jpg",
              display_name: "photo.jpg",
              description: "a person",
              classification: "Protected A",
              image_url: "/api/faces/images/f1"
            }
          ]
        }}
      />
    );
    expect(screen.getByText("photo.jpg")).toBeInTheDocument();
    expect(screen.queryByText("photo__a1b2c3d4e5f6.jpg")).toBeNull();
  });
});

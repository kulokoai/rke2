/**
 * WPA-3 regression pin — the citation freshness chip's data path.
 *
 * Mub's Phase A hand-testing found the Red "expired/stale" chip missing on
 * chat citations even though the register chip and the SSE contract were
 * correct. This test drives submitQueryStream with the EXACT frame
 * sequence captured from the live gate (2026-07-18) and asserts the
 * returned sources carry freshness + classification; a second case pins
 * the grouping/dedupe path the SourceDrawer renders from.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { submitQueryStream } from "@/lib/api/queryStreamClient";
import { dedupeSources, groupSourcesByKind } from "@/lib/chat/sources";
import type { QuerySource } from "@/lib/types/query";

const FRAMES = [
  `data: {"type":"classification","clearance":{"rank":2,"code":"PROTECTED_B","display_label":"Protected B"},"sources":{"Expired Procedures Notice.txt":{"code":"UNCLASSIFIED","rank":0,"display_label":"Unclassified"}},"freshness":{"Expired Procedures Notice.txt":{"colour":"red","reason":"Red: expired 2025-01-01"}}}\n\n`,
  `data: {"type":"stage","name":"received","ts":1}\n\n`,
  `data: {"type":"stage","name":"retrieved","count":2,"ts":2}\n\n`,
  `: keepalive\n\n`,
  `data: {"type":"answer","answer":"The amber falcon relay code is falcon-207.","model":"qwen2.5:14b-instruct-q4_K_M","sources":[{"source":"Expired Procedures Notice.txt"}]}\n\n`,
  `data: {"type":"done","ts":3}\n\n`
];

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("citation freshness (WPA-3)", () => {
  it("stamps freshness + classification from the SSE frame onto answer sources", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(FRAMES)));

    const response = await submitQueryStream({ query: "What is the amber falcon relay code?" });

    expect(response.sources).toHaveLength(1);
    const source = response.sources?.[0];
    expect(source?.source).toBe("Expired Procedures Notice.txt");
    expect(source?.classification?.code).toBe("UNCLASSIFIED");
    // THE chip datum — its absence silently defeats the D3 default (a).
    expect(source?.freshness).toEqual({
      colour: "red",
      reason: "Red: expired 2025-01-01"
    });
  });

  it("keeps freshness through dedupe/grouping (the SourceDrawer path)", () => {
    const stamped: QuerySource[] = [
      {
        source: "Expired Procedures Notice.txt",
        freshness: { colour: "red", reason: "Red: expired 2025-01-01" },
        classification: { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" }
      },
      // A second, "richer" duplicate entry WITHOUT the stamp must not win
      // the dedupe and silently strip the chip.
      {
        source: "Expired Procedures Notice.txt",
        displayName: "Expired Procedures Notice.txt",
        byteSize: 1234,
        indexedAt: "2026-07-17T00:00:00Z"
      }
    ];
    const deduped = dedupeSources(stamped);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].freshness?.colour).toBe("red");
    const groups = groupSourcesByKind(stamped);
    expect(groups[0].sources[0].freshness?.colour).toBe("red");
  });
});

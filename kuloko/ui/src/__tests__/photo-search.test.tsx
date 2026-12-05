/**
 * WP-V3a — photo search, first usable version: "Photo taken between" in the
 * Advanced filters, and photo sources shown as photos with when they were
 * taken. Server-side rules (allow-list, inline gate) are pinned by
 * tests/query_filters_unit.py and tests/media_inline_unit.py.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { submitQueryStream } from "@/lib/api/queryStreamClient";
import { SourceDrawer } from "@/components/chat/KulokoChatShell";
import {
  EMPTY_ADVANCED_FILTERS,
  advancedFiltersToRequest,
  countActiveAdvancedFilters
} from "@/components/chat/AdvancedQueryPanel";
import { countRequestFilters, describeRequestFilters } from "@/lib/chat/answerSettings";
import { hasAnyFilterInput } from "@/lib/query/advancedFilters";
import { documentInlineUrl, isInlinePhoto } from "@/lib/api/documentsClient";
import { revokeAllApplianceMedia } from "@/lib/media/applianceImage";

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

beforeEach(() => vi.restoreAllMocks());
afterEach(() => {
  revokeAllApplianceMedia();
  vi.unstubAllGlobals();
});

function stubPhotoFetch() {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff])]), {
      status: 200, headers: { "Content-Type": "image/jpeg" }
    }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("URL", Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:thumb-1"), revokeObjectURL: vi.fn()
  }));
  return fetchMock;
}

describe("Photo taken between — request wiring", () => {
  it("sends the camera-clock range and counts it as one filter", () => {
    const state = {
      ...EMPTY_ADVANCED_FILTERS,
      capturedFrom: "2026-10-18T17:00",
      capturedTo: "2026-10-18T21:00"
    };
    const request = advancedFiltersToRequest(state);
    expect(request).toEqual({
      captured_from: "2026-10-18T17:00",
      captured_to: "2026-10-18T21:00"
    });
    expect(countActiveAdvancedFilters(state)).toBe(1);
    expect(countRequestFilters(request)).toBe(1);
    expect(describeRequestFilters(request)).toBe(
      "Photo taken 2026-10-18 17:00 to 2026-10-18 21:00"
    );
    expect(hasAnyFilterInput(request)).toBe(true);
  });

  it("positive control: no capture range sends nothing", () => {
    expect(advancedFiltersToRequest(EMPTY_ADVANCED_FILTERS)).toBeUndefined();
    expect(hasAnyFilterInput({ captured_from: "not a date" })).toBe(false);
  });
});

describe("Photo sources", () => {
  it("stamps capture time from the classification frame onto the answer's photo", async () => {
    const frames = [
      `data: {"type":"classification","sources":{},"captures":{"van.jpg":{"local":"2026-10-18T19:42:10","source":"exif","camera":"Elm St gas station"}}}\n\n`,
      `data: {"type":"answer","answer":"A yellow van.","model":"qwen","sources":[{"source":"van.jpg"},{"source":"notes.pdf"}]}\n\n`
    ];
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(frames)));
    const response = await submitQueryStream({ query: "yellow van" });
    expect(response.sources?.[0].capture).toEqual({
      local: "2026-10-18T19:42:10", source: "exif", camera: "Elm St gas station"
    });
    expect(response.sources?.[1].capture).toBeUndefined();
  });

  it("the drawer FETCHES the photo through the gated inline route (desktop-safe), and says when it was taken", async () => {
    const fetchMock = stubPhotoFetch();
    render(
      <SourceDrawer
        title="Sources"
        sources={[{
          source: "van.jpg",
          capture: { local: "2026-10-18T19:42:10", source: "operator", camera: "Elm St" }
        }]}
        onClose={() => {}}
      />
    );
    const img = await screen.findByRole("img", { name: "Photo: van.jpg" });
    // fetch(), not <img src="/api/...">: only fetch reaches the appliance in
    // the desktop app (shell/apiFetch.ts).
    expect(fetchMock.mock.calls[0][0]).toBe("/api/documents/van.jpg/preview");
    expect(img.getAttribute("src")).toBe("blob:thumb-1");
    const line = screen.getByTestId("source-capture").textContent ?? "";
    expect(line).toMatch(/^Taken .*2026.* by the camera's clock \(entered by the uploader\) · Elm St$/);
  });

  it("WP-F0D: the thumbnail opens the in-app viewer, not an /api/ link (which saved the photo to Downloads in the desktop app)", async () => {
    const fetchMock = stubPhotoFetch();
    render(<SourceDrawer title="Sources" sources={[{ source: "van.jpg" }]} onClose={() => {}} />);
    const thumb = await screen.findByRole("img", { name: "Photo: van.jpg" });
    expect(thumb.closest("a")).toBeNull();
    expect(thumb.getAttribute("draggable")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "View van.jpg" }));
    const dialog = screen.getByRole("dialog");
    // The explicit, audited download is the way out (decision 2026-10-26).
    const download = screen.getByRole("link", { name: "Download" });
    expect(download.getAttribute("href")).toBe("/api/documents/van.jpg");
    expect(download.hasAttribute("download")).toBe(true);
    // The viewer reuses the thumbnail's request: one fetch, one audit row.
    await screen.findAllByRole("img", { name: "Photo: van.jpg" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dialog.isConnected).toBe(false);
  });

  it("an untimed photo says so, and a refused fetch shows no image (never a broken one)", async () => {
    const fetchMock = vi.fn(async () => new Response("document not found", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SourceDrawer title="Sources" sources={[{ source: "scan.png" }]} onClose={() => {}} />);
    expect(screen.getByTestId("source-capture").textContent).toBe("Time taken not recorded");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("positive control: a non-photo source shows no photo block", () => {
    render(<SourceDrawer title="Sources" sources={[{ source: "report.pdf" }]} onClose={() => {}} />);
    expect(screen.queryByTestId("source-capture")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("inline URLs encode the filename and only photos qualify", () => {
    expect(documentInlineUrl("cam 1/#2.jpg")).toBe("/api/documents/cam%201%2F%232.jpg?inline=1");
    expect(isInlinePhoto("A.JPEG")).toBe(true);
    expect(isInlinePhoto("a.svg")).toBe(false);
    expect(isInlinePhoto("a.jpg.html")).toBe(false);
  });
});

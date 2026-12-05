/**
 * WP-F1P — the Photos lens: the search keeps the photos and drops the AI
 * answer; the block shows the photos, how they matched, and when they were
 * taken, with security chips outside the pixels.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

const cp = vi.hoisted(() => ({ redirectToLogin: vi.fn() }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/controlPlane")>()),
  redirectToLogin: cp.redirectToLogin
}));

import { PHOTO_MATCH_NOTE, PhotoResultBlock, type PhotoBlockData } from "@/components/search/PhotoResultBlock";
import { revokeAllApplianceMedia } from "@/lib/media/applianceImage";
import { isPhotoSource, searchPhotos } from "@/lib/search/photoSearch";

function sse(frames: object[], tail = true): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(enc.encode(`data: ${JSON.stringify(f)}\n\n`));
      if (tail) controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const RETRIEVAL = {
  type: "classification",
  clearance: { code: "PB", rank: 2, display_label: "Protected B" },
  sources: {
    "ski_lift.jpg": { code: "PA", rank: 1, display_label: "Protected A" },
    "incident_report.pdf": { code: "PA", rank: 1, display_label: "Protected A" },
    "slope_02.png": { code: "PB", rank: 2, display_label: "Protected B" },
    "scan.tif": { code: "PA", rank: 1, display_label: "Protected A" }
  },
  // WP-AC4a: changed on purpose — the frame key is `labels`, each a LIST.
  labels: { "slope_02.png": [{ key: "op-n", label: "Operation Northfield" }] },
  captures: { "ski_lift.jpg": { local: "2026-10-18T19:42:10", source: "exif", camera: "Lift 3" } },
  excerpts: {
    "ski_lift.jpg": { excerpt: "A person in a green and yellow ski parka stands on skis.", page: null },
    "slope_02.png": { excerpt: "A skier in a red jacket on a snowy slope.", page: null }
  }
};

beforeEach(() => {
  vi.restoreAllMocks();
  cp.redirectToLogin.mockReset();
});
afterEach(() => {
  revokeAllApplianceMedia();
  vi.unstubAllGlobals();
});

describe("searchPhotos", () => {
  it("asks for generate:false and keeps the retrieval frame's photos, in rank order", async () => {
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      // The answer frame never needs to arrive: the stream stays open.
      return sse([RETRIEVAL], false);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await searchPhotos({ query: "skiing", top_k: 30 });

    expect(result.photos.map((p) => p.source)).toEqual(["ski_lift.jpg", "slope_02.png", "scan.tif"]);
    expect(result.otherCount).toBe(1);
    expect(result.photos[0]).toEqual({
      source: "ski_lift.jpg",
      classification: { code: "PA", rank: 1, display_label: "Protected A" },
      capture: { local: "2026-10-18T19:42:10", source: "exif", camera: "Lift 3" },
      description: "A person in a green and yellow ski parka stands on skis."
    });
    // WP-AC4a: changed on purpose — `labels`, a list.
    expect(result.photos[1].labels).toEqual([{ key: "op-n", label: "Operation Northfield" }]);
    expect("labels" in result.photos[0]).toBe(false); // absent, not null (D4) — WP-AC4a: changed on purpose
    // WP-S2: every source the search found is kept, in the same rank order,
    // for the Documents tab — the document too, with its passage.
    expect(result.sources.map((s) => s.source)).toEqual(Object.keys(RETRIEVAL.sources));
    expect(result.sources[1]).toEqual({
      source: "incident_report.pdf",
      mediaKind: "document_pdf",
      classification: { code: "PA", rank: 1, display_label: "Protected A" }
    });
    expect(result.sources[2].labels).toEqual([{ key: "op-n", label: "Operation Northfield" }]); // WP-AC4a: changed on purpose
    expect(result.sources[0].excerpt).toBe("A person in a green and yellow ski parka stands on skis.");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/query");
    expect(JSON.parse(String(init.body))).toEqual({ query: "skiing", top_k: 30, generate: false });
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Kuloko-CSRF"]).toBe("1");
    expect(headers.Accept).toBe("text/event-stream");
    // It stopped listening once it had the photos.
    expect(signal?.aborted).toBe(true);
  });

  it("an appliance that honours generate:false answers JSON; the same photos come back", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      answer: null,
      sources: [
        { source: "ski_lift.jpg", classification: RETRIEVAL.sources["ski_lift.jpg"], excerpt: "parka" },
        { source: "incident_report.pdf" },
        { source: "ski_lift.jpg" }
      ]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const result = await searchPhotos({ query: "skiing" });
    expect(result.photos).toEqual([{
      source: "ski_lift.jpg",
      classification: RETRIEVAL.sources["ski_lift.jpg"],
      description: "parka"
    }]);
    expect(result.otherCount).toBe(1);
    expect(result.sources.map((s) => s.source)).toEqual(["ski_lift.jpg", "incident_report.pdf"]);
  });

  it("401 takes the one global sign-in path", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 401 })));
    await expect(searchPhotos({ query: "x" })).rejects.toThrow("Your session expired");
    expect(cp.redirectToLogin).toHaveBeenCalledTimes(1);
  });

  it("a refusal is one plain sentence, never the raw body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"detail":[{"loc":["body"]}]}', { status: 422 })));
    const error = await searchPhotos({ query: "x" }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain("loc");
  });

  it("the caller's Stop aborts the request", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn((_u: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })));
    const pending = searchPhotos({ query: "x" }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it("only picture files count as photos", () => {
    expect(isPhotoSource("a.JPG")).toBe(true);
    expect(isPhotoSource("b.heic")).toBe(true);
    expect(isPhotoSource("c.pdf")).toBe(false);
    expect(isPhotoSource("d.jpg.html")).toBe(false);
  });
});

function stubImages() {
  const fetchMock = vi.fn(async (_u: string, _i?: RequestInit) =>
    new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff])]), {
      status: 200, headers: { "Content-Type": "image/jpeg" }
    }));
  vi.stubGlobal("fetch", fetchMock);
  let n = 0;
  vi.stubGlobal("URL", Object.assign(URL, {
    createObjectURL: vi.fn(() => `blob:photo-${++n}`), revokeObjectURL: vi.fn()
  }));
  return fetchMock;
}

const BLOCK: PhotoBlockData = {
  photos: [
    {
      source: "ski_lift.jpg",
      classification: { code: "PA", rank: 1, display_label: "Protected A" },
      capture: { local: "2026-10-18T19:42:10", source: "exif" },
      description: "A person in a green and yellow ski parka stands on skis."
    },
    {
      source: "slope_02.png",
      classification: { code: "PB", rank: 2, display_label: "Protected B" },
      labels: [{ key: "op-n", label: "Operation Northfield" }], // WP-AC4a: changed on purpose
      capture: { local: "2026-10-18T20:15:00", source: "operator" }
    },
    { source: "scan.tif", classification: { code: "PA", rank: 1, display_label: "Protected A" } }
  ],
  otherCount: 2,
  window: { from: "2026-10-18T17:00", to: "2026-10-18T20:59", label: "Taken 18 Oct 2026 · 17:00–20:59 · camera clock" }
};

describe("PhotoResultBlock", () => {
  it("shows the photos, says how they matched, and writes no answer", async () => {
    const fetchMock = stubImages();
    render(<PhotoResultBlock block={BLOCK} />);
    expect(screen.getByText(PHOTO_MATCH_NOTE)).toBeInTheDocument();
    expect(screen.getByText("3 photos")).toBeInTheDocument();
    expect(screen.getByText(BLOCK.window!.label)).toBeInTheDocument();
    const imgs = await screen.findAllByRole("img");
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(["blob:photo-1", "blob:photo-2"]);
    // Through the gated inline route, never <img src="/api/...">. (Only the
    // image requests: the industry words also read the organisation profile.)
    expect(fetchMock.mock.calls.map((c) => c[0]).filter((u) => u.startsWith("/api/documents/"))).toEqual([
      "/api/documents/ski_lift.jpg/preview",
      "/api/documents/slope_02.png/preview"
    ]);
    expect(document.querySelector('img[src^="/api/"]')).toBeNull();
    // A file the appliance won't serve inline gets no broken image.
    expect(screen.getByText("No preview")).toBeInTheDocument();
    // WP-S2: the other documents are the Documents tab's; there is no search
    // type to switch any more.
    expect(screen.queryByText(/Switch the search type/)).toBeNull();
  });

  it("WP-S2: a tile's photo is fetched only once the tile is on screen", async () => {
    const fetchMock = stubImages();
    const observers: Array<{ callback: IntersectionObserverCallback; targets: Element[] }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        targets: Element[] = [];
        constructor(public callback: IntersectionObserverCallback) {
          observers.push(this);
        }
        observe(el: Element) {
          this.targets.push(el);
        }
        disconnect() {}
      }
    );
    render(<PhotoResultBlock block={BLOCK} />);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    // Positive control: the first tile scrolls into view, and only it loads.
    const first = observers[0];
    act(() =>
      first.callback(
        [{ isIntersecting: true, target: first.targets[0] } as IntersectionObserverEntry],
        first as unknown as IntersectionObserver
      )
    );
    expect(await screen.findByRole("img", { name: "Photo: ski_lift.jpg" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/documents/ski_lift.jpg/preview"]);
  });

  it("security chips sit below the picture, never on it", async () => {
    stubImages();
    render(<PhotoResultBlock block={BLOCK} />);
    const tile = (await screen.findByRole("button", { name: "View slope_02.png" })).closest("li")!;
    const button = within(tile).getByRole("button", { name: "View slope_02.png" });
    const chip = within(tile).getByText("Protected B");
    expect(button.contains(chip)).toBe(false);
    expect(within(tile).getByText("Operation Northfield")).toBeInTheDocument();
    expect(button.contains(within(tile).getByText("Operation Northfield"))).toBe(false);
  });

  it("the time strip places each timed photo; untimed ones are said, not guessed", () => {
    stubImages();
    render(<PhotoResultBlock block={BLOCK} />);
    const strip = screen.getByTestId("photo-time-strip");
    expect(within(strip).getAllByRole("button")).toHaveLength(2);
    expect(screen.getByText("1 of these photos has no recorded capture time.")).toBeInTheDocument();
  });

  it("a photo opens in the in-app viewer, steps through the rest, and offers the audited Download", async () => {
    stubImages();
    render(<PhotoResultBlock block={BLOCK} />);
    fireEvent.click(await screen.findByRole("button", { name: "View ski_lift.jpg" }));
    const dialog = screen.getByRole("dialog", { name: "Photo: ski_lift.jpg" });
    expect(within(dialog).getByRole("link", { name: "Download" }).getAttribute("href")).toBe("/api/documents/ski_lift.jpg");
    expect(within(dialog).getByText(/AI-written description: A person in a green/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByRole("dialog", { name: "Photo: slope_02.png" })).toBeInTheDocument();
  });

  it("a file with no preview opens its details instead", () => {
    stubImages();
    const onOpenDetails = vi.fn();
    render(<PhotoResultBlock block={BLOCK} onOpenDetails={onOpenDetails} />);
    fireEvent.click(screen.getByRole("button", { name: "View scan.tif" }));
    expect(onOpenDetails).toHaveBeenCalledWith([BLOCK.photos[2]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the table view lists the AI-written description beside each photo", () => {
    stubImages();
    render(<PhotoResultBlock block={BLOCK} />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.getByRole("columnheader", { name: "AI-written description" })).toBeInTheDocument();
    expect(screen.getByText("A person in a green and yellow ski parka stands on skis.")).toBeInTheDocument();
  });

  it("no photos: one plain line, the same whatever the reason", () => {
    render(<PhotoResultBlock block={{ photos: [], otherCount: 0, window: null }} />);
    expect(screen.getByText("No photos matched.")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
});

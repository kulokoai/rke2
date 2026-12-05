/**
 * WP-OR1 — originals stay home (docs/WP-OR1_OriginalsStayHome_Kickoff.md).
 *
 * Results show the appliance's preview or still, never the original; where
 * the original lives is asked for only when wanted and only shown to someone
 * the document's gate lets through; a video the appliance doesn't keep shows
 * its still and its location instead of a dead player. In a browser there is
 * no "Open original" (a page cannot open a file from a path).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { OriginActions } from "@/components/media/OriginActions";
import { VideoMomentViewer } from "@/components/media/VideoMomentViewer";
import { documentPreviewUrl } from "@/lib/api/documentsClient";
import { revokeAllApplianceMedia } from "@/lib/media/applianceImage";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
let route: Route;
let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ORIGIN = {
  name: "clip__ab12.mp4",
  display_name: "clip.mp4",
  recorded: true,
  location: "\\\\fs01\\evidence\\2026\\clip.mp4",
  location_kind: "network",
  sha256: "ab".repeat(32),
  size_bytes: 1234,
  original_kept: false,
  on_appliance: false
};

beforeEach(() => {
  route = () => new Response("document not found", { status: 404 });
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    route(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init)
  );
  vi.stubGlobal("fetch", fetchMock);
  let n = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: vi.fn(() => `blob:or1-${++n}`), revokeObjectURL: vi.fn() })
  );
});
afterEach(() => {
  cleanup();
  revokeAllApplianceMedia();
  vi.unstubAllGlobals();
});

const called = () => fetchMock.mock.calls.map((c) => String(c[0]));

describe("the picture a result shows", () => {
  it("is the preview, or the still for a moment — never the original", () => {
    expect(documentPreviewUrl("van__1.png")).toBe("/api/documents/van__1.png/preview");
    expect(documentPreviewUrl("clip #1.mp4", 81)).toBe("/api/documents/clip%20%231.mp4/preview?at=81");
    expect(documentPreviewUrl("clip.mp4", -3)).toBe("/api/documents/clip.mp4/preview?at=0");
  });
});

describe("where the original lives", () => {
  it("is asked for only on a click, then shows the path and Copy path (no Open in a browser)", async () => {
    route = (url) => (url.endsWith("/origin") ? json(ORIGIN) : new Response("", { status: 404 }));
    render(<OriginActions document="clip__ab12.mp4" />);
    expect(called()).toEqual([]); // every read is audited: nothing until wanted
    fireEvent.click(screen.getByRole("button", { name: "Where is the original?" }));
    expect(await screen.findByText(ORIGIN.location)).toBeTruthy();
    expect(called()).toEqual(["/api/documents/clip__ab12.mp4/origin"]);
    expect(screen.getByRole("button", { name: "Copy path" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open original/ })).toBeNull();
    expect(screen.getByText(/On a network share\./)).toBeTruthy();
  });

  it("a document the caller can't see shows nothing at all (D4)", async () => {
    route = () => new Response(JSON.stringify({ detail: "document not found" }), { status: 404 });
    const { container } = render(<OriginActions document="hidden.pdf" eager />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {});
    expect(container.textContent).toBe("");
  });

  it("a document from before originals could stay home shows nothing: the appliance has it", async () => {
    route = () => json({ ...ORIGIN, recorded: false, location: null, location_kind: "none", on_appliance: true });
    const { container } = render(<OriginActions document="old.pdf" eager />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {});
    expect(container.textContent).toBe("");
  });

  it("an upload with no recorded location says so plainly", async () => {
    route = () => json({ ...ORIGIN, location: null, location_kind: "none" });
    render(<OriginActions document="x.pdf" eager />);
    expect(await screen.findByTestId("origin-unrecorded")).toBeTruthy();
    expect(screen.getByTestId("origin-unrecorded").textContent).toMatch(/wasn't recorded, and the appliance doesn't keep it/);
  });
});

describe("a video the appliance doesn't keep", () => {
  it("shows the still for that moment and where the original lives, not a dead player", async () => {
    route = (url) => {
      if (url.endsWith("?inline=1")) return new Response("document not found", { status: 404 });
      if (url.includes("/preview?at=81")) return new Response(JPEG, { status: 200, headers: { "Content-Type": "image/jpeg" } });
      if (url.endsWith("/origin")) return json(ORIGIN);
      return new Response("", { status: 404 });
    };
    render(<VideoMomentViewer source="clip__ab12.mp4" moment={81} onClose={() => {}} />);
    expect(await screen.findByText(/doesn.t keep this video/)).toBeTruthy();
    expect(await screen.findByRole("img", { name: "clip__ab12.mp4 at 1:21" })).toBeTruthy();
    expect(await screen.findByText(ORIGIN.location)).toBeTruthy();
    // No Download for a file the appliance no longer holds.
    expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
    expect(called()).toContain("/api/documents/clip__ab12.mp4/preview?at=81");
  });
});

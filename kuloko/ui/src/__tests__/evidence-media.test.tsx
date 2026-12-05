/**
 * WP-F0D — evidence images: one desktop-safe loader (fetch → blob:), one way
 * out (the explicit, audited Download), and nothing left behind on sign-out.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

import { EvidenceImage } from "@/components/media/EvidenceImage";
import { EvidenceLightbox } from "@/components/media/EvidenceLightbox";
import {
  KEEP_AFTER_RELEASE_MS,
  liveApplianceMediaCount,
  revokeAllApplianceMedia
} from "@/lib/media/applianceImage";

const PHOTO = "/api/documents/van.jpg?inline=1";

function imageResponse(type = "image/jpeg", extraHeaders: Record<string, string> = {}) {
  // Raw bytes, not a jsdom Blob: undici's Response would stringify a foreign
  // Blob to "[object Blob]", and the magic-byte check would see that.
  return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]), {
    status: 200,
    headers: { "Content-Type": type, ...extraHeaders }
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
let created: ReturnType<typeof vi.fn>;
let revoked: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => imageResponse());
  vi.stubGlobal("fetch", fetchMock);
  let n = 0;
  created = vi.fn(() => `blob:ev-${++n}`);
  revoked = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
});
afterEach(() => {
  revokeAllApplianceMedia();
  vi.unstubAllGlobals();
});

describe("EvidenceImage — loading", () => {
  it("positive control: fetches the appliance URL and shows it from a blob: URL", async () => {
    render(<EvidenceImage src={PHOTO} alt="Photo: van" />);
    const img = await screen.findByRole("img", { name: "Photo: van" });
    expect(fetchMock.mock.calls[0][0]).toBe(PHOTO);
    expect(img.getAttribute("src")).toBe("blob:ev-1");
  });

  it.each([
    ["refused (403)", () => new Response("forbidden", { status: 403 })],
    ["missing (404)", () => new Response("document not found", { status: 404 })],
    ["not an image", () => imageResponse("text/html")],
    ["over the size cap", () => imageResponse("image/jpeg", { "Content-Length": String(64 * 1024 * 1024) })],
    ["a network failure", () => { throw new TypeError("appliance unreachable"); }]
  ])("%s shows nothing at all — never a broken image", async (_label, respond) => {
    fetchMock.mockImplementation(async () => respond());
    const { container } = render(<EvidenceImage src={PHOTO} alt="Photo: van" />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {});
    expect(container.querySelector("img")).toBeNull();
    expect(created).not.toHaveBeenCalled();
  });

  it("an appliance without the inline route sends a photo as a plain download: shown if the bytes ARE a photo", async () => {
    fetchMock.mockImplementation(async () => imageResponse("application/octet-stream"));
    render(<EvidenceImage src={PHOTO} alt="Photo: van" />);
    const img = await screen.findByRole("img", { name: "Photo: van" });
    expect(img.getAttribute("src")).toBe("blob:ev-1");
    expect((created.mock.calls[0] as unknown as [Blob])[0].type).toBe("image/jpeg");
  });

  it("…but a plain download whose bytes are NOT a photo shows nothing", async () => {
    fetchMock.mockImplementation(async () =>
      new Response("<html><script>x</script></html>", {
        status: 200, headers: { "Content-Type": "application/octet-stream" }
      }));
    const { container } = render(<EvidenceImage src={PHOTO} alt="x" />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {});
    expect(container.querySelector("img")).toBeNull();
    expect(created).not.toHaveBeenCalled();
  });

  it("D4: a refused image and a missing one render identically", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("", { status: 403 }));
    const refused = render(<EvidenceImage src="/api/documents/a.jpg?inline=1" alt="a" />);
    fetchMock.mockImplementationOnce(async () => new Response("", { status: 404 }));
    const missing = render(<EvidenceImage src="/api/documents/b.jpg?inline=1" alt="b" />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(refused.container.innerHTML).toBe(missing.container.innerHTML);
  });

  it("two views of one photo share one request (one audit row), released with the last", async () => {
    const first = render(<EvidenceImage src={PHOTO} alt="thumb" />);
    const second = render(<EvidenceImage src={PHOTO} alt="viewer" />);
    await screen.findByRole("img", { name: "thumb" });
    await screen.findByRole("img", { name: "viewer" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(liveApplianceMediaCount()).toBe(1);

    first.unmount();
    expect(revoked).not.toHaveBeenCalled();
    vi.useFakeTimers();
    try {
      second.unmount();
      // WP-S2: kept a while after the last view, then revoked.
      expect(revoked).not.toHaveBeenCalled();
      vi.advanceTimersByTime(KEEP_AFTER_RELEASE_MS);
      expect(revoked).toHaveBeenCalledWith("blob:ev-1");
      expect(liveApplianceMediaCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("WP-S2: shown again within the keep time (a tab switch), it is not downloaded again", async () => {
    const before = render(<EvidenceImage src={PHOTO} alt="on All" />);
    await screen.findByRole("img", { name: "on All" });
    before.unmount();
    render(<EvidenceImage src={PHOTO} alt="on Photos" />);
    await screen.findByRole("img", { name: "on Photos" });
    // One request, so one audited view.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(revoked).not.toHaveBeenCalled();
  });

  it("an unmount mid-load aborts the request and makes no blob", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        })
    );
    const view = render(<EvidenceImage src={PHOTO} alt="x" />);
    await vi.waitFor(() => expect(signal).toBeDefined());
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {});
    expect(created).not.toHaveBeenCalled();
  });

  it("sign-out sweep: revokeAllApplianceMedia() revokes every blob and the images disappear", async () => {
    render(<EvidenceImage src={PHOTO} alt="Photo: van" />);
    await screen.findByRole("img", { name: "Photo: van" });
    act(() => revokeAllApplianceMedia());
    expect(revoked).toHaveBeenCalledWith("blob:ev-1");
    expect(screen.queryByRole("img")).toBeNull();
    expect(liveApplianceMediaCount()).toBe(0);
  });
});

describe("EvidenceImage — the browser's own exits are closed", () => {
  it("no drag-out, no context menu (Save image as / Copy image)", async () => {
    render(<EvidenceImage src={PHOTO} alt="Photo: van" />);
    const img = await screen.findByRole("img", { name: "Photo: van" });
    expect(img.getAttribute("draggable")).toBe("false");
    // fireEvent returns false when the default was prevented.
    expect(fireEvent.contextMenu(img)).toBe(false);
    expect(fireEvent.dragStart(img)).toBe(false);
  });
});

describe("EvidenceLightbox", () => {
  it("shows the image with its caption, offers the audited Download, and closes on Escape", async () => {
    const onClose = vi.fn();
    render(
      <EvidenceLightbox
        items={[{
          src: PHOTO,
          alt: "Photo: van.jpg",
          caption: "van.jpg",
          meta: "Taken 18 Oct 2026, 7:42 PM by the camera's clock",
          downloadHref: "/api/documents/van.jpg"
        }]}
        index={0}
        onClose={onClose}
      />
    );
    const dialog = screen.getByRole("dialog", { name: "Photo: van.jpg" });
    expect(dialog.parentElement).toBe(document.body); // portal: above the drawer
    await screen.findByRole("img", { name: "Photo: van.jpg" });
    expect(screen.getByText("Taken 18 Oct 2026, 7:42 PM by the camera's clock")).toBeInTheDocument();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download.getAttribute("href")).toBe("/api/documents/van.jpg");
    expect(screen.getByRole("button", { name: "Close image viewer" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("no Download action unless one is given", () => {
    render(<EvidenceLightbox items={[{ src: PHOTO, alt: "x" }]} index={0} onClose={() => {}} />);
    expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
  });

  it("steps through several images with the arrow keys", () => {
    const onStep = vi.fn();
    render(
      <EvidenceLightbox
        items={[{ src: PHOTO, alt: "one" }, { src: "/api/documents/b.jpg?inline=1", alt: "two" }]}
        index={0}
        onClose={() => {}}
        onStep={onStep}
      />
    );
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(onStep.mock.calls).toEqual([[1], [-1]]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MessageContent } from "@/components/chat/MessageContent";
import { revokeAllApplianceMedia } from "@/lib/media/applianceImage";
import type { AnswerImage } from "@/lib/types/query";

function img(token: number, extra: Partial<AnswerImage> = {}): AnswerImage {
  return {
    token,
    assetId: `doc_${token}`,
    source: `image-${token}.png`,
    caption: `Caption for ${token}`,
    ...extra
  };
}

// WP-F0D: answer images are fetched (desktop-safe), then shown from blob:.
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () =>
    new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]), {
      status: 200,
      headers: { "Content-Type": "image/png" }
    })
  );
  vi.stubGlobal("fetch", fetchMock);
  let n = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: vi.fn(() => `blob:answer-${++n}`), revokeObjectURL: vi.fn() })
  );
});
afterEach(() => {
  revokeAllApplianceMedia();
  vi.unstubAllGlobals();
});

describe("MessageContent", () => {
  it("renders plain text as paragraphs when there are no tokens", () => {
    render(<MessageContent text="Hello world." />);
    expect(screen.getByText("Hello world.")).toBeTruthy();
  });

  it("renders a single inline image with caption next to surrounding text", async () => {
    render(
      <MessageContent
        text="Look at this diagram [IMG-1] for the layout."
        images={[img(1, { caption: "Architecture diagram" })]}
      />
    );
    expect(screen.getByText(/Look at this diagram/)).toBeTruthy();
    expect(screen.getByText(/for the layout\./)).toBeTruthy();
    const fig = screen.getByRole("button", { name: /Architecture diagram/i });
    const imgEl = await within(fig).findByRole("img", { name: /Architecture diagram/i });
    expect(imgEl.getAttribute("src")).toMatch(/^blob:answer-/);
  });

  it("renders a carousel for a multi-image token", () => {
    render(
      <MessageContent
        text="Product line: [IMG-1,2,3]"
        images={[img(1), img(2), img(3)]}
      />
    );
    const carousel = screen.getByRole("region", { name: /Image carousel/i });
    expect(carousel).toBeTruthy();
    // Prev/Next nav + 3 dots
    expect(within(carousel).getByLabelText(/Previous image/i)).toBeTruthy();
    expect(within(carousel).getByLabelText(/Next image/i)).toBeTruthy();
    const dots = within(carousel).getAllByRole("tab");
    expect(dots).toHaveLength(3);
  });

  it("leaves unknown tokens as literal text", () => {
    render(<MessageContent text="Unknown [IMG-99] image." images={[img(1)]} />);
    expect(screen.getByText(/Unknown \[IMG-99\] image\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Caption for/i })).toBeNull();
  });

  it("fetches the image through the gated preview route (WP-OR1) and never puts /api/ in an img src", async () => {
    render(<MessageContent text="[IMG-7]" images={[img(7)]} />);
    const imgEl = await screen.findByRole("img", { name: /Caption for 7/i });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/documents/doc_7/preview");
    expect(imgEl.getAttribute("src")).toMatch(/^blob:/);
    expect(document.querySelector('img[src^="/api/"]')).toBeNull();
  });
});

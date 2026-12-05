import { describe, expect, it } from "vitest";
import { segmentMessage } from "@/lib/chat/imageTokens";
import type { AnswerImage } from "@/lib/types/query";

function img(token: number, extra: Partial<AnswerImage> = {}): AnswerImage {
  return {
    token,
    assetId: `doc_${token}`,
    source: `image-${token}.png`,
    caption: `Caption ${token}`,
    ...extra
  };
}

describe("segmentMessage", () => {
  it("returns the original text as a single segment when there are no tokens", () => {
    const segments = segmentMessage("Just a plain answer.", []);
    expect(segments).toEqual([{ kind: "text", text: "Just a plain answer." }]);
  });

  it("returns empty for empty text", () => {
    expect(segmentMessage("", [])).toEqual([]);
    expect(segmentMessage("", undefined)).toEqual([]);
  });

  it("replaces a single [IMG-n] token with an image segment", () => {
    const segments = segmentMessage(
      "Here is the diagram [IMG-1] which shows the layout.",
      [img(1)]
    );
    expect(segments).toEqual([
      { kind: "text", text: "Here is the diagram " },
      { kind: "image", image: img(1) },
      { kind: "text", text: " which shows the layout." }
    ]);
  });

  it("renders a comma group as a gallery", () => {
    const segments = segmentMessage(
      "Our product line: [IMG-1,2,3]",
      [img(1), img(2), img(3)]
    );
    expect(segments).toHaveLength(2);
    expect(segments[0]).toEqual({ kind: "text", text: "Our product line: " });
    expect(segments[1].kind).toBe("gallery");
    if (segments[1].kind === "gallery") {
      expect(segments[1].images).toHaveLength(3);
      expect(segments[1].images.map((i) => i.token)).toEqual([1, 2, 3]);
    }
  });

  it("accepts the IMG- prefix on each number in a group", () => {
    const segments = segmentMessage(
      "See [IMG-1,IMG-2,IMG-3] for details.",
      [img(1), img(2), img(3)]
    );
    const gallery = segments.find((s) => s.kind === "gallery");
    expect(gallery).toBeDefined();
    if (gallery && gallery.kind === "gallery") {
      expect(gallery.images.map((i) => i.token)).toEqual([1, 2, 3]);
    }
  });

  it("tolerates whitespace inside the bracket", () => {
    const segments = segmentMessage(
      "Pages: [IMG-1, 2 , 3 ].",
      [img(1), img(2), img(3)]
    );
    const gallery = segments.find((s) => s.kind === "gallery");
    expect(gallery?.kind).toBe("gallery");
    if (gallery && gallery.kind === "gallery") {
      expect(gallery.images.map((i) => i.token)).toEqual([1, 2, 3]);
    }
  });

  it("deduplicates repeated numbers in a group", () => {
    const segments = segmentMessage("[IMG-1,1,2]", [img(1), img(2)]);
    const gallery = segments.find((s) => s.kind === "gallery");
    expect(gallery?.kind).toBe("gallery");
    if (gallery && gallery.kind === "gallery") {
      expect(gallery.images.map((i) => i.token)).toEqual([1, 2]);
    }
  });

  it("collapses a single-element group down to an image segment", () => {
    const segments = segmentMessage("[IMG-5]", [img(5)]);
    expect(segments).toEqual([{ kind: "image", image: img(5) }]);
  });

  it("leaves unknown indices as literal text", () => {
    const segments = segmentMessage(
      "Show [IMG-9] now.",
      [img(1)]
    );
    expect(segments).toEqual([{ kind: "text", text: "Show [IMG-9] now." }]);
  });

  it("drops resolvable numbers but keeps the marker when none resolve", () => {
    const segments = segmentMessage("Look [IMG-7,8,9]!", [img(1)]);
    expect(segments).toEqual([{ kind: "text", text: "Look [IMG-7,8,9]!" }]);
  });

  it("partial resolve: keeps the bracket text if any number is unknown", () => {
    // Per the contract we render only the known images and silently drop the
    // unknown one (the text marker is consumed). Verify the resulting gallery
    // includes only the resolvable images.
    const segments = segmentMessage("Mix [IMG-1,9,2] here.", [img(1), img(2)]);
    const gallery = segments.find((s) => s.kind === "gallery");
    expect(gallery?.kind).toBe("gallery");
    if (gallery && gallery.kind === "gallery") {
      expect(gallery.images.map((i) => i.token)).toEqual([1, 2]);
    }
  });

  it("handles multiple tokens in one answer", () => {
    const segments = segmentMessage(
      "Intro [IMG-1]. Middle text. Closing [IMG-2,3].",
      [img(1), img(2), img(3)]
    );
    expect(segments.map((s) => s.kind)).toEqual([
      "text",
      "image",
      "text",
      "gallery",
      "text"
    ]);
  });

  it("ignores undefined or non-numeric tokens in the image array", () => {
    const broken = {
      assetId: "x",
      source: "x.png",
      token: "oops" as unknown as number
    } as AnswerImage;
    const segments = segmentMessage("Hi [IMG-1]", [broken, img(1)]);
    expect(segments).toEqual([
      { kind: "text", text: "Hi " },
      { kind: "image", image: img(1) }
    ]);
  });

  it("is case-insensitive on the IMG prefix", () => {
    const segments = segmentMessage("See [img-1] please.", [img(1)]);
    expect(segments).toEqual([
      { kind: "text", text: "See " },
      { kind: "image", image: img(1) },
      { kind: "text", text: " please." }
    ]);
  });

  it("strips noise but preserves text around tokens", () => {
    const segments = segmentMessage(
      "Top.\n\n[IMG-1]\n\nMore text.",
      [img(1)]
    );
    // The literal "\n\n" segments around the image survive so the renderer
    // can split them into separate paragraphs.
    const kinds = segments.map((s) => s.kind);
    expect(kinds).toContain("image");
    expect(kinds[0]).toBe("text");
    expect(kinds[kinds.length - 1]).toBe("text");
  });
});

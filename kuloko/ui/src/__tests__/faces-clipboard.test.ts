import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { imageFileFromClipboard } from "@/lib/faces/clipboardImage";

describe("face clipboard paste", () => {
  it("takes the first image and ignores text", () => {
    const image = new File(["img"], "shot.png", { type: "image/png" });
    const data = {
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        { kind: "file", type: "image/png", getAsFile: () => image }
      ],
      files: []
    } as unknown as DataTransfer;
    expect(imageFileFromClipboard(data)).toBe(image);
    expect(imageFileFromClipboard(null)).toBeNull();
  });

  it("falls back to the files list", () => {
    const image = new File(["img"], "shot.jpg", { type: "image/jpeg" });
    const data = {
      items: undefined,
      files: [image]
    } as unknown as DataTransfer;
    expect(imageFileFromClipboard(data)?.name).toBe("shot.jpg");
  });
});

describe("faces are wired into ingest and the dock", () => {
  const src = resolve(__dirname, "..");
  it("documents screen offers the faces import option", () => {
    const ingest = readFileSync(resolve(src, "components/upload/IngestPanel.tsx"), "utf8");
    expect(ingest).toContain("Upload as official mugshot files");
    expect(ingest).toContain("/api/faces/ingest");
    expect(ingest).toContain("No compartment change");
  });
});

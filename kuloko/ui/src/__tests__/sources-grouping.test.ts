import { describe, expect, it } from "vitest";
import {
  dedupeSources,
  formatByteSize,
  formatIndexedAt,
  groupSourcesByKind,
  mediaKindIcon,
  mediaKindLabel,
  uniqueSourceCount
} from "@/lib/chat/sources";
import type { QuerySource } from "@/lib/types/query";

describe("dedupeSources", () => {
  it("returns empty array on empty/undefined input", () => {
    expect(dedupeSources(undefined)).toEqual([]);
    expect(dedupeSources([])).toEqual([]);
  });

  it("collapses duplicates by documentId, preferring richer records", () => {
    const sources: QuerySource[] = [
      { source: "a.csv", documentId: "doc-1" },
      {
        source: "a.csv",
        documentId: "doc-1",
        displayName: "A.csv",
        indexedAt: "2026-01-01T00:00:00Z",
        byteSize: 500,
        mediaKind: "tabular"
      },
      { source: "b.pdf", documentId: "doc-2" }
    ];
    const result = dedupeSources(sources);
    expect(result).toHaveLength(2);
    const docA = result.find((s) => s.documentId === "doc-1");
    expect(docA?.displayName).toBe("A.csv");
    expect(docA?.byteSize).toBe(500);
  });

  it("falls back to source filename as the dedupe key when documentId is missing", () => {
    const sources: QuerySource[] = [
      { source: "untracked.txt" },
      { source: "untracked.txt" },
      { source: "other.txt" }
    ];
    expect(dedupeSources(sources)).toHaveLength(2);
  });
});

describe("groupSourcesByKind", () => {
  it("returns an empty array for empty input", () => {
    expect(groupSourcesByKind([])).toEqual([]);
  });

  it("groups sources by mediaKind and sorts groups by display order", () => {
    const sources: QuerySource[] = [
      { source: "a.csv", documentId: "1", mediaKind: "tabular" },
      { source: "b.pdf", documentId: "2", mediaKind: "document_pdf" },
      { source: "c.png", documentId: "3", mediaKind: "image" },
      { source: "d.csv", documentId: "4", mediaKind: "tabular" }
    ];
    const groups = groupSourcesByKind(sources);
    expect(groups.map((g) => g.kind)).toEqual(["document_pdf", "tabular", "image"]);
    expect(groups.find((g) => g.kind === "tabular")?.sources).toHaveLength(2);
  });

  it("buckets sources with no mediaKind into 'Other'", () => {
    const sources: QuerySource[] = [{ source: "mystery.bin" }];
    const groups = groupSourcesByKind(sources);
    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe("unknown");
    expect(groups[0].label).toBe("Other");
  });
});

describe("uniqueSourceCount", () => {
  it("returns the deduped count", () => {
    expect(
      uniqueSourceCount([
        { source: "x.csv", documentId: "1" },
        { source: "x.csv", documentId: "1" },
        { source: "y.csv", documentId: "2" }
      ])
    ).toBe(2);
  });
});

describe("formatByteSize", () => {
  it("returns null for zero, negative, NaN, and undefined", () => {
    expect(formatByteSize(undefined)).toBeNull();
    expect(formatByteSize(0)).toBeNull();
    expect(formatByteSize(-5)).toBeNull();
    expect(formatByteSize(Number.NaN)).toBeNull();
  });

  it("scales bytes through KB/MB/GB", () => {
    expect(formatByteSize(900)).toBe("900 B");
    expect(formatByteSize(2048)).toBe("2 KB");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(5 * 1024 * 1024)).toBe("5 MB");
  });
});

describe("formatIndexedAt", () => {
  it("returns null on falsy or invalid input", () => {
    expect(formatIndexedAt(undefined)).toBeNull();
    expect(formatIndexedAt("not-a-date")).toBeNull();
  });

  it("returns a non-empty string for a valid ISO timestamp", () => {
    const formatted = formatIndexedAt("2026-05-01T12:00:00Z");
    expect(formatted).toBeTruthy();
    expect(typeof formatted).toBe("string");
  });
});

describe("mediaKindLabel / mediaKindIcon", () => {
  it("maps known kinds to a human label and an icon", () => {
    expect(mediaKindLabel("tabular")).toBe("Spreadsheets");
    expect(mediaKindIcon("tabular")).toBeTruthy();
  });

  it("falls back to Other for unknown kinds", () => {
    expect(mediaKindLabel("not_a_kind")).toBe("Other");
    expect(mediaKindLabel(undefined)).toBe("Other");
  });
});

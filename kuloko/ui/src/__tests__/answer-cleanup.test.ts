import { describe, expect, it } from "vitest";
import { cleanupAnswer, stripSourcesTrailer, stripUsedTag } from "@/lib/chat/answerCleanup";

describe("stripSourcesTrailer", () => {
  it("removes a trailing Sources: line when hasSources is true", () => {
    const input = "Total billed amount is $12,345.\nSources: invoice-a.pdf, invoice-b.pdf";
    expect(stripSourcesTrailer(input, true)).toBe("Total billed amount is $12,345.");
  });

  it("handles case-insensitive Source/Sources and en/em dashes", () => {
    expect(stripSourcesTrailer("Answer here.\nsource: a.csv", true)).toBe("Answer here.");
    expect(stripSourcesTrailer("Answer here.\nSOURCES - a.csv, b.csv", true)).toBe("Answer here.");
    expect(stripSourcesTrailer("Answer here.\nSources \u2014 a.csv", true)).toBe("Answer here.");
  });

  it("tolerates Windows CRLF line endings", () => {
    const input = "Answer here.\r\nSources: a.csv";
    expect(stripSourcesTrailer(input, true)).toBe("Answer here.");
  });

  it("collapses multiple blank lines before the trailer", () => {
    const input = "Answer here.\n\n\nSources: a.csv";
    expect(stripSourcesTrailer(input, true)).toBe("Answer here.");
  });

  it("leaves the answer untouched when hasSources is false", () => {
    const input = "Answer here.\nSources: a.csv";
    expect(stripSourcesTrailer(input, false)).toBe(input);
  });

  it("leaves the answer untouched when no trailer is present", () => {
    const input = "Just a normal answer with no citation block.";
    expect(stripSourcesTrailer(input, true)).toBe(input);
  });

  it("does not strip an inline mid-paragraph mention of 'source'", () => {
    const input =
      "The source documents are extensive and span several quarters of reporting.";
    expect(stripSourcesTrailer(input, true)).toBe(input);
  });

  it("only strips the final trailer, not earlier mentions", () => {
    const input =
      "The source quoted earlier still applies.\nFinal verdict: approved.\nSources: ruling.pdf";
    expect(stripSourcesTrailer(input, true)).toBe(
      "The source quoted earlier still applies.\nFinal verdict: approved."
    );
  });

  it("returns the input unchanged for non-string answers", () => {
    expect(stripSourcesTrailer(undefined, true)).toBe("");
    expect(stripSourcesTrailer(null, true)).toBe("");
    expect(stripSourcesTrailer(42, true)).toBe("");
  });
});

describe("stripUsedTag", () => {
  it("removes a trailing <used>...</used> control tag", () => {
    const input = "Answer here.\n<used>a.csv,b.pdf</used>";
    expect(stripUsedTag(input)).toBe("Answer here.");
  });

  it("removes a single-line trailing tag with no preceding newline", () => {
    expect(stripUsedTag("Short answer.<used>a.csv</used>")).toBe("Short answer.");
  });

  it("is case-insensitive on the tag name", () => {
    expect(stripUsedTag("Answer.\n<USED>a.csv</USED>")).toBe("Answer.");
  });

  it("only strips the trailing tag, not an inline one earlier in the text", () => {
    const input =
      "Earlier the model wrote <used>foo.csv</used> by mistake.\nFinal answer here.\n<used>real.csv</used>";
    expect(stripUsedTag(input)).toBe(
      "Earlier the model wrote <used>foo.csv</used> by mistake.\nFinal answer here."
    );
  });

  it("leaves the answer alone when no tag is present", () => {
    const input = "Plain answer with no tag.";
    expect(stripUsedTag(input)).toBe(input);
  });

  it("does not require hasSources gating", () => {
    expect(stripUsedTag("Answer.\n<used>only.csv</used>")).toBe("Answer.");
  });

  it("returns empty string for non-string input", () => {
    expect(stripUsedTag(undefined)).toBe("");
    expect(stripUsedTag(null)).toBe("");
  });
});

describe("cleanupAnswer", () => {
  it("strips <used> first, then the Sources trailer when hasSources is true", () => {
    const input =
      "Based on the data, four regions are listed.\nSources: 03_regional_quarterly_performance.csv\n<used>03_regional_quarterly_performance.csv</used>";
    expect(cleanupAnswer(input, true)).toBe(
      "Based on the data, four regions are listed."
    );
  });

  it("strips <used> even when hasSources is false (the tag is machine-only)", () => {
    const input = "Answer.\n<used>a.csv</used>";
    expect(cleanupAnswer(input, false)).toBe("Answer.");
  });

  it("preserves answer text when neither marker is present", () => {
    const input = "Just a plain answer.";
    expect(cleanupAnswer(input, true)).toBe(input);
    expect(cleanupAnswer(input, false)).toBe(input);
  });
});

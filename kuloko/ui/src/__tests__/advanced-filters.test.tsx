import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import {
  hasAnyFilterInput,
  parseDateBoundary,
  parseDateRange,
  parseTermList,
  MAX_FILTER_TERMS
} from "@/lib/query/advancedFilters";
import {
  AdvancedQueryPanel,
  advancedFiltersToRequest,
  countActiveAdvancedFilters,
  EMPTY_ADVANCED_FILTERS
} from "@/components/chat/AdvancedQueryPanel";

describe("parseTermList", () => {
  it("splits on commas and trims surrounding whitespace", () => {
    expect(parseTermList("invoice,  Q4 Report , ,foo")).toEqual(["invoice", "q4 report", "foo"]);
  });

  it("keeps multi-word entries as a single term with collapsed inner whitespace", () => {
    expect(parseTermList("net   revenue")).toEqual(["net revenue"]);
  });

  it("lowercases and dedupes", () => {
    expect(parseTermList("Sales, sales, SALES")).toEqual(["sales"]);
  });

  it("returns empty for blank/undefined input", () => {
    expect(parseTermList("")).toEqual([]);
    expect(parseTermList("  , ,")).toEqual([]);
    expect(parseTermList(undefined)).toEqual([]);
  });

  it("caps the number of terms", () => {
    const raw = Array.from({ length: MAX_FILTER_TERMS + 10 }, (_, i) => `term${i}`).join(",");
    expect(parseTermList(raw)).toHaveLength(MAX_FILTER_TERMS);
  });
});

describe("parseDateBoundary", () => {
  it("resolves start-of-day for from and end-of-day for to", () => {
    const from = parseDateBoundary("2026-07-01", "from");
    const to = parseDateBoundary("2026-07-01", "to");
    expect(from).not.toBeNull();
    expect(to).not.toBeNull();
    expect(to!.getTime()).toBeGreaterThan(from!.getTime());
    expect(from!.getHours()).toBe(0);
    expect(to!.getHours()).toBe(23);
  });

  it("rejects malformed input", () => {
    expect(parseDateBoundary("07/01/2026", "from")).toBeNull();
    expect(parseDateBoundary("not-a-date", "to")).toBeNull();
    expect(parseDateBoundary("", "from")).toBeNull();
  });
});

describe("parseDateRange / hasAnyFilterInput", () => {
  it("supports open-ended ranges", () => {
    const range = parseDateRange({ ingested_from: "2026-07-01" }, "ingested");
    expect(range?.from).not.toBeNull();
    expect(range?.to).toBeNull();
  });

  it("returns null when neither boundary is set", () => {
    expect(parseDateRange({}, "created")).toBeNull();
  });

  it("detects presence of any usable filter", () => {
    expect(hasAnyFilterInput(null)).toBe(false);
    expect(hasAnyFilterInput({})).toBe(false);
    expect(hasAnyFilterInput({ filenames: " , " })).toBe(false);
    expect(hasAnyFilterInput({ filenames: "invoice" })).toBe(true);
    expect(hasAnyFilterInput({ contents: "net revenue" })).toBe(true);
    expect(hasAnyFilterInput({ modified_to: "2026-01-31" })).toBe(true);
  });
});

describe("advancedFiltersToRequest / count", () => {
  it("omits empty state from the request body", () => {
    expect(advancedFiltersToRequest(EMPTY_ADVANCED_FILTERS)).toBeUndefined();
    expect(countActiveAdvancedFilters(EMPTY_ADVANCED_FILTERS)).toBe(0);
  });

  it("includes only filled fields", () => {
    expect(
      advancedFiltersToRequest({
        ...EMPTY_ADVANCED_FILTERS,
        filenames: " invoice ",
        ingestedFrom: "2026-01-01"
      })
    ).toEqual({ filenames: "invoice", ingested_from: "2026-01-01" });
    expect(
      countActiveAdvancedFilters({
        ...EMPTY_ADVANCED_FILTERS,
        filenames: "invoice",
        contents: "churn",
        createdFrom: "2026-01-01"
      })
    ).toBe(3);
  });
});

function PanelHarness() {
  const [filters, setFilters] = useState(EMPTY_ADVANCED_FILTERS);
  return <AdvancedQueryPanel filters={filters} onFiltersChange={setFilters} />;
}

describe("AdvancedQueryPanel", () => {
  it("renders filename and content fields and clears them", () => {
    render(<PanelHarness />);
    expect(screen.getByRole("group", { name: "Advanced query options" })).toBeInTheDocument();
    const filename = screen.getByPlaceholderText("e.g. invoice, q4 report");
    fireEvent.change(filename, { target: { value: "invoice" } });
    expect(screen.getByText(/1 filter will apply/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText(/No filters set/)).toBeInTheDocument();
  });
});

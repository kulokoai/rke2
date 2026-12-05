import { describe, expect, it } from "vitest";
import { chartSpecFromResult } from "@/lib/structured/chartable";

describe("chartSpecFromResult", () => {
  it("builds a pie for few category/value rows", () => {
    const spec = chartSpecFromResult(
      ["department", "n"],
      [
        { department: "Sales", n: 3 },
        { department: "Ops", n: 5 },
        { department: "HR", n: 1 }
      ]
    );
    expect(spec?.type).toBe("pie");
    expect(spec?.xKey).toBe("department");
    expect(spec?.yKey).toBe("n");
  });

  it("shows a metric tile for a single aggregate row", () => {
    const spec = chartSpecFromResult(["unpaid"], [{ unpaid: 237 }]);
    expect(spec?.type).toBe("metric");
    expect(spec?.metricValue).toBe("237");
  });

  it("uses pie for up to 12 categories by default (crime-type style)", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      name: `c${i}`,
      n: i + 1
    }));
    const spec = chartSpecFromResult(["name", "n"], rows);
    expect(spec?.type).toBe("pie");
  });

  it("uses bar when there are many categories", () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({
      name: `c${i}`,
      n: i + 1
    }));
    const spec = chartSpecFromResult(["name", "n"], rows);
    expect(spec?.type).toBe("bar");
  });

  it("honours an explicit pie request for more than 12 categories", () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({
      crime_type: `t${i}`,
      n: i + 1
    }));
    const spec = chartSpecFromResult(["crime_type", "n"], rows, {
      question: "show a pie chart of crimes by type"
    });
    expect(spec?.type).toBe("pie");
  });

  it("honours an explicit bar request even with few categories", () => {
    const spec = chartSpecFromResult(
      ["department", "n"],
      [
        { department: "Sales", n: 3 },
        { department: "Ops", n: 5 }
      ],
      { question: "bar chart of counts by department" }
    );
    expect(spec?.type).toBe("bar");
  });
});

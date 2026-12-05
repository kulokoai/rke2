import { describe, expect, it } from "vitest";
import { buildStructuredPdfBlob } from "@/lib/structured/exportPdf";
import type { ChartSpec } from "@/lib/structured/chartable";

describe("buildStructuredPdfBlob", () => {
  it("returns a non-empty PDF blob for a pie chart result", () => {
    const chart: ChartSpec = {
      type: "pie",
      xKey: "gender",
      yKey: "n",
      rows: [
        { gender: "F", n: 12 },
        { gender: "M", n: 18 }
      ]
    };
    const blob = buildStructuredPdfBlob({
      sql: "SELECT gender, COUNT(*) AS n FROM suspects GROUP BY gender",
      question: "Break down suspects by gender",
      columns: ["gender", "n"],
      rows: [
        { gender: "F", n: 12 },
        { gender: "M", n: 18 }
      ],
      chart
    });
    expect(blob.size).toBeGreaterThan(500);
    expect(blob.type).toBe("application/pdf");
  });

  it("works without a chart (table only)", () => {
    const blob = buildStructuredPdfBlob({
      sql: "SELECT 1",
      columns: ["x"],
      rows: [{ x: 1 }],
      chart: null
    });
    expect(blob.size).toBeGreaterThan(200);
    expect(blob.type).toBe("application/pdf");
  });
});

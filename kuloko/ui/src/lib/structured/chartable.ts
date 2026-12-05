/**
 * Decide whether a structured-query result can be drawn as a chart or metric.
 * No server hint required — same rows the table already shows.
 */

export type ChartSpec = {
  type: "bar" | "pie" | "metric";
  xKey: string;
  yKey: string;
  rows: Array<Record<string, string | number>>;
  /** For type=metric: the big number and its label. */
  metricValue?: string;
  metricLabel?: string;
};

function isNumeric(value: unknown): value is number {
  if (typeof value === "number" && Number.isFinite(value)) return true;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return true;
  }
  return false;
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function formatMetric(value: number): string {
  if (Number.isInteger(value)) return value.toLocaleString();
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

const _ASK_PIE = /\bpie\b/i;
const _ASK_BAR = /\b(bar|column)\s*charts?\b|\bbar\s+graph\b/i;
/** Default: pie when few categories; crime-type style breakdowns often have 9–12. */
const PIE_MAX_DEFAULT = 12;
/** Hard cap even when the user asks for a pie (legibility). */
const PIE_MAX_FORCED = 24;

export function chartSpecFromResult(
  columns: string[],
  rows: Record<string, unknown>[],
  opts?: { question?: string }
): ChartSpec | null {
  if (columns.length === 0 || rows.length === 0 || rows.length > 50) return null;

  const numericCols = columns.filter((c) => rows.every((r) => isNumeric(r[c])));
  const labelCols = columns.filter((c) => !numericCols.includes(c));

  // Single aggregate: COUNT(*) / SUM(...) → big metric tile.
  if (rows.length === 1 && numericCols.length >= 1) {
    const yKey = numericCols[0];
    const value = asNumber(rows[0][yKey]);
    return {
      type: "metric",
      xKey: labelCols[0] ?? yKey,
      yKey,
      rows: [{ [yKey]: value }],
      metricValue: formatMetric(value),
      metricLabel: yKey.replace(/_/g, " ")
    };
  }

  if (columns.length < 2 || numericCols.length === 0 || labelCols.length === 0) {
    return null;
  }

  const xKey = labelCols[0];
  const yKey = numericCols[0];
  const chartRows = rows.map((r) => ({
    [xKey]: String(r[xKey] ?? ""),
    [yKey]: asNumber(r[yKey])
  }));

  const q = opts?.question || "";
  const wantPie = _ASK_PIE.test(q);
  const wantBar = _ASK_BAR.test(q) && !wantPie;
  let type: "bar" | "pie" = "bar";
  if (wantBar) {
    type = "bar";
  } else if (wantPie && chartRows.length <= PIE_MAX_FORCED) {
    type = "pie";
  } else if (chartRows.length <= PIE_MAX_DEFAULT) {
    type = "pie";
  }

  return {
    type,
    xKey,
    yKey,
    rows: chartRows
  };
}

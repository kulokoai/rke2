/**
 * Client-side PDF for structured query results: SQL, chart (pie/bar/metric), table.
 * Drawn from ChartSpec + rows — not a screenshot — so export matches the data.
 */

import { jsPDF } from "jspdf";
import type { ChartSpec } from "@/lib/structured/chartable";

const COLORS = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#dc2626",
  "#0891b2",
  "#4b5563",
  "#ca8a04"
];

const MARGIN = 40;
const PAGE_W = 612; // letter pt
const PAGE_H = 792;
const CONTENT_W = PAGE_W - MARGIN * 2;

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16)
  ];
}

function ensureSpace(doc: jsPDF, y: number, need: number): number {
  if (y + need <= PAGE_H - MARGIN) return y;
  doc.addPage();
  return MARGIN;
}

function drawPie(
  doc: jsPDF,
  cx: number,
  cy: number,
  radius: number,
  slices: Array<{ label: string; value: number; color: string }>
) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  if (total <= 0) return;
  let angle = -Math.PI / 2;
  for (const slice of slices) {
    const sweep = (slice.value / total) * Math.PI * 2;
    const steps = Math.max(8, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 48));
    const points: Array<[number, number]> = [[cx, cy]];
    for (let i = 0; i <= steps; i++) {
      const a = angle + (sweep * i) / steps;
      points.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
    }
    const [r, g, b] = hexToRgb(slice.color);
    doc.setFillColor(r, g, b);
    doc.setDrawColor(255, 255, 255);
    // jsPDF triangle fan
    for (let i = 1; i < points.length - 1; i++) {
      doc.triangle(
        points[0][0],
        points[0][1],
        points[i][0],
        points[i][1],
        points[i + 1][0],
        points[i + 1][1],
        "FD"
      );
    }
    angle += sweep;
  }
}

function drawBar(
  doc: jsPDF,
  x0: number,
  y0: number,
  width: number,
  height: number,
  bars: Array<{ label: string; value: number }>
) {
  const max = Math.max(...bars.map((b) => b.value), 1);
  const gap = 8;
  const barW = Math.max(12, (width - gap * (bars.length + 1)) / bars.length);
  const [r, g, b] = hexToRgb(COLORS[0]);
  doc.setDrawColor(200, 200, 200);
  doc.line(x0, y0 + height, x0 + width, y0 + height);
  doc.line(x0, y0, x0, y0 + height);
  bars.forEach((bar, i) => {
    const h = (bar.value / max) * (height - 20);
    const x = x0 + gap + i * (barW + gap);
    const y = y0 + height - h;
    doc.setFillColor(r, g, b);
    doc.rect(x, y, barW, h, "F");
    doc.setFontSize(7);
    doc.setTextColor(60);
    const label = doc.splitTextToSize(String(bar.label).slice(0, 24), barW + 4);
    doc.text(label[0] || "", x + barW / 2, y0 + height + 10, { align: "center" });
  });
  doc.setTextColor(0);
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export type StructuredPdfInput = {
  sql: string;
  question?: string;
  columns: string[];
  rows: Record<string, unknown>[];
  chart: ChartSpec | null;
};

function buildStructuredPdfDoc(input: StructuredPdfInput): jsPDF {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  let y = MARGIN;

  doc.setFontSize(16);
  doc.text("Kuloko — query result", MARGIN, y);
  y += 18;
  doc.setFontSize(9);
  doc.setTextColor(100);
  doc.text(new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC", MARGIN, y);
  doc.setTextColor(0);
  y += 16;

  if (input.question?.trim()) {
    y = ensureSpace(doc, y, 36);
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text("Question", MARGIN, y);
    doc.setFont("helvetica", "normal");
    y += 12;
    const qLines = doc.splitTextToSize(input.question.trim(), CONTENT_W);
    doc.text(qLines.slice(0, 4), MARGIN, y);
    y += qLines.slice(0, 4).length * 11 + 10;
  }

  y = ensureSpace(doc, y, 48);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("SQL", MARGIN, y);
  doc.setFont("helvetica", "normal");
  y += 12;
  doc.setFontSize(8);
  const sqlLines = doc.splitTextToSize(input.sql.trim(), CONTENT_W);
  doc.text(sqlLines.slice(0, 12), MARGIN, y);
  y += Math.min(sqlLines.length, 12) * 10 + 14;
  if (sqlLines.length > 12) {
    doc.setTextColor(120);
    doc.text("… (SQL truncated in PDF)", MARGIN, y);
    doc.setTextColor(0);
    y += 12;
  }

  const chart = input.chart;
  if (chart) {
    y = ensureSpace(doc, y, 240);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text(
      chart.type === "metric"
        ? "Metric"
        : chart.type === "pie"
          ? "Pie chart"
          : "Bar chart",
      MARGIN,
      y
    );
    doc.setFont("helvetica", "normal");
    y += 14;

    if (chart.type === "metric") {
      doc.setFontSize(11);
      doc.setTextColor(100);
      doc.text(chart.metricLabel ?? chart.yKey, MARGIN, y);
      doc.setTextColor(0);
      y += 22;
      doc.setFontSize(28);
      doc.text(chart.metricValue ?? "—", MARGIN, y);
      y += 28;
    } else if (chart.type === "pie") {
      const slices = chart.rows.map((row, i) => ({
        label: String(row[chart.xKey] ?? ""),
        value: Number(row[chart.yKey]) || 0,
        color: COLORS[i % COLORS.length]
      }));
      const cx = MARGIN + 110;
      const cy = y + 100;
      drawPie(doc, cx, cy, 90, slices);
      let ly = y + 10;
      doc.setFontSize(9);
      slices.forEach((s, i) => {
        const [r, g, b] = hexToRgb(s.color);
        doc.setFillColor(r, g, b);
        doc.rect(MARGIN + 230, ly - 7, 10, 10, "F");
        doc.setTextColor(0);
        doc.text(
          `${s.label || "(blank)"} — ${s.value.toLocaleString()}`,
          MARGIN + 246,
          ly
        );
        ly += 14;
        if (i >= 11) return;
      });
      y += 220;
    } else {
      const bars = chart.rows.map((row) => ({
        label: String(row[chart.xKey] ?? ""),
        value: Number(row[chart.yKey]) || 0
      }));
      drawBar(doc, MARGIN, y, CONTENT_W, 140, bars);
      y += 170;
    }
  }

  y = ensureSpace(doc, y, 60);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text(
    `Data (${input.rows.length} row${input.rows.length === 1 ? "" : "s"})`,
    MARGIN,
    y
  );
  doc.setFont("helvetica", "normal");
  y += 14;

  const cols = input.columns;
  if (cols.length === 0) {
    doc.setFontSize(9);
    doc.text("(no columns)", MARGIN, y);
  } else {
    const colW = Math.min(120, CONTENT_W / Math.min(cols.length, 6));
    const showCols = cols.slice(0, 6);
    doc.setFontSize(8);
    doc.setFont("helvetica", "bold");
    showCols.forEach((c, i) => {
      doc.text(c.slice(0, 18), MARGIN + i * colW, y);
    });
    if (cols.length > 6) doc.text("…", MARGIN + showCols.length * colW, y);
    doc.setFont("helvetica", "normal");
    y += 12;
    const maxRows = 40;
    input.rows.slice(0, maxRows).forEach((row) => {
      y = ensureSpace(doc, y, 12);
      showCols.forEach((c, i) => {
        const t = cellText(row[c]).slice(0, 18);
        doc.text(t, MARGIN + i * colW, y);
      });
      y += 11;
    });
    if (input.rows.length > maxRows) {
      y = ensureSpace(doc, y, 12);
      doc.setTextColor(120);
      doc.text(`… ${input.rows.length - maxRows} more rows omitted`, MARGIN, y);
      doc.setTextColor(0);
    }
  }

  return doc;
}

/** Build a PDF Blob (SQL + visual + data table). */
export function buildStructuredPdfBlob(input: StructuredPdfInput): Blob {
  const dataUri = buildStructuredPdfDoc(input).output("datauristring");
  const base64 = dataUri.split(",")[1] || "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "application/pdf" });
}

export function downloadStructuredPdf(input: StructuredPdfInput, filename?: string) {
  const name =
    filename ||
    `kuloko-query-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.pdf`;
  buildStructuredPdfDoc(input).save(name);
}

"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import type { ChartSpec } from "@/lib/structured/chartable";

const COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#4b5563", "#ca8a04"];

function pieLabel({ percent }: { percent?: number }) {
  return typeof percent === "number" ? `${Math.round(percent * 100)}%` : "";
}

export function StructuredResultChart({ spec }: { spec: ChartSpec }) {
  const { type, xKey, yKey, rows } = spec;

  if (type === "metric") {
    return (
      <div
        style={{
          marginTop: 12,
          marginBottom: 12,
          padding: "20px 24px",
          border: "1px solid var(--mid, #d0d5dd)",
          borderRadius: 8,
          background: "var(--wash, #f8fafc)"
        }}
      >
        <div className="k-muted" style={{ fontSize: 13, textTransform: "capitalize" }}>
          {spec.metricLabel ?? yKey}
        </div>
        <div style={{ fontSize: 36, fontWeight: 600, lineHeight: 1.2, marginTop: 4 }}>
          {spec.metricValue ?? "—"}
        </div>
      </div>
    );
  }

  return (
    <div style={{ width: "100%", height: 280, marginTop: 12 }}>
      <ResponsiveContainer width="100%" height="100%">
        {type === "pie" ? (
          <PieChart>
            <Tooltip />
            <Legend />
            <Pie
              data={rows}
              dataKey={yKey}
              nameKey={xKey}
              outerRadius="75%"
              label={pieLabel}
              isAnimationActive={false}
            >
              {rows.map((_, i) => (
                <Cell key={i} fill={COLORS[i % COLORS.length]} />
              ))}
            </Pie>
          </PieChart>
        ) : (
          <BarChart data={rows}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey={xKey} tick={{ fontSize: 12 }} />
            <YAxis tick={{ fontSize: 12 }} />
            <Tooltip />
            <Bar dataKey={yKey} fill={COLORS[0]} isAnimationActive={false} />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

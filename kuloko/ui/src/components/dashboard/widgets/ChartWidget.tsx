"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { DashboardWidget } from "@/types/dashboard";

const CHART_COLORS = [
  "hsl(var(--ui-primary))",
  "#2563eb",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#dc2626"
];

type ChartRow = Record<string, unknown>;

function getRows(data: DashboardWidget["data"]): ChartRow[] {
  if (!Array.isArray(data)) return [];
  return data.filter((row): row is ChartRow => Boolean(row) && typeof row === "object" && !Array.isArray(row));
}

function getYKeys(widget: DashboardWidget, rows: ChartRow[]) {
  if (Array.isArray(widget.yKey)) return widget.yKey;
  if (widget.yKey) return [widget.yKey];
  const sample = rows[0] ?? {};
  return Object.keys(sample).filter((key) => key !== widget.xKey && typeof sample[key] === "number");
}

function getXKey(widget: DashboardWidget, rows: ChartRow[]) {
  if (widget.xKey) return widget.xKey;
  return Object.keys(rows[0] ?? {})[0] ?? "name";
}

function formatAxisLabel(key: string) {
  return key
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

// WFL-14: slice labels carry the share, so a printed pie still reads.
function pieLabel({ percent }: { percent?: number }) {
  return typeof percent === "number" ? `${Math.round(percent * 100)}%` : "";
}

export function ChartWidget({ widget, compact }: { widget: DashboardWidget; compact?: boolean }) {
  const rows = getRows(widget.data);
  const xKey = getXKey(widget, rows);
  const yKeys = getYKeys(widget, rows);
  const xAxisLabel = formatAxisLabel(xKey);
  // WFL-14: with a legend naming each series, the axis label stays short.
  const yAxisLabel = yKeys.length === 1 ? formatAxisLabel(yKeys[0]) : "Value";
  const height = compact ? 220 : 340;
  // WFL-23: a pie or doughnut can show only one series. Rather than silently
  // dropping the rest, draw several series as a bar chart and say so.
  const isPie = widget.chartType === "pie" || widget.chartType === "doughnut";
  const pieFallback = isPie && yKeys.length > 1;
  const chartType = pieFallback ? "bar" : widget.chartType;

  function renderChart() {
    if (!rows.length || !yKeys.length) {
      return <p className="text-sm text-muted-foreground">No chart data was returned.</p>;
    }

    if (chartType === "pie" || chartType === "doughnut") {
      return (
        <ResponsiveContainer width="100%" height={height}>
          <PieChart>
            <Tooltip />
            <Legend />
            <Pie
              data={rows}
              dataKey={yKeys[0]}
              nameKey={xKey}
              innerRadius={chartType === "doughnut" ? "45%" : 0}
              outerRadius="75%"
              paddingAngle={chartType === "doughnut" ? 2 : 0}
              label={pieLabel}
              isAnimationActive={false}
            >
              {rows.map((row, index) => (
                <Cell key={`${widget.id}-${String(row[xKey])}-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      );
    }

    if (chartType === "radar") {
      // WFL-23: every series, not just the first.
      return (
        <ResponsiveContainer width="100%" height={height}>
          <RadarChart data={rows}>
            <PolarGrid />
            <PolarAngleAxis dataKey={xKey} />
            <Tooltip />
            <Legend formatter={formatAxisLabel} />
            {yKeys.map((key, index) => (
              <Radar
                key={key}
                name={key}
                dataKey={key}
                stroke={CHART_COLORS[index % CHART_COLORS.length]}
                fill={CHART_COLORS[index % CHART_COLORS.length]}
                fillOpacity={0.2}
              />
            ))}
          </RadarChart>
        </ResponsiveContainer>
      );
    }

    if (chartType === "bar") {
      return (
        <ResponsiveContainer width="100%" height={height}>
          <BarChart data={rows}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey={xKey}
              interval={0}
              angle={-25}
              textAnchor="end"
              height={92}
              label={{ value: xAxisLabel, position: "insideBottom", offset: -6 }}
            />
            <YAxis
              width={72}
              label={{ value: yAxisLabel, angle: -90, position: "insideLeft", style: { textAnchor: "middle" } }}
            />
            <Tooltip />
            <Legend formatter={formatAxisLabel} />
            {yKeys.map((key, index) => (
              <Bar key={key} dataKey={key} fill={CHART_COLORS[index % CHART_COLORS.length]} radius={[4, 4, 0, 0]} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      );
    }

    if (chartType === "area") {
      return (
        <ResponsiveContainer width="100%" height={height}>
          <AreaChart data={rows}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey={xKey}
              interval={0}
              angle={-25}
              textAnchor="end"
              height={92}
              label={{ value: xAxisLabel, position: "insideBottom", offset: -6 }}
            />
            <YAxis
              width={72}
              label={{ value: yAxisLabel, angle: -90, position: "insideLeft", style: { textAnchor: "middle" } }}
            />
            <Tooltip />
            <Legend formatter={formatAxisLabel} />
            {yKeys.map((key, index) => (
              <Area
                key={key}
                dataKey={key}
                stroke={CHART_COLORS[index % CHART_COLORS.length]}
                fill={CHART_COLORS[index % CHART_COLORS.length]}
                fillOpacity={0.2}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      );
    }

    return (
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey={xKey}
            interval={0}
            angle={-25}
            textAnchor="end"
            height={92}
            label={{ value: xAxisLabel, position: "insideBottom", offset: -6 }}
          />
          <YAxis
            width={72}
            label={{ value: yAxisLabel, angle: -90, position: "insideLeft", style: { textAnchor: "middle" } }}
          />
          <Tooltip />
          <Legend formatter={formatAxisLabel} />
          {yKeys.map((key, index) => (
            <Line
              key={key}
              type="monotone"
              dataKey={key}
              stroke={CHART_COLORS[index % CHART_COLORS.length]}
              strokeWidth={2}
              dot={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    );
  }

  return (
    <Card className="dashboardWidget">
      <CardHeader className={cn(compact && "p-4 pb-2")}>
        <CardTitle>{widget.title}</CardTitle>
      </CardHeader>
      <CardContent className={cn(compact && "p-4 pt-0")}>
        {renderChart()}
        {pieFallback ? (
          <p className="mt-2 text-xs text-muted-foreground">
            Shown as a bar chart because it has more than one series.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

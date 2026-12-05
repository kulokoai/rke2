"use client";

import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface LineSeriesPoint {
  label: string;
  value: number;
}

interface LineChartCardProps {
  title: string;
  data: LineSeriesPoint[];
}

export function LineChartCard({ title, data }: LineChartCardProps) {
  return (
    <div className="card">
      <h2>{title}</h2>
      <div style={{ width: "100%", height: 260 }}>
        <ResponsiveContainer>
          <LineChart data={data}>
            <XAxis dataKey="label" />
            <YAxis />
            <Tooltip />
            <Line type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

"use client";

import { AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { ChartWidget } from "@/components/dashboard/widgets/ChartWidget";
import { KPIWidget } from "@/components/dashboard/widgets/KPIWidget";
import { TableWidget } from "@/components/dashboard/widgets/TableWidget";
import { TextWidget } from "@/components/dashboard/widgets/TextWidget";
import { cn } from "@/lib/utils";
import type { DashboardPayload, DashboardWidget } from "@/types/dashboard";

function columnClass(columns: DashboardPayload["layout"]["columns"], compact?: boolean) {
  if (compact) return columns === 1 ? "grid-cols-1" : "md:grid-cols-2";
  if (columns === 1) return "grid-cols-1";
  if (columns === 2) return "md:grid-cols-2";
  return "md:grid-cols-2 xl:grid-cols-3";
}

function renderWidget(widget: DashboardWidget, compact?: boolean) {
  if (widget.type === "chart") return <ChartWidget key={widget.id} widget={widget} compact={compact} />;
  if (widget.type === "kpi") return <KPIWidget key={widget.id} widget={widget} compact={compact} />;
  if (widget.type === "table") return <TableWidget key={widget.id} widget={widget} compact={compact} />;
  if (widget.type === "text") return <TextWidget key={widget.id} widget={widget} compact={compact} />;

  return (
    <Card key={widget.id} className="dashboardWidget">
      <CardContent className="flex items-center gap-2 pt-6 text-sm text-muted-foreground">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        Unsupported widget type.
      </CardContent>
    </Card>
  );
}

export function DashboardRenderer({
  json,
  compact = false
}: {
  json: DashboardPayload;
  compact?: boolean;
}) {
  return (
    <div className={cn("dashboardRenderer", compact && "dashboardRendererCompact")}>
      <div className={cn("grid gap-4", columnClass(json.layout.columns, compact))}>
        {json.widgets.map((widget) => renderWidget(widget, compact))}
      </div>
    </div>
  );
}

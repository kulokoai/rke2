"use client";

import { ArrowDown, ArrowRight, ArrowUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { DashboardWidget } from "@/types/dashboard";

// WFL-13: "up" is not good and "down" is not bad — collisions up is bad,
// response time down is good. The arrow and word say the direction; colour
// appears only when the payload states a sentiment, otherwise it is neutral.
const trendMeta = {
  up: { label: "Up", icon: ArrowUp },
  down: { label: "Down", icon: ArrowDown },
  neutral: { label: "Neutral", icon: ArrowRight }
};

const sentimentClass = {
  good: "text-emerald-600",
  bad: "text-red-600",
  neutral: "text-muted-foreground"
};

export function KPIWidget({ widget, compact }: { widget: DashboardWidget; compact?: boolean }) {
  const trend = widget.trend ? trendMeta[widget.trend] : null;
  const TrendIcon = trend?.icon;
  const tone = sentimentClass[widget.sentiment ?? "neutral"];

  return (
    <Card className="dashboardWidget">
      <CardHeader className={cn("pb-2", compact && "p-4 pb-2")}>
        <CardTitle className="text-sm font-medium text-muted-foreground">{widget.title}</CardTitle>
      </CardHeader>
      <CardContent className={cn("space-y-2", compact && "p-4 pt-0")}>
        <div className={cn("font-semibold tracking-tight", compact ? "text-2xl" : "text-4xl")}>
          {widget.value ?? "N/A"}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {widget.change ? (
            <Badge variant="secondary">
              {widget.change}
              {widget.period ? ` vs ${widget.period}` : ""}
            </Badge>
          ) : null}
          {trend && TrendIcon ? (
            <span className={cn("inline-flex items-center gap-1", tone)} data-testid="kpi-trend">
              <TrendIcon className="h-4 w-4" aria-hidden="true" />
              {trend.label}
            </span>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

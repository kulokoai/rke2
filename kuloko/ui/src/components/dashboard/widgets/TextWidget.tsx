"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { DashboardWidget } from "@/types/dashboard";

export function TextWidget({ widget, compact }: { widget: DashboardWidget; compact?: boolean }) {
  return (
    <Card className="dashboardWidget">
      <CardHeader className={cn(compact && "p-4 pb-2")}>
        <CardTitle>{widget.title}</CardTitle>
      </CardHeader>
      <CardContent className={cn(compact && "p-4 pt-0")}>
        <p className={cn("whitespace-pre-wrap text-sm leading-6", !compact && "text-base")}>
          {widget.content ?? "No narrative content was returned."}
        </p>
      </CardContent>
    </Card>
  );
}

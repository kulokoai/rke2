"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { DashboardWidget } from "@/types/dashboard";

function formatCell(value: unknown) {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

export function TableWidget({ widget, compact }: { widget: DashboardWidget; compact?: boolean }) {
  const declared = widget.headers ?? [];
  const rows = widget.rows ?? [];
  // WFL-23: a row with more cells than headers used to lose the extras
  // silently. Give them "(more)" columns instead of dropping them.
  const widest = rows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
  const headers = widest > declared.length
    ? [...declared, ...Array.from({ length: widest - declared.length }, () => "(more)")]
    : declared;

  return (
    <Card className="dashboardWidget">
      <CardHeader className={cn(compact && "p-4 pb-2")}>
        <CardTitle>{widget.title}</CardTitle>
      </CardHeader>
      <CardContent className={cn(compact && "p-4 pt-0")}>
        {declared.length && rows.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                {headers.map((header, index) => (
                  <TableHead key={`${header}-${index}`}>{header}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, rowIndex) => (
                <TableRow key={`${widget.id}-row-${rowIndex}`}>
                  {headers.map((header, cellIndex) => (
                    <TableCell key={`${header}-${cellIndex}`}>{formatCell(row[cellIndex])}</TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">No table data was returned.</p>
        )}
      </CardContent>
    </Card>
  );
}

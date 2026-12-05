import { z } from "zod";

export const outputFormatSchema = z.enum([
  "default",
  "dashboard",
  "word",
  "excel",
  "powerpoint"
]);

export type OutputFormat = z.infer<typeof outputFormatSchema>;

export const OUTPUT_FORMAT_OPTIONS: Array<{
  value: OutputFormat;
  label: string;
  description: string;
  disabled?: boolean;
}> = [
  {
    value: "default",
    // CHT-12: "Default" said nothing about what you get.
    label: "Text answer",
    description: "A written answer, with the documents it used."
  },
  {
    value: "dashboard",
    label: "Dashboard",
    description: "Builds charts and figures from the matching documents."
  },
  {
    value: "word",
    label: "Word Document",
    description: "Coming soon.",
    disabled: true
  },
  {
    value: "excel",
    label: "Excel Spreadsheet",
    description: "Coming soon.",
    disabled: true
  },
  {
    value: "powerpoint",
    label: "PowerPoint Presentation",
    description: "Coming soon.",
    disabled: true
  }
];

export const dashboardWidgetSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["chart", "kpi", "table", "text"]),
  chartType: z.enum(["bar", "line", "pie", "area", "doughnut", "radar"]).optional(),
  title: z.string().min(1),
  data: z.array(z.unknown()).optional(),
  xKey: z.string().optional(),
  yKey: z.union([z.string(), z.array(z.string())]).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  value: z.string().optional(),
  change: z.string().optional(),
  trend: z.enum(["up", "down", "neutral"]).optional(),
  // WFL-13: direction is not judgement — colour only when the payload says
  // whether this movement is good or bad, and name the comparison period.
  sentiment: z.enum(["good", "bad", "neutral"]).optional(),
  period: z.string().optional(),
  headers: z.array(z.string()).optional(),
  rows: z.array(z.array(z.unknown())).optional(),
  content: z.string().optional()
});

export const dashboardPayloadSchema = z.object({
  type: z.literal("dashboard"),
  id: z.string().min(1),
  title: z.string().min(1),
  executiveSummary: z.string().min(1),
  widgets: z.array(dashboardWidgetSchema),
  layout: z.object({
    type: z.literal("grid"),
    columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional()
  })
});

export type DashboardWidget = z.infer<typeof dashboardWidgetSchema>;
export type DashboardPayload = z.infer<typeof dashboardPayloadSchema>;

export type DashboardParseResult =
  | { success: true; data: DashboardPayload }
  | { success: false; error: string };

export function buildDashboardPrompt(userPrompt: string, additionalInstructions?: string) {
  const trimmedPrompt = userPrompt.trim();
  const trimmedInstructions = additionalInstructions?.trim();
  if (!trimmedInstructions) return trimmedPrompt;
  return `${trimmedPrompt}\n\nAdditional dashboard revision instructions:\n${trimmedInstructions}`;
}

export function parseDashboardPayload(raw: unknown): DashboardParseResult {
  let parsed: unknown = raw;

  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Dashboard response was not valid JSON."
      };
    }
  }

  const result = dashboardPayloadSchema.safeParse(parsed);
  if (!result.success) {
    return {
      success: false,
      error: result.error.issues.map((issue) => issue.message).join("; ")
    };
  }

  return { success: true, data: result.data };
}

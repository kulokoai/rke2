import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OutputFormatSelector } from "@/components/chat/OutputFormatSelector";
import {
  buildDashboardPrompt,
  parseDashboardPayload
} from "@/types/dashboard";

const validDashboard = {
  type: "dashboard",
  id: "dash-test",
  title: "Revenue Dashboard",
  executiveSummary: "Revenue is trending upward.",
  widgets: [
    {
      id: "kpi-1",
      type: "kpi",
      title: "Revenue",
      value: "$100K",
      change: "+12%",
      trend: "up"
    }
  ],
  layout: {
    type: "grid",
    columns: 2
  }
};

describe("dashboard output format", () => {
  it("preserves the original prompt and revision instructions without injecting schema text", () => {
    const prompt = buildDashboardPrompt("Summarize sales", "add a trend line");

    expect(prompt).toContain("Summarize sales");
    expect(prompt).toContain("add a trend line");
    expect(prompt).not.toMatch(/You are a dashboard generator/i);
  });

  it("returns just the user prompt when no revision instructions are provided", () => {
    const prompt = buildDashboardPrompt("Summarize sales");

    expect(prompt).toBe("Summarize sales");
  });

  it("validates dashboard JSON responses", () => {
    const parsed = parseDashboardPayload(JSON.stringify(validDashboard));

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.id).toBe("dash-test");
    }
  });

  it("rejects malformed dashboard JSON", () => {
    const parsed = parseDashboardPayload("{not json");

    expect(parsed.success).toBe(false);
  });

  it("renders selectable output formats with coming soon placeholders disabled", () => {
    const onChange = vi.fn();
    render(<OutputFormatSelector value="default" onChange={onChange} />);

    expect(screen.getByRole("combobox", { name: "Output format" })).toHaveValue("default");
    expect(screen.getByRole("option", { name: "Word Document - Coming soon" })).toBeDisabled();

    fireEvent.change(screen.getByRole("combobox", { name: "Output format" }), {
      target: { value: "dashboard" }
    });

    expect(onChange).toHaveBeenCalledWith("dashboard");
  });
});

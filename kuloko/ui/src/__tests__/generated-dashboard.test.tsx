import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { GeneratedDashboardPage } from "@/components/dashboard/GeneratedDashboardPage";
import { saveDashboardPayload } from "@/lib/dashboard/storage";
import { isParkedPath } from "@/lib/auth/parkedRoutes";
import { DashboardChatCard } from "@/components/chat/DashboardChatCard";
import type { DashboardPayload } from "@/types/dashboard";

const payload: DashboardPayload = {
  type: "dashboard",
  id: "dash-test-1",
  title: "Revenue",
  executiveSummary: "Up.",
  widgets: [
    {
      id: "kpi-1",
      type: "kpi",
      title: "Revenue",
      value: "$1"
    }
  ],
  layout: { type: "grid", columns: 1 }
};

describe("isParkedPath", () => {
  it("parks usage/system dashboards and the /dashboard index", () => {
    expect(isParkedPath("/dashboard")).toBe(true);
    expect(isParkedPath("/dashboard/usage")).toBe(true);
    expect(isParkedPath("/dashboard/system")).toBe(true);
    expect(isParkedPath("/dev")).toBe(true);
    expect(isParkedPath("/settings")).toBe(true);
  });

  it("does not park generated dashboard ids", () => {
    expect(isParkedPath("/dashboard/dash-test-1")).toBe(false);
    expect(isParkedPath("/dashboard/abc")).toBe(false);
  });
});

describe("GeneratedDashboardPage", () => {
  it("loads a stored dashboard and keeps PDF disabled", () => {
    saveDashboardPayload(payload);
    render(<GeneratedDashboardPage dashboardId="dash-test-1" />);
    expect(screen.getByRole("heading", { level: 1, name: "Revenue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
    expect(screen.getByText(/PDF export is not available/)).toBeInTheDocument();
  });

  it("shows an honest empty state when storage is empty", () => {
    render(<GeneratedDashboardPage dashboardId="missing-dash" />);
    expect(screen.getByText("Dashboard not found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to chat" })).toHaveAttribute("href", "/chat");
  });
});

describe("DashboardChatCard PDF control", () => {
  it("disables Download PDF and still links to the full page", () => {
    render(
      <DashboardChatCard
        payload={payload}
        onRegenerate={async () => undefined}
      />
    );
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "View Full Dashboard" })).toHaveAttribute(
      "href",
      "/dashboard/dash-test-1"
    );
    fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
  });
});

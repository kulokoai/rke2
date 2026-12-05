/**
 * UI gap audit — SYS dashboard items: SYS-04 (service badges, admins only),
 * SYS-05 (tiles lead where you fix them), SYS-15 (when denials matter),
 * SYS-16 (an empty account gets words), SYS-24 (as-of + Refresh), SYS-25
 * (zero queries stated), SYS-26 (status words), SYS-27 (freshness terms).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const authState = vi.hoisted(() => ({ perms: new Set<string>() }));
const apiState = vi.hoisted(() => ({
  totals: null as unknown,
  summary: { window_days: 7 } as unknown,
  health: null as unknown,
  healthFails: false,
  summaryCalls: 0,
  healthCalls: 0
}));

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({
    me: { id: "u1", username: "tester", display_name: null, permissions: [...authState.perms] },
    status: "authenticated" as const,
    permissions: authState.perms,
    hasPerm: (slug: string) => authState.perms.has(slug),
    refresh: async () => {}
  })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRegisterTotals: async () => apiState.totals,
  getDashboardSummary: async () => {
    apiState.summaryCalls += 1;
    return apiState.summary;
  }
}));

vi.mock("@/lib/api/systemStatus", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getServiceHealth: async () => {
    apiState.healthCalls += 1;
    if (apiState.healthFails) throw new Error("down");
    return apiState.health;
  }
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>{children}</a>
  )
}));

import { ApplianceDashboard } from "@/components/dashboard/ApplianceDashboard";

const TOTALS = {
  total: 10, vector_total: 99,
  freshness_counts: { red: 2, amber: 3, green: 5 },
  clearance: { code: "PROTECTED_B", rank: 2 }
};

beforeEach(() => {
  authState.perms = new Set();
  apiState.totals = null;
  apiState.summary = { window_days: 7 };
  apiState.health = null;
  apiState.healthFails = false;
  apiState.summaryCalls = 0;
  apiState.healthCalls = 0;
});
afterEach(cleanup);

describe("SYS-04 — service health badges", () => {
  it("an administrator sees one badge per service, with an If-red sentence for a down one", async () => {
    authState.perms = new Set(["audit.view"]);
    apiState.summary = { window_days: 7, authz_denied: 0 };
    apiState.health = { services: { ollama: true, qdrant: false }, probe_timeout_seconds: 2 };
    render(<ApplianceDashboard />);
    const tile = (await screen.findByText("Services")).closest("section") as HTMLElement;
    expect(within(tile).getByText("Language models")).toBeTruthy();
    expect(within(tile).getByText("Search index")).toBeTruthy();
    expect(within(tile).getAllByText("Up")).toHaveLength(1);
    expect(within(tile).getAllByText("Down")).toHaveLength(1);
    expect(within(tile).getByText(/If red: Questions can't find documents/)).toBeTruthy();
    expect(within(tile).queryByText(/If red: Answers will fail/)).toBeNull();
  });

  it("a non-admin is never asked about services (positive control above)", async () => {
    authState.perms = new Set(["source.view"]);
    apiState.totals = TOTALS;
    render(<ApplianceDashboard />);
    await screen.findByText("Corpus");
    expect(apiState.healthCalls).toBe(0);
    expect(screen.queryByText("Services")).toBeNull();
  });

  it("a failed probe call is not reported as everything down", async () => {
    authState.perms = new Set(["models.manage"]);
    apiState.healthFails = true;
    render(<ApplianceDashboard />);
    expect(await screen.findByText(/Could not check the services just now/)).toBeTruthy();
    expect(screen.queryByText("Down")).toBeNull();
  });
});

describe("SYS-05 / SYS-15 / SYS-27 — tiles lead somewhere and explain themselves", () => {
  it("freshness and refusals link to filtered screens", async () => {
    authState.perms = new Set(["source.view", "audit.view"]);
    apiState.totals = TOTALS;
    apiState.summary = { window_days: 7, authz_denied: 4, queries: { runs: 3, p50_ms: 900, p95_ms: 4000 } };
    apiState.health = { services: {}, probe_timeout_seconds: 2 };
    render(<ApplianceDashboard />);
    const overdue = (await screen.findByText("overdue")).closest("a") as HTMLAnchorElement;
    expect(overdue.getAttribute("href")).toBe("/documents?freshness=red");
    const denied = screen.getByText("denied").closest("a") as HTMLAnchorElement;
    expect(denied.getAttribute("href")).toBe("/admin/audit?action=authz.denied");
    expect(screen.getByText(/Many from one account in a short time are worth reviewing/)).toBeTruthy();
    expect(screen.getByText(/Documents without a review date count as due for review/)).toBeTruthy();
  });

  it("no link to a screen the caller can't open", async () => {
    authState.perms = new Set(["groups.manage"]);
    apiState.summary = { window_days: 7, access: { active_users: 4, groups: 3, active_compartments: 1 } };
    apiState.health = { services: {}, probe_timeout_seconds: 2 };
    render(<ApplianceDashboard />);
    await screen.findByText("Access model");
    expect(screen.getByText("active accounts").closest("a")).toBeNull();
    expect(screen.getByText("active compartments").closest("a")).toBeNull();
    // positive control: the Groups screen is theirs
    expect((screen.getByText("groups").closest("a") as HTMLAnchorElement).getAttribute("href")).toBe("/admin/groups");
  });
});

describe("SYS-25 / SYS-26 — zeros and statuses in words", () => {
  it("zero queries is stated, not dropped", async () => {
    authState.perms = new Set(["audit.view"]);
    apiState.summary = { window_days: 7, authz_denied: 0, queries: { runs: 0 } };
    apiState.health = { services: {}, probe_timeout_seconds: 2 };
    render(<ApplianceDashboard />);
    expect(await screen.findByText("No queries in the last 7 days.")).toBeTruthy();
    expect(screen.queryByText("median")).toBeNull();
  });

  it("run statuses read as words", async () => {
    authState.perms = new Set(["agent.run"]);
    apiState.summary = {
      window_days: 7,
      agents: { active: 2, runs: 5, by_status: { completed: 3, partial: 1, failed: 1 } }
    };
    render(<ApplianceDashboard />);
    expect(await screen.findByText("finished")).toBeTruthy();
    expect(screen.getByText("finished with gaps")).toBeTruthy();
    expect(screen.getByText("failed")).toBeTruthy();
    expect(screen.queryByText("partial")).toBeNull();
  });
});

describe("SYS-16 / SYS-24 — empty accounts and freshness of the page", () => {
  it("an account with nothing to see is told so, in words about itself only", async () => {
    authState.perms = new Set(["query.run"]);
    render(<ApplianceDashboard />);
    expect(await screen.findByText("Nothing to report for your account.")).toBeTruthy();
  });

  it("positive control: an entitled account gets tiles, not the empty line", async () => {
    authState.perms = new Set(["source.view"]);
    apiState.totals = TOTALS;
    render(<ApplianceDashboard />);
    await screen.findByText("Corpus");
    expect(screen.queryByText("Nothing to report for your account.")).toBeNull();
  });

  it("shows an as-of time and Refresh re-queries", async () => {
    authState.perms = new Set(["source.view"]);
    apiState.totals = TOTALS;
    render(<ApplianceDashboard />);
    await screen.findByText("Corpus");
    expect(screen.getByText(/as of/)).toBeTruthy();
    const before = apiState.summaryCalls;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(apiState.summaryCalls).toBe(before + 1));
  });
});

describe("WP-AC5b (Q-5 safeguard 2) — No custodian assigned", () => {
  it("the health card shows the badge when the health JSON carries it", async () => {
    authState.perms = new Set(["audit.view"]);
    apiState.summary = { window_days: 7, authz_denied: 0 };
    apiState.health = {
      services: { ollama: true },
      probe_timeout_seconds: 2,
      attention: [{ key: "no_custodian", label: "No custodian assigned" }]
    };
    render(<ApplianceDashboard />);
    const box = await screen.findByTestId("health-attention");
    expect(within(box).getByText("No custodian assigned")).toBeInTheDocument();
    expect(within(box).getByText("Needs set-up")).toBeInTheDocument();
  });

  it("no badge when there is nothing to set up", async () => {
    authState.perms = new Set(["audit.view"]);
    apiState.summary = { window_days: 7, authz_denied: 0 };
    apiState.health = { services: { ollama: true }, probe_timeout_seconds: 2 };
    render(<ApplianceDashboard />);
    await screen.findByText("Services");
    expect(screen.queryByTestId("health-attention")).toBeNull();
  });
});

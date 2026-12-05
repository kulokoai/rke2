/**
 * WP-UX8 (γ) — Users, Audit, Models and Compartments in the shared admin frame.
 *
 * Layout moved; the API calls did not. These pin the new surface: header
 * counts, display-only search, create/add forms behind the header button,
 * compartments grouped by lifecycle state — plus the audit row-pair keys
 * (the bare <> fragment used to draw React's missing-key warning).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ cp: vi.fn() }));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp,
  getManagedCompartments: () =>
    Promise.resolve({
      compartments: [
        { id: "c1", key: "op-heron", label: "Op Heron", active: true, state: "active", document_count: 3, groups: [{ id: "g1", name: "Major Crime" }] },
        { id: "c2", key: "op-kestrel", label: "Op Kestrel", active: false, state: "dormant", document_count: 1, groups: [] },
        { id: "c3", key: "op-old", label: "Op Old", active: false, state: "retired", document_count: 0, groups: [] }
      ]
    }),
  getCompartmentGroupCandidates: () => Promise.resolve({ groups: [{ id: "g1", name: "Major Crime" }, { id: "g2", name: "Traffic" }] })
}));

import { UsersScreen } from "@/components/admin/UsersScreen";
import { AuditScreen } from "@/components/admin/AuditScreen";
import { ModelsScreen } from "@/components/admin/ModelsScreen";
import { CompartmentsScreen } from "@/components/admin/CompartmentsScreen";

const USERS = [
  { id: "u1", username: "cassie", display_name: "Cassie", email: null, is_active: true, totp_enabled: true, must_change_password: false, created_at: "", last_login_at: null, groups: ["Major Crime"], clearance: { code: "PB", rank: 2, display_label: "Protected B" } },
  { id: "u2", username: "alba", display_name: "Alba", email: null, is_active: false, totp_enabled: false, must_change_password: false, created_at: "", last_login_at: null, groups: [], clearance: { code: "U", rank: 0, display_label: "Unclassified" } }
];
const AUDIT = [
  { id: 11, ts: "2026-10-06T12:00:00Z", actor_user_id: "u1", actor_username: "cassie", actor_display_name: "Cassie", action: "auth.login", target_type: null, target_id: null, ip: "10.0.0.1", user_agent: null, detail: { method: "password" }, success: true },
  { id: 12, ts: "2026-10-06T12:01:00Z", actor_user_id: "u2", actor_username: "alba", actor_display_name: "Alba", action: "documents.download", target_type: "document", target_id: "x.pdf", ip: "10.0.0.2", user_agent: null, detail: { reason: "denied" }, success: false }
];

beforeEach(() => {
  api.cp.mockReset();
  api.cp.mockImplementation(async (path: string) => {
    if (path === "/api/users") return { users: USERS };
    if (path.startsWith("/api/audit")) return { total: 2, items: AUDIT };
    if (path === "/api/admin/models") return { models: [{ id: "m1", tag: "qwen", name: "Qwen", purpose: "chat", vram_mb: 9000, num_ctx: 8192, ctx_char_budget: null, provenance: null, license: null, enabled: true, is_default: true, group_ids: [] }] };
    if (path === "/api/groups") return { groups: [] };
    if (path === "/api/admin/policies") throw new Error("no slug");
    return {};
  });
});

afterEach(() => vi.restoreAllMocks());

describe("Users", () => {
  it("shows counts, filters display-only, and keeps create behind + New user", async () => {
    render(<UsersScreen />);
    await waitFor(() => expect(screen.getByText("2 users · 1 active · Local authentication")).toBeTruthy());
    // Name over username, as the wireframe.
    expect(screen.getByText("Cassie")).toBeTruthy();
    expect(screen.getByText("cassie")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "alb" } });
    expect(screen.queryByText("Cassie")).toBeNull();
    expect(screen.getByText("Alba")).toBeTruthy();

    expect(screen.queryByLabelText("Username")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+ New user" }));
    expect(screen.getByLabelText("Username")).toBeTruthy();
    expect(screen.getByRole("button", { name: "+ Create user" })).toBeTruthy();
  });
});

describe("Audit", () => {
  it("renders keyed row pairs, expands an event, and marks failures twice over", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<AuditScreen />);
    await waitFor(() => expect(screen.getByText("auth.login")).toBeTruthy());
    expect(screen.getByText("Append-only · 2 events match the current filter")).toBeTruthy();
    // No React missing-key warning for the row pairs.
    const keyWarnings = errors.mock.calls.filter((c) => String(c[0]).includes("unique \"key\""));
    expect(keyWarnings).toHaveLength(0);

    const failed = screen.getByText("documents.download").closest("tr")!;
    expect(failed.className).toContain("k-row-danger");
    expect(within(failed).getByText("✗")).toBeTruthy();

    fireEvent.click(screen.getByText("auth.login"));
    expect(screen.getByText(/"method": "password"/)).toBeTruthy();
  });
});

describe("Models", () => {
  it("keeps the add form behind + Add model", async () => {
    render(<ModelsScreen />);
    await waitFor(() => expect(screen.getByText("1 models · 1 enabled")).toBeTruthy());
    expect(screen.queryByPlaceholderText("Display name")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+ Add model" }));
    expect(screen.getByPlaceholderText("Display name")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add (disabled)" })).toBeTruthy();
  });
});

describe("Compartments", () => {
  it("groups the list by lifecycle state and puts lifecycle actions in the header", async () => {
    render(<CompartmentsScreen />);
    // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
    const list = await screen.findByRole("complementary", { name: "Topics list" });
    await waitFor(() => expect(within(list).getByText("Op Heron")).toBeTruthy());
    for (const heading of ["Active", "Dormant", "Retired"]) {
      expect(within(list).getByText(heading)).toBeTruthy();
    }
    // First (active) compartment selected: dormant-able, contents available.
    expect(screen.getByRole("heading", { level: 2, name: "Op Heron" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Make dormant" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Contents (3)" })).toBeTruthy();
    // Grant offers only groups not already members.
    const grant = screen.getByLabelText("Give it to a role") as HTMLSelectElement;
    const options = Array.from(grant.options).map((o) => o.textContent);
    expect(options).toEqual(["Give it to a role…", "Traffic"]);

    fireEvent.click(within(list).getByText("Op Kestrel"));
    expect(screen.getByRole("button", { name: "Reactivate…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make dormant" })).toBeNull();
  });
});

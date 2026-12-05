/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Groups, what the
 * screen says.
 *
 * GRP-08: the administrators behind the count are named, with the group that
 *         makes each one an administrator.
 * GRP-11: the description leads each permission row; the slug stays visible.
 * GRP-12: "admin only" is explained visibly, and the count says how many.
 * GRP-22: why agent boxes are dead on a system group, said on screen.
 * GRP-23: Select all / Clear all (WP-UX8) — present on an ordinary group.
 * GRP-24: clearance level labels can be renamed; only changed fields are sent.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const G_OFFICERS = "11111111-1111-1111-1111-111111111111";
const G_ADMINS = "22222222-2222-2222-2222-222222222222";
const G_DELEGATES = "33333333-3333-3333-3333-333333333333";
const CASSIE = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ALBA = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const DEV = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const GONE = "dddddddd-dddd-dddd-dddd-dddddddddddd";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  me: null as null | Record<string, unknown>
}));

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => {
  const value = () => ({
    me: state.me,
    status: "authenticated" as const,
    permissions: new Set(["groups.manage"]),
    hasPerm: () => true,
    refresh: async () => {}
  });
  return { ...(await importOriginal<object>()), useAuth: value, useOptionalAuth: value };
});

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method) {
      state.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      return { status: "ok" };
    }
    if (path === "/api/groups") {
      return {
        groups: [
          { id: G_ADMINS, name: "Administrators", description: null, is_system: true, member_count: 2,
            permissions: ["query.run", "audit.view", "groups.manage"], levels: [],
            agent_members: [] },
          { id: G_OFFICERS, name: "Records Officers", description: null, is_system: false, member_count: 1,
            permissions: ["query.run"], levels: [], agent_members: [] },
          // a customer group holding groups.manage confers admin too (UX5-α)
          { id: G_DELEGATES, name: "Delegates", description: null, is_system: false, member_count: 1,
            permissions: ["groups.manage"], levels: [], agent_members: [] }
        ],
        permission_catalog: [
          { slug: "query.run", description: "Submit queries against active data sources", admin_only: false },
          { slug: "audit.view", description: "View and filter the audit log", admin_only: true },
          { slug: "groups.manage", description: "Manage groups", admin_only: false }
        ]
      };
    }
    if (path === "/api/users") {
      return {
        users: [
          { id: CASSIE, username: "cassie", display_name: "Cassie", is_active: true, groups: ["Administrators"] },
          { id: ALBA, username: "alba", display_name: "Alba", is_active: true, groups: ["Records Officers"] },
          { id: DEV, username: "dev", display_name: "Dev", is_active: true, groups: ["Delegates", "Administrators"] },
          // deactivated: still a member, but cannot administer (admin_floor counts is_active)
          { id: GONE, username: "gone", display_name: "Gone", is_active: false, groups: ["Administrators"] }
        ]
      };
    }
    if (path === "/api/classifications") {
      return {
        classifications: [
          { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified", description: "Releasable to all." },
          { rank: 1, code: "PROTECTED_A", display_label: "Protected A", description: "Low sensitivity." }
        ]
      };
    }
    if (path === "/api/agents") return { agents: [{ id: "ag1", name: "research-desk", enabled: true }] };
    return {};
  })
}));

const groupList = () => within(screen.getByTestId("group-list"));

async function open(name: string) {
  render(<GroupsScreen />);
  await waitFor(() => expect(groupList().getByText(name)).toBeTruthy());
  fireEvent.click(groupList().getByText(name));
  await waitFor(() => expect(screen.getByRole("heading", { level: 2, name })).toBeTruthy());
  await waitFor(() => expect(screen.getByText("query.run")).toBeTruthy());
}

beforeEach(() => {
  state.calls = [];
  state.me = { id: CASSIE, username: "cassie", permissions: ["groups.manage"], admin_count: 2 };
  vi.restoreAllMocks();
});

describe("GRP-08 — name the administrators", () => {
  it("lists active admins with the granting groups; a deactivated member is not one", async () => {
    await open("Records Officers");
    const list = screen.getByTestId("admin-principals");
    expect(list.textContent).toContain("Cassie (cassie) (via Administrators)");
    expect(list.textContent).toContain("Dev (dev) (via Delegates, Administrators)");
    expect(list.textContent).not.toContain("Gone");
    expect(list.textContent).not.toContain("Alba");
  });

  it("POSITIVE CONTROL for the gate: no admin_count, no list", async () => {
    state.me = { id: CASSIE, username: "cassie", permissions: ["groups.manage"] };
    await open("Records Officers");
    expect(screen.queryByTestId("admin-principals")).toBeNull();
  });
});

describe("GRP-11 / GRP-12 — permission rows", () => {
  it("GRP-11: the description comes before the slug, and the slug stays visible", async () => {
    await open("Records Officers");
    const row = screen.getByText("query.run").closest("label") as HTMLElement;
    const text = row.textContent ?? "";
    expect(text.indexOf("Submit queries")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Submit queries")).toBeLessThan(text.indexOf("query.run"));
  });

  it("GRP-12: explains admin-only visibly and counts it", async () => {
    await open("Records Officers");
    expect(screen.getByTestId("admin-only-note").textContent).toMatch(/held only by the Administrators role/);
    expect(screen.getByText(/of 3 granted · 1 admin only/)).toBeTruthy();
  });

  it("GRP-12: no admin-only note on a system group, where nothing is editable", async () => {
    await open("Administrators");
    expect(screen.queryByTestId("admin-only-note")).toBeNull();
  });
});

describe("GRP-22 / GRP-23", () => {
  it("GRP-22: says why agent boxes are disabled on a system group", async () => {
    await open("Administrators");
    expect(screen.getByTestId("agent-system-group-note").textContent).toMatch(/create a dedicated role/);
  });

  it("GRP-22 POSITIVE CONTROL: an ordinary group has live agent boxes and no note", async () => {
    await open("Records Officers");
    expect((screen.getByLabelText(/research-desk/) as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByTestId("agent-system-group-note")).toBeNull();
  });

  it("GRP-23: Select all / Clear all are present on an ordinary group (WP-UX8)", async () => {
    await open("Records Officers");
    expect(screen.getByRole("button", { name: "Select all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear all" })).toBeTruthy();
  });
});

describe("GRP-24 — rename clearance levels", () => {
  it("PATCHes only the rung and fields that changed", async () => {
    await open("Records Officers");
    fireEvent.click(screen.getByRole("button", { name: "Rename classification levels" }));
    const form = screen.getByRole("form", { name: "Rename classification levels" });
    fireEvent.change(within(form).getByLabelText("Name for PROTECTED_A"), { target: { value: "Restricted" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save names" }));
    await waitFor(() => expect(state.calls).toHaveLength(1));
    expect(state.calls[0]).toEqual({
      path: "/api/classifications/PROTECTED_A",
      method: "PATCH",
      body: { display_label: "Restricted" }
    });
    await waitFor(() => expect(screen.getByText(/Classification levels updated: Restricted/)).toBeTruthy());
  });

  it("an unchanged editor sends nothing, and a blank label cannot be saved", async () => {
    await open("Records Officers");
    fireEvent.click(screen.getByRole("button", { name: "Rename classification levels" }));
    const form = screen.getByRole("form", { name: "Rename classification levels" });
    const saveBtn = within(form).getByRole("button", { name: "Save names" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false); // positive control
    fireEvent.change(within(form).getByLabelText("Name for UNCLASSIFIED"), { target: { value: "  " } });
    expect(saveBtn.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText("Name for UNCLASSIFIED"), { target: { value: "Unclassified" } });
    fireEvent.click(saveBtn);
    await waitFor(() => expect(screen.queryByRole("form", { name: "Rename classification levels" })).toBeNull());
    expect(state.calls).toEqual([]);
  });
});

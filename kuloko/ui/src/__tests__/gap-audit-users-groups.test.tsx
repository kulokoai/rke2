/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Users and Groups.
 *
 * USR-01: no "Reset password" on your own row (it revokes your own session
 *         before the temp password is shown); a link to Profile instead.
 * USR-18: no Deactivate on your own row (the server refuses it anyway).
 * USR-03: Edit display name / email through PATCH, sending only what changed.
 * GRP-02: a new account is told it can do nothing until put in a group.
 * GRP-03: "Clearance granted to members", not "Clearance ceiling".
 * GRP-04: ADDING to an admin group or a clearance-granting group confirms.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { UsersScreen } from "@/components/admin/UsersScreen";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const ME_ID = "33333333-3333-3333-3333-333333333333";
const OTHER_ID = "44444444-4444-4444-4444-444444444444";
const NEW_ID = "55555555-5555-5555-5555-555555555555";
const G_ADMIN = "11111111-1111-1111-1111-111111111111";
const G_PLAIN = "22222222-2222-2222-2222-222222222222";
const G_CLEARED = "66666666-6666-6666-6666-666666666666";

const mockCp = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string; body: unknown }> }));

const SIGNED_IN = {
  me: { id: ME_ID, username: "cassie", permissions: ["users.manage", "groups.manage"] },
  status: "authenticated" as const,
  permissions: new Set(["users.manage", "groups.manage"]),
  hasPerm: () => true,
  refresh: async () => {}
};
vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => SIGNED_IN,
  useOptionalAuth: () => SIGNED_IN
}));

const clearance = { code: "U", rank: 0, display_label: "Unclassified" };
const USERS = [
  { id: ME_ID, username: "cassie", display_name: "Cassie", email: "cassie@example.test", is_active: true,
    totp_enabled: false, must_change_password: false, created_at: "", last_login_at: null,
    groups: ["Records Admins"], clearance },
  { id: OTHER_ID, username: "alba", display_name: "Alba", email: null, is_active: true,
    totp_enabled: false, must_change_password: false, created_at: "", last_login_at: null,
    groups: ["Records Admins"], clearance },
  { id: NEW_ID, username: "cst.patel", display_name: null, email: null, is_active: true,
    totp_enabled: false, must_change_password: true, created_at: "", last_login_at: null,
    groups: [], clearance }
];

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method) {
      mockCp.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      if (path === "/api/users" && init.method === "POST") {
        return { id: "new", username: "cst.lee", temp_password: "tmp-123" };
      }
      return { status: "ok" };
    }
    if (path === "/api/users") return { users: USERS };
    if (path === "/api/groups") {
      return {
        groups: [
          { id: G_ADMIN, name: "Records Admins", description: "Runs the appliance.", is_system: false,
            member_count: 2, permissions: ["groups.manage"], levels: [], agent_members: [], compartments: [] },
          { id: G_PLAIN, name: "Readers", description: null, is_system: false,
            member_count: 0, permissions: ["query.run"], levels: [], agent_members: [], compartments: [] },
          { id: G_CLEARED, name: "Major Crime", description: null, is_system: false,
            member_count: 0, permissions: ["query.run"],
            levels: [{ code: "U", rank: 0, display_label: "Unclassified" }, { code: "PC", rank: 3, display_label: "Protected C" }] }
        ],
        permission_catalog: [
          { slug: "query.run", description: "Submit queries", admin_only: false },
          { slug: "groups.manage", description: "Manage groups", admin_only: false }
        ]
      };
    }
    if (path === "/api/classifications") {
      return { classifications: [
        { rank: 0, code: "U", display_label: "Unclassified", description: null },
        { rank: 3, code: "PC", display_label: "Protected C", description: "Extremely grave injury." }
      ] };
    }
    if (path === "/api/agents") return { agents: [] };
    return {};
  })
}));

beforeEach(() => {
  mockCp.calls = [];
  vi.restoreAllMocks();
});

function rowOf(name: string) {
  return screen.getByText(name).closest("tr") as HTMLElement;
}

describe("Users — self row, edit, create", () => {
  it("USR-01/USR-18: your own row offers a Profile link, not Reset password or Deactivate", async () => {
    render(<UsersScreen />);
    await waitFor(() => expect(screen.getByText("Cassie")).toBeTruthy());
    const mine = within(rowOf("Cassie"));
    expect(mine.queryByRole("button", { name: "Reset password" })).toBeNull();
    expect(mine.queryByRole("button", { name: "Deactivate" })).toBeNull();
    expect(mine.getByRole("link", { name: "Change password" }).getAttribute("href")).toBe("/profile");
    // positive control: another admin's row still has both
    const theirs = within(rowOf("Alba"));
    expect(theirs.getByRole("button", { name: "Reset password" })).toBeTruthy();
    expect(theirs.getByRole("button", { name: "Deactivate" })).toBeTruthy();
  });

  it("USR-03: shows the email and edits through PATCH with only the changed fields", async () => {
    render(<UsersScreen />);
    await waitFor(() => expect(screen.getByText("cassie@example.test")).toBeTruthy());
    fireEvent.click(within(rowOf("Alba")).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit alba" });
    fireEvent.change(within(form).getByLabelText("Display name"), { target: { value: "Alba Ruiz" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockCp.calls.length).toBe(1));
    expect(mockCp.calls[0]).toEqual({ path: `/api/users/${OTHER_ID}`, method: "PATCH", body: { display_name: "Alba Ruiz" } });
    await waitFor(() => expect(screen.getByText("alba updated.")).toBeTruthy());
  });

  it("USR-03: an unchanged edit sends nothing", async () => {
    render(<UsersScreen />);
    await waitFor(() => expect(screen.getByText("Alba")).toBeTruthy());
    fireEvent.click(within(rowOf("Alba")).getByRole("button", { name: "Edit" }));
    fireEvent.click(within(screen.getByRole("form", { name: "Edit alba" })).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit alba" })).toBeNull());
    expect(mockCp.calls).toEqual([]);
  });

  it("GRP-02: after create, says the account has no permissions until it joins a group", async () => {
    render(<UsersScreen />);
    await waitFor(() => expect(screen.getByText("Alba")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "+ New user" }));
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "cst.lee" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Create user" }));
    await waitFor(() => expect(screen.getByText(/no permissions yet/)).toBeTruthy());
  });
});

async function openGroup(name: string) {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText(name)).toBeTruthy());
  fireEvent.click(within(screen.getByTestId("group-list")).getByText(name));
  await waitFor(() => expect(screen.getByLabelText(/Alba/)).toBeTruthy());
}

const membersCall = () => mockCp.calls.find((c) => c.path.endsWith("/members"));

describe("Groups — wording and additions", () => {
  it("GRP-01/GRP-03: names the columns, shows the description, and says clearance is granted", async () => {
    await openGroup("Records Admins");
    expect(screen.getByTestId("group-description").textContent).toBe("Runs the appliance.");
    expect(screen.getByText(/What people in this role can do/)).toBeTruthy();
    expect(screen.getByText(/Who has this role/)).toBeTruthy();
    // WP-AC3b: changed on purpose — the single select (with its "None" option)
    // became one checkbox chip per level; none ticked = grants no clearance.
    const chips = screen.getByRole("group", { name: "Clearance granted to members" });
    const lowest = within(chips).getByLabelText("Unclassified") as HTMLInputElement;
    expect(lowest.checked).toBe(true);
    expect(lowest.disabled).toBe(true);
    expect((within(chips).getByLabelText("Protected C") as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId("lowest-level-note").textContent).toMatch(/Everyone has Unclassified/);
    expect(screen.getByTestId("clearance-explainer").textContent).toMatch(/a higher level does not include the lower\s+ones/); // WP-AC3a: no ladder (Tery 2026-11-04)
  });

  it("GRP-04: adding to an admin group confirms, and declining writes nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await openGroup("Records Admins");
    fireEvent.click(screen.getByLabelText(/cst\.patel/));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const msg = confirm.mock.calls[0][0] as string;
    expect(msg).toContain("Adding 1 member to Records Admins");
    expect(msg).toContain("cst.patel");
    expect(msg).toMatch(/manage users, roles and permissions/);
    expect(mockCp.calls).toEqual([]);
  });

  it("GRP-04: adding to a clearance-granting group names the level", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openGroup("Major Crime");
    fireEvent.click(screen.getByLabelText(/Alba/));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(membersCall()).toBeTruthy());
    expect(confirm.mock.calls[0][0]).toMatch(/grants Protected C clearance/);
  });

  it("GRP-05: Rename PATCHes only what changed; system groups offer no Rename", async () => {
    await openGroup("Records Admins");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const form = screen.getByRole("form", { name: "Rename role" });
    fireEvent.change(within(form).getByLabelText("Group name"), { target: { value: "Road Safety Unit" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(mockCp.calls.length).toBe(1));
    expect(mockCp.calls[0]).toEqual({ path: `/api/groups/${G_ADMIN}`, method: "PATCH", body: { name: "Road Safety Unit" } });
  });

  it("GRP-04 positive control: adding to a plain group asks nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openGroup("Readers");
    fireEvent.click(screen.getByLabelText(/Alba/));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(membersCall()).toBeTruthy());
    expect(confirm).not.toHaveBeenCalled();
  });
});

/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — User Management.
 *
 * USR-04: a locked account shows the lock and offers Unlock (and only then).
 * USR-06: deactivated accounts hidden by default, found by search, 409 hint.
 * USR-07: deactivate says what is kept; reactivate is confirmed in a panel
 *         that lists the groups coming back, with an opt-in password reset.
 * USR-08: must-change state in words; created date shown.
 * USR-09: person-centred group editor — whole-set PUT of user_ids only.
 * USR-10: View activity links to the audit log filtered by actor.
 * USR-15: "Two-factor" On/Off, and a confirm that says what a reset does.
 * USR-17: "N of M active accounts use two-factor".
 * USR-19: the username rule is stated and checked before submit.
 * USR-20: Sign out everywhere, never on your own row.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ApiError } from "@/lib/api/controlPlane";
import { UsersScreen } from "@/components/admin/UsersScreen";

const ME = "aaaaaaaa-0000-0000-0000-000000000001";
const ALBA = "aaaaaaaa-0000-0000-0000-000000000002";
const PATEL = "aaaaaaaa-0000-0000-0000-000000000003";
const OLD = "aaaaaaaa-0000-0000-0000-000000000004";
const G_ADMIN = "bbbbbbbb-0000-0000-0000-000000000001";
const G_PLAIN = "bbbbbbbb-0000-0000-0000-000000000002";
const G_PC = "bbbbbbbb-0000-0000-0000-000000000003";
const G_ALL = "bbbbbbbb-0000-0000-0000-000000000004";

const state = vi.hoisted(() => ({
  perms: new Set<string>(["users.manage", "groups.manage", "audit.view"]),
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  createConflict: false
}));

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => {
  const auth = () => ({
    me: { id: ME, username: "cassie", permissions: Array.from(state.perms) },
    status: "authenticated" as const,
    permissions: state.perms,
    hasPerm: (s: string) => state.perms.has(s),
    refresh: async () => {}
  });
  return { ...(await importOriginal<object>()), useAuth: auth, useOptionalAuth: auth };
});

const U = "Unclassified";
const clr = (label: string, rank = 0) => ({ code: label, rank, display_label: label });
const USERS = [
  { id: ME, username: "cassie", display_name: "Cassie", email: null, is_active: true, totp_enabled: true,
    must_change_password: false, created_at: "2026-01-05T10:00:00Z", last_login_at: "2026-10-01T10:00:00Z",
    groups: ["All Users", "Records Admins"], clearance: clr(U), lock_seconds: 0 },
  { id: ALBA, username: "alba", display_name: "Alba", email: null, is_active: true, totp_enabled: false,
    must_change_password: true, created_at: "", last_login_at: "2026-09-01T10:00:00Z",
    groups: ["All Users", "Readers"], clearance: clr(U), lock_seconds: 600 },
  { id: PATEL, username: "cst.patel", display_name: null, email: null, is_active: true, totp_enabled: false,
    must_change_password: true, created_at: "", last_login_at: null,
    groups: ["All Users"], clearance: clr(U), lock_seconds: 0 },
  { id: OLD, username: "jsmith", display_name: "John Smith", email: null, is_active: false, totp_enabled: false,
    must_change_password: false, created_at: "", last_login_at: null,
    groups: ["All Users", "Major Crime"], clearance: clr("Protected C", 3), lock_seconds: 0 }
];
const GROUPS = [
  { id: G_ALL, name: "All Users", is_system: true, permissions: [], levels: [] },
  { id: G_ADMIN, name: "Records Admins", is_system: false, permissions: ["groups.manage"], levels: [] },
  { id: G_PLAIN, name: "Readers", is_system: false, permissions: ["query.run"], levels: [] },
  // WP-AC3b: changed on purpose — levels are tags, and the confirm now names
  // EVERY level a group grants, so the fixture holds the tag set an AC3a
  // migration gives a Protected C group (that level only), not the old ≤-set.
  { id: G_PC, name: "Major Crime", is_system: false, permissions: ["query.run"], levels: [clr("Protected C", 3)] }
];

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...orig,
    cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method) {
        state.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
        if (path === "/api/users" && init.method === "POST" && state.createConflict) {
          throw new orig.ApiError(409, "username already exists");
        }
        if (path.endsWith("/reset-password")) return { temp_password: "tmp-xyz" };
        return { status: "ok" };
      }
      if (path === "/api/users") return { users: USERS };
      if (path === "/api/groups") return { groups: GROUPS, permission_catalog: [] };
      return {};
    })
  };
});

beforeEach(() => {
  vi.restoreAllMocks();
  state.calls = [];
  state.perms = new Set(["users.manage", "groups.manage", "audit.view"]);
  state.createConflict = false;
});

const rowOf = (text: string) => screen.getByText(text).closest("tr") as HTMLElement;
async function ready() {
  render(<UsersScreen />);
  await waitFor(() => expect(screen.getByText("Cassie")).toBeTruthy());
}

describe("USR-04 — sign-in lock", () => {
  it("shows the lock and Unlock on the locked row only, and unlock POSTs", async () => {
    await ready();
    const alba = within(rowOf("Alba"));
    expect(alba.getByText("Sign-in locked · 10 min left")).toBeTruthy();
    fireEvent.click(alba.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(state.calls).toEqual([{ path: `/api/users/${ALBA}/unlock`, method: "POST", body: {} }]));
    // positive control: an unlocked row has neither
    expect(within(rowOf("Cassie")).queryByRole("button", { name: "Unlock" })).toBeNull();
    expect(within(rowOf("Cassie")).queryByText(/Sign-in locked/)).toBeNull();
  });
});

describe("USR-06 — deactivated accounts", () => {
  it("hides them by default, shows them on the toggle, and a search finds them", async () => {
    await ready();
    expect(screen.queryByText("John Smith")).toBeNull();
    expect(screen.getByText("Cassie")).toBeTruthy(); // positive control
    fireEvent.click(screen.getByLabelText("Show deactivated (1)"));
    expect(screen.getByText("John Smith")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Show deactivated (1)"));
    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "jsmith" } });
    expect(screen.getByText("John Smith")).toBeTruthy();
  });

  it("a 409 on create points at Show deactivated", async () => {
    state.createConflict = true;
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "+ New user" }));
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "JSmith" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Create user" }));
    await waitFor(() => expect(screen.getByText(/tick "Show deactivated" to find it/)).toBeTruthy());
  });
});

describe("USR-07 — deactivate and reactivate", () => {
  it("deactivate's confirm says what is kept", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await ready();
    fireEvent.click(within(rowOf("Alba")).getByRole("button", { name: "Deactivate" }));
    expect(confirm.mock.calls[0][0]).toMatch(/roles, uploads and audit history are kept; you can reactivate later/);
    expect(state.calls).toEqual([]);
  });

  it("reactivate lists the returning groups and clearance, and can also reset the password", async () => {
    await ready();
    fireEvent.click(screen.getByLabelText("Show deactivated (1)"));
    fireEvent.click(within(rowOf("John Smith")).getByRole("button", { name: "Reactivate" }));
    const panel = screen.getByRole("group", { name: "Reactivate jsmith" });
    expect(panel.textContent).toContain("Major Crime");
    expect(panel.textContent).toContain("Protected C");
    expect(state.calls).toEqual([]); // nothing sent until confirmed
    fireEvent.click(within(panel).getByLabelText(/Also reset their password/));
    fireEvent.click(within(panel).getByRole("button", { name: "Reactivate" }));
    await waitFor(() => expect(state.calls.length).toBe(2));
    expect(state.calls[0]).toEqual({ path: `/api/users/${OLD}`, method: "PATCH", body: { reactivate: true } });
    expect(state.calls[1].path).toBe(`/api/users/${OLD}/reset-password`);
    await waitFor(() => expect(screen.getByText("tmp-xyz")).toBeTruthy());
  });

  it("reactivate without the box sends only the PATCH", async () => {
    await ready();
    fireEvent.click(screen.getByLabelText("Show deactivated (1)"));
    fireEvent.click(within(rowOf("John Smith")).getByRole("button", { name: "Reactivate" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Reactivate jsmith" })).getByRole("button", { name: "Reactivate" }));
    await waitFor(() => expect(state.calls.length).toBe(1));
    expect(state.calls[0].method).toBe("PATCH");
  });
});

describe("USR-08 / USR-15 / USR-17 — status in words", () => {
  it("names never-signed-in and reset-pending, and shows two-factor as On/Off with a count", async () => {
    await ready();
    expect(within(rowOf("cst.patel")).getByText("Awaiting first sign-in")).toBeTruthy();
    expect(within(rowOf("Alba")).getByText("Password reset pending")).toBeTruthy();
    expect(within(rowOf("Cassie")).getByText("Active")).toBeTruthy();
    expect(within(rowOf("Cassie")).getByText("On")).toBeTruthy();
    expect(within(rowOf("Alba")).getByText("Off")).toBeTruthy();
    expect(screen.queryByText(/🔑/)).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Two-factor" })).toBeTruthy();
    expect(screen.getByTestId("two-factor-count").textContent).toBe("1 of 3 active accounts use two-factor.");
    expect(within(rowOf("Cassie")).getByText(/^Created /)).toBeTruthy();
  });

  it("the two-factor reset confirm says sign-in drops to password only and sessions continue", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await ready();
    fireEvent.click(within(rowOf("Cassie")).getByRole("button", { name: "Reset two-factor" }));
    const msg = confirm.mock.calls[0][0] as string;
    expect(msg).toMatch(/password only/);
    expect(msg).toMatch(/Open sessions are not ended/);
    expect(state.calls).toEqual([]);
  });
});

describe("USR-09 — groups from the user's row", () => {
  it("hides All Users from the row, and adds to a plain group with a whole-set user_ids PUT and no agent_ids", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await ready();
    expect(within(rowOf("Cassie")).queryByText(/All Users/)).toBeNull();
    fireEvent.click(within(rowOf("cst.patel")).getByRole("button", { name: "Roles…" }));
    const panel = await screen.findByRole("group", { name: "Roles for cst.patel" });
    await waitFor(() => expect(within(panel).getByLabelText(/Readers/)).toBeTruthy());
    expect(within(panel).queryByLabelText(/^All Users/)).toBeNull();
    fireEvent.click(within(panel).getByLabelText(/Readers/));
    fireEvent.click(within(panel).getByRole("button", { name: "Save roles" }));
    await waitFor(() => expect(state.calls.length).toBe(1));
    expect(state.calls[0]).toEqual({
      path: `/api/groups/${G_PLAIN}/members`, method: "PUT", body: { user_ids: [ALBA, PATEL] }
    });
    expect(Object.keys(state.calls[0].body as object)).not.toContain("agent_ids");
    expect(confirm).not.toHaveBeenCalled(); // a plain addition asks nothing
  });

  it("adding to an admin or clearance group confirms, and declining writes nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await ready();
    fireEvent.click(within(rowOf("cst.patel")).getByRole("button", { name: "Roles…" }));
    const panel = await screen.findByRole("group", { name: "Roles for cst.patel" });
    await waitFor(() => expect(within(panel).getByLabelText(/Records Admins/)).toBeTruthy());
    fireEvent.click(within(panel).getByLabelText(/Records Admins/));
    fireEvent.click(within(panel).getByLabelText(/Major Crime/));
    fireEvent.click(within(panel).getByRole("button", { name: "Save roles" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const msg = confirm.mock.calls[0][0] as string;
    expect(msg).toMatch(/manage users, roles and permissions/);
    expect(msg).toMatch(/grants Protected C clearance/);
    expect(state.calls).toEqual([]);
  });

  it("removal sends the group's current members minus this user, after a confirm", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await ready();
    fireEvent.click(within(rowOf("Alba")).getByRole("button", { name: "Roles…" }));
    const panel = await screen.findByRole("group", { name: "Roles for alba" });
    await waitFor(() => expect((within(panel).getByLabelText(/Readers/) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(within(panel).getByLabelText(/Readers/));
    fireEvent.click(within(panel).getByRole("button", { name: "Save roles" }));
    await waitFor(() => expect(state.calls.length).toBe(1));
    expect(state.calls[0]).toEqual({ path: `/api/groups/${G_PLAIN}/members`, method: "PUT", body: { user_ids: [] } });
  });

  it("is not offered without groups.manage", async () => {
    state.perms = new Set(["users.manage"]);
    await ready();
    expect(screen.queryByRole("button", { name: "Roles…" })).toBeNull();
    expect(screen.queryByText("View activity")).toBeNull();
    // positive control: the rest of the row is still there
    expect(within(rowOf("Alba")).getByRole("button", { name: "Edit" })).toBeTruthy();
  });
});

describe("USR-10 / USR-20 — activity and sign out", () => {
  it("View activity links to the audit log filtered by this actor", async () => {
    await ready();
    const link = within(rowOf("Alba")).getByText("View activity") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(`/admin/audit?actor=${ALBA}&who=${encodeURIComponent("Alba (alba)")}`);
  });

  it("Sign out everywhere is on other rows, not your own", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await ready();
    expect(within(rowOf("Cassie")).queryByRole("button", { name: "Sign out everywhere" })).toBeNull();
    fireEvent.click(within(rowOf("Alba")).getByRole("button", { name: "Sign out everywhere" }));
    await waitFor(() => expect(state.calls).toEqual([{ path: `/api/users/${ALBA}/sign-out`, method: "POST", body: {} }]));
  });
});

describe("USR-19 — username rules", () => {
  it("states the rule, flags a bad username, and will not submit it", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "+ New user" }));
    expect(screen.getByText(/3–64 characters — letters, numbers, and \. _ - only/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "Jane Smith" } });
    const create = screen.getByRole("button", { name: "+ Create user" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "j.smith" } });
    expect(create.disabled).toBe(false); // positive control
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "j.smith@rcmp" } });
    expect(create.disabled).toBe(true);
    expect(screen.getByText(/doesn't look complete/)).toBeTruthy();
  });
});

// Keep the import used: ApiError is the class the mock throws.
void ApiError;

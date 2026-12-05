/**
 * WP-UX5 β and γ — the UI halves of the administrator floor.
 *
 * β: a save that removes members confirms first, with a count DIFFED FROM THE
 *    LOADED BASELINE. The payload is the *after* state, so a count derived from
 *    it would report "removing 0" for the save that removed everyone — which is
 *    the shape of the 2026-08-22 incident, where the submitted checkbox state
 *    simply became the membership and nothing said what had gone.
 *
 * γ: the standing banner. Renders at one administrator, gone at two, and has NO
 *    dismiss control — a warning people can dismiss becomes wallpaper, and this
 *    one has to still be there when UX5-δ lands.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";
import { AdminFloorBanner } from "@/components/ui/StandingBanner";

const G_ADMIN = "11111111-1111-1111-1111-111111111111";
const G_PLAIN = "22222222-2222-2222-2222-222222222222";
const ME_ID = "33333333-3333-3333-3333-333333333333";
const OTHER_ID = "44444444-4444-4444-4444-444444444444";
const THIRD_ID = "55555555-5555-5555-5555-555555555555";

const mockCp = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }> }));

// GroupsScreen reads `me` through useOptionalAuth (see the hook's docstring:
// it must stay mountable outside a provider). Mock THAT — mocking useAuth
// instead leaves `me` null, self-removal goes undetected, and line 7d fails
// for a reason that has nothing to do with the behaviour under test.
const SIGNED_IN = {
  me: { id: ME_ID, username: "cassie", permissions: ["groups.manage"] },
  status: "authenticated" as const,
  permissions: new Set(["groups.manage"]),
  hasPerm: () => true,
  refresh: async () => {}
};
vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => SIGNED_IN,
  useOptionalAuth: () => SIGNED_IN
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method) {
      mockCp.calls.push({ path, body: init.body ? JSON.parse(init.body) : undefined });
      return { status: "ok" };
    }
    if (path === "/api/groups") {
      return {
        groups: [
          {
            id: G_ADMIN, name: "Records Admins", description: null, is_system: false,
            member_count: 3, permissions: ["groups.manage", "query.run"],
            levels: [], agent_members: [], compartments: []
          },
          {
            id: G_PLAIN, name: "Readers", description: null, is_system: false,
            member_count: 2, permissions: ["query.run"],
            levels: [], agent_members: [], compartments: []
          }
        ],
        permission_catalog: [
          { slug: "query.run", description: "Submit queries", admin_only: false },
          { slug: "groups.manage", description: "Manage groups", admin_only: false }
        ]
      };
    }
    if (path === "/api/users") {
      return {
        users: [
          { id: ME_ID, username: "cassie", display_name: "Cassie", is_active: true,
            groups: ["Records Admins", "Readers"] },
          { id: OTHER_ID, username: "alba", display_name: "Alba", is_active: true,
            groups: ["Records Admins", "Readers"] },
          { id: THIRD_ID, username: "dev", display_name: "Dev", is_active: true,
            groups: ["Records Admins"] }
        ]
      };
    }
    if (path === "/api/classifications") return { classifications: [] };
    if (path === "/api/agents") return { agents: [] };
    return {};
  })
}));

async function openGroup(name: string) {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText(name)).toBeTruthy());
  fireEvent.click(within(screen.getByTestId("group-list")).getByText(name));
  await waitFor(() => expect(screen.getByLabelText(/Alba/, { exact: false })).toBeTruthy());
}

function membersCall() {
  return mockCp.calls.find((c) => c.path.endsWith("/members"));
}

describe("WP-UX5 β — removals confirm, counted from the baseline", () => {
  beforeEach(() => {
    mockCp.calls = [];
    vi.restoreAllMocks();
  });

  it("line 7a — a save removing NOBODY asks nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openGroup("Readers");
    // tick a slug so the form is dirty without touching membership
    fireEvent.click(screen.getByLabelText(/query\.run/, { exact: false }));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(mockCp.calls.length).toBeGreaterThan(0));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("line 7b — removing members states the COUNT, diffed from the baseline", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openGroup("Readers");
    fireEvent.click(screen.getByLabelText(/Alba/, { exact: false }));   // untick one
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(membersCall()).toBeTruthy());
    expect(confirm).toHaveBeenCalledTimes(1);
    const msg = confirm.mock.calls[0][0] as string;
    // THE ASSERTION: "1", from baseline minus payload. A count taken from the
    // payload would say 1 remaining, not 1 removed.
    expect(msg).toContain("remove 1 member from Readers");
    expect(msg).toContain("Alba");
  });

  it("line 7c — an ADMIN group names the consequence", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openGroup("Records Admins");
    fireEvent.click(screen.getByLabelText(/Alba/, { exact: false }));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(membersCall()).toBeTruthy());
    const msg = confirm.mock.calls[0][0] as string;
    expect(msg).toContain("groups.manage");
    expect(msg).toMatch(/lose the ability to manage roles, users and permissions/);
  });

  it("line 7d — removing YOURSELF requires typing the username", async () => {
    const prompt = vi.spyOn(window, "prompt").mockReturnValue("cassie");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openGroup("Records Admins");
    fireEvent.click(screen.getByLabelText(/Cassie/, { exact: false }));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(membersCall()).toBeTruthy());
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();       // prompt REPLACES confirm
    expect(prompt.mock.calls[0][0]).toContain("ONE OF THEM IS YOU");
  });

  it("line 7e — the WRONG username aborts the save entirely", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("not-my-name");
    await openGroup("Records Admins");
    fireEvent.click(screen.getByLabelText(/Cassie/, { exact: false }));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    // Nothing may be written — not the members PUT, not the permissions PUT.
    await new Promise((r) => setTimeout(r, 50));
    expect(mockCp.calls.filter((c) => c.path.includes("/groups/"))).toEqual([]);
  });

  it("β — cancelling the confirm writes nothing", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await openGroup("Readers");
    fireEvent.click(screen.getByLabelText(/Alba/, { exact: false }));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await new Promise((r) => setTimeout(r, 50));
    expect(membersCall()).toBeUndefined();
  });
});

describe("WP-UX5 γ — the standing banner", () => {
  it("line 8a — renders while there is ONE administrator", () => {
    render(<AdminFloorBanner adminCount={1} />);
    expect(screen.getByTestId("standing-banner")).toBeTruthy();
    expect(screen.getByText(/one administrator/i)).toBeTruthy();
    // Actionable, not an error.
    expect(screen.getByText(/Add a second administrator/i)).toBeTruthy();
  });

  it("line 8b — disappears at TWO", () => {
    const { container } = render(<AdminFloorBanner adminCount={2} />);
    expect(container.firstChild).toBeNull();
  });

  it("line 8c — CANNOT BE DISMISSED: no close control of any kind", () => {
    const { container } = render(<AdminFloorBanner adminCount={1} />);
    expect(container.querySelectorAll("button")).toHaveLength(0);
    for (const label of [/dismiss/i, /close/i, /hide/i, /got it/i, /×/]) {
      expect(screen.queryByText(label)).toBeNull();
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it("line 8d — renders NOTHING when the count is absent (not entitled to know)", () => {
    // The API omits admin_count for callers without groups.manage, so the
    // banner must treat undefined as "no field", never as zero.
    const { container } = render(<AdminFloorBanner adminCount={undefined} />);
    expect(container.firstChild).toBeNull();
  });

  it("γ — zero administrators reads differently, and still cannot be dismissed", () => {
    const { container } = render(<AdminFloorBanner adminCount={0} />);
    expect(screen.getByText(/No account can administer/i)).toBeTruthy();
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("γ — it is a status, not an alert: it must not interrupt a screen reader", () => {
    render(<AdminFloorBanner adminCount={1} />);
    expect(screen.getByTestId("standing-banner").getAttribute("role")).toBe("status");
  });
});

/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Groups, the save path.
 *
 * GRP-09: known refusals are translated into what to do here; unknown ones
 *         are shown verbatim.
 * GRP-14: when the second writer fails, the screen says the first one saved,
 *         and reloads so the form shows what is really saved.
 * GRP-15: a dirty form previews who the save reaches and what they gain/lose.
 * GRP-19: switching groups clears a stale "Saved" line.
 * GRP-20: creating a group asks before discarding unsaved edits.
 * GRP-21: a successful save re-reads the session (admin_count).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";
import { ApiError } from "@/lib/api/controlPlane";

const G_A = "11111111-1111-1111-1111-111111111111";
const G_B = "22222222-2222-2222-2222-222222222222";
const CASSIE = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ALBA = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  // path suffix -> error to throw on a write there
  fail: {} as Record<string, unknown>,
  groupLoads: 0,
  refresh: vi.fn(async () => {})
}));

const SIGNED_IN = {
  me: { id: CASSIE, username: "cassie", permissions: ["groups.manage"] },
  status: "authenticated" as const,
  permissions: new Set(["groups.manage"]),
  hasPerm: () => true,
  refresh: () => state.refresh()
};
vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => SIGNED_IN,
  useOptionalAuth: () => SIGNED_IN
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...actual,
    cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method) {
        const hit = Object.keys(state.fail).find((suffix) => path.endsWith(suffix));
        if (hit) throw state.fail[hit];
        state.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
        return { id: "33333333-3333-3333-3333-333333333333", status: "ok" };
      }
      if (path === "/api/groups") {
        state.groupLoads += 1;
        return {
          groups: [
            { id: G_A, name: "Alpha", description: null, is_system: false, member_count: 1,
              permissions: ["query.run"], levels: [], agent_members: [] },
            { id: G_B, name: "Bravo", description: null, is_system: false, member_count: 0,
              permissions: [], levels: [], agent_members: [] }
          ],
          permission_catalog: [
            { slug: "query.run", description: "Submit queries", admin_only: false },
            { slug: "documents.purge", description: "Purge a document", admin_only: false }
          ]
        };
      }
      if (path === "/api/users") {
        return {
          users: [
            { id: CASSIE, username: "cassie", display_name: "Cassie", is_active: true, groups: ["Alpha"] },
            { id: ALBA, username: "alba", display_name: "Alba", is_active: true, groups: [] }
          ]
        };
      }
      if (path === "/api/classifications") {
        // WP-AC3b: changed on purpose — the lowest level is now the fixed floor
        // chip, so the ladder needs one below Protected B.
        return { classifications: [
          { rank: 0, code: "U", display_label: "Unclassified", description: null },
          { rank: 2, code: "PB", display_label: "Protected B", description: null }
        ] };
      }
      if (path === "/api/agents") return { agents: [] };
      return {};
    })
  };
});

const groupList = () => within(screen.getByTestId("group-list"));
const save = () => fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
const box = (text: RegExp) => screen.getByLabelText(text) as HTMLInputElement;
const writesTo = (suffix: string) => state.calls.filter((c) => c.path.endsWith(suffix));

async function open() {
  render(<GroupsScreen />);
  await waitFor(() => expect(groupList().getByText("Alpha")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("query.run")).toBeTruthy());
  await waitFor(() => expect(screen.getByLabelText(/Alba/)).toBeTruthy());
}

beforeEach(() => {
  state.calls = [];
  state.fail = {};
  state.groupLoads = 0;
  vi.restoreAllMocks();
  state.refresh = vi.fn(async () => {});
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("GRP-09 — refusals say what to do", () => {
  it("translates the administrator-floor refusal", async () => {
    state.fail["/members"] = new ApiError(409,
      "This would leave the appliance without a second administrator. " +
      "Add another account with groups.manage first, then make this change.");
    await open();
    fireEvent.click(box(/Alba/)); // any members write; the refusal is the fixture's
    save();
    await waitFor(() => expect(screen.getByText(/Add the new administrator to Administrators/)).toBeTruthy());
    expect(screen.queryByText(/account with groups\.manage/)).toBeNull();
    // GRP-14's other edge: the unchanged permission set was re-sent, but that
    // is not a save worth claiming.
    expect(screen.queryByText(/Permissions saved/)).toBeNull();
  });

  it("translates the admin-only refusal, naming the slug", async () => {
    state.fail["/permissions"] = new ApiError(409, "admin-only slugs not grantable to this group: ['audit.view']");
    await open();
    fireEvent.click(box(/documents\.purge/));
    save();
    await waitFor(() => expect(screen.getByText(/Only the Administrators role can hold: audit\.view/)).toBeTruthy());
  });

  it("POSITIVE CONTROL: an unknown refusal is shown verbatim", async () => {
    state.fail["/permissions"] = new ApiError(422, "unknown slugs: ['zzz']");
    await open();
    fireEvent.click(box(/documents\.purge/));
    save();
    await waitFor(() => expect(screen.getByText("unknown slugs: ['zzz']")).toBeTruthy());
  });
});

describe("GRP-14 — a part-failed save says what DID save", () => {
  it("names the saved writer, the failure, and reloads", async () => {
    state.fail["/members"] = new ApiError(422, "unknown user id in list");
    await open();
    const loadsBefore = state.groupLoads;
    fireEvent.click(box(/documents\.purge/));
    fireEvent.click(box(/Alba/));
    save();
    await waitFor(() =>
      expect(screen.getByText(/Permissions saved for "Alpha"\. Not saved: unknown user id in list/)).toBeTruthy()
    );
    expect(writesTo("/permissions")).toHaveLength(1);
    expect(state.groupLoads).toBeGreaterThan(loadsBefore);
  });

  it("POSITIVE CONTROL: when nothing saved, it keeps the edits and does not claim a save", async () => {
    state.fail["/permissions"] = new ApiError(422, "unknown slugs: ['zzz']");
    await open();
    fireEvent.click(box(/documents\.purge/));
    save();
    await waitFor(() => expect(screen.getByText("unknown slugs: ['zzz']")).toBeTruthy());
    expect(screen.queryByText(/saved for "Alpha"/)).toBeNull();
    expect(box(/documents\.purge/).checked).toBe(true);
  });
});

describe("GRP-15 — preview who a save reaches", () => {
  it("POSITIVE CONTROL: a clean form shows no preview", async () => {
    await open();
    expect(screen.queryByTestId("save-preview")).toBeNull();
  });

  it("names gains, joiners and the clearance change", async () => {
    await open();
    fireEvent.click(box(/documents\.purge/));
    fireEvent.click(box(/Alba/));
    fireEvent.click(box(/^Protected B$/)); // WP-AC3b: changed on purpose — a level chip, not a select
    const preview = screen.getByTestId("save-preview").textContent ?? "";
    expect(preview).toContain("1 person in this role will gain: Purge a document.");
    expect(preview).toContain("Joining (1): Alba");
    expect(preview).toContain("none → Protected B");
    expect(screen.queryByText(/permission cache/)).toBeNull();
  });

  it("names losses and leavers", async () => {
    await open();
    fireEvent.click(box(/query\.run/));
    fireEvent.click(box(/Cassie/));
    const preview = screen.getByTestId("save-preview").textContent ?? "";
    expect(preview).toContain("will lose: Submit queries.");
    expect(preview).toContain("Leaving (1): Cassie");
  });
});

describe("GRP-19 / GRP-20 / GRP-21", () => {
  it("GRP-21 + GRP-19: a save refreshes the session; switching groups clears the Saved line", async () => {
    await open();
    fireEvent.click(box(/documents\.purge/));
    save();
    await waitFor(() => expect(screen.getByText(/^Saved "Alpha"/)).toBeTruthy());
    expect(state.refresh).toHaveBeenCalled();
    fireEvent.click(groupList().getByText("Bravo"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Bravo" })).toBeTruthy());
    expect(screen.queryByText(/^Saved "Alpha"/)).toBeNull();
  });

  it("GRP-20: creating a group with unsaved edits asks first; declining creates nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open();
    fireEvent.click(box(/documents\.purge/));
    fireEvent.change(screen.getByLabelText("New role name"), { target: { value: "Charlie" } });
    fireEvent.click(screen.getByRole("button", { name: "+ New role" }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(state.calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(box(/documents\.purge/).checked).toBe(true);
  });

  it("GRP-20 POSITIVE CONTROL: with nothing unsaved, create just creates", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open();
    fireEvent.change(screen.getByLabelText("New role name"), { target: { value: "Charlie" } });
    fireEvent.click(screen.getByRole("button", { name: "+ New role" }));
    await waitFor(() => expect(state.calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect(confirm).not.toHaveBeenCalled();
  });
});

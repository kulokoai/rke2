/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Groups, members.
 *
 * GRP-06: who IS in the group is its own list, separate from "Add members";
 *         both drive the same `memberIds` set and the same members PUT.
 * GRP-10: a deactivated member is listed (marked, removable), counted as
 *         deactivated, and never offered for adding.
 * GRP-16: All Users is counted from the accounts, not from membership rows
 *         that SQL fixtures never wrote.
 *
 * Positive control first in each block: the ordinary add/remove must reach the
 * payload, or the "not offered / not listed" assertions prove nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const G_PLAIN = "11111111-1111-1111-1111-111111111111";
const G_ALL = "22222222-2222-2222-2222-222222222222";
const CASSIE = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ALBA = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const GONE = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const FIXTURE = "dddddddd-dddd-dddd-dddd-dddddddddddd";

const mockCp = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }> }));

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
          { id: G_ALL, name: "All Users", description: null, is_system: true,
            // membership rows: three of the four accounts — FIXTURE was inserted by SQL
            member_count: 3, permissions: [], levels: [], agent_members: [] },
          { id: G_PLAIN, name: "Major Crime", description: null, is_system: false,
            member_count: 2, permissions: ["query.run"], levels: [], agent_members: [] }
        ],
        permission_catalog: [{ slug: "query.run", description: "Submit queries", admin_only: false }]
      };
    }
    if (path === "/api/users") {
      return {
        users: [
          { id: CASSIE, username: "cassie", display_name: "Cassie", is_active: true,
            groups: ["All Users", "Major Crime"], clearance: { code: "PB", rank: 2, display_label: "Protected B" } },
          { id: ALBA, username: "alba", display_name: "Alba", is_active: true, groups: ["All Users"] },
          { id: GONE, username: "gone", display_name: "Gone Officer", is_active: false,
            groups: ["All Users", "Major Crime"] },
          { id: FIXTURE, username: "fixture", display_name: "Fixture", is_active: true, groups: [] }
        ]
      };
    }
    if (path === "/api/classifications") return { classifications: [] };
    if (path === "/api/agents") return { agents: [] };
    return {};
  })
}));

const membersList = () => within(screen.getByTestId("group-members"));
const addList = () => within(screen.getByTestId("group-add-members"));
const membersCall = () => mockCp.calls.find((c) => c.path.endsWith("/members"));
const save = () => fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

async function openMajorCrime() {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText("Major Crime")).toBeTruthy());
  fireEvent.click(within(screen.getByTestId("group-list")).getByText("Major Crime"));
  await waitFor(() => expect(screen.getByTestId("group-members")).toBeTruthy());
}

beforeEach(() => {
  mockCp.calls = [];
  vi.restoreAllMocks();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("GRP-06 — members are a list of their own", () => {
  it("POSITIVE CONTROL: adding from 'Add members' reaches the members PUT", async () => {
    await openMajorCrime();
    fireEvent.click(addList().getByLabelText(/Alba/));
    // it moves to the members list, marked as pending
    const row = membersList().getByLabelText(/Alba/).closest("label") as HTMLElement;
    expect(row.textContent).toContain("adding");
    save();
    await waitFor(() => expect(membersCall()).toBeTruthy());
    const { user_ids } = membersCall()!.body as { user_ids: string[] };
    expect(user_ids.sort()).toEqual([CASSIE, ALBA, GONE].sort());
  });

  it("lists members apart from non-members, with their effective clearance", async () => {
    await openMajorCrime();
    expect(membersList().getByLabelText(/Cassie/)).toBeTruthy();
    expect(membersList().queryByLabelText(/Alba/)).toBeNull();
    expect(addList().getByLabelText(/Alba/)).toBeTruthy();
    expect(addList().queryByLabelText(/Cassie/)).toBeNull();
    const cassie = membersList().getByLabelText(/Cassie/).closest("label") as HTMLElement;
    expect(cassie.textContent).toContain("Protected B");
  });

  it("a pending removal stays visible, marked, and leaves the payload", async () => {
    await openMajorCrime();
    fireEvent.click(membersList().getByLabelText(/Cassie/));
    const row = membersList().getByLabelText(/Cassie/).closest("label") as HTMLElement;
    expect(row.textContent).toContain("removing");
    save();
    await waitFor(() => expect(membersCall()).toBeTruthy());
    const { user_ids } = membersCall()!.body as { user_ids: string[] };
    expect(user_ids).toEqual([GONE]);
  });
});

describe("GRP-10 — deactivated members are visible", () => {
  it("lists a deactivated member, marked, and counts it apart", async () => {
    await openMajorCrime();
    const row = membersList().getByLabelText(/Gone Officer/).closest("label") as HTMLElement;
    expect(row.textContent).toContain("deactivated");
    expect(screen.getByText("(1 active · 1 deactivated)")).toBeTruthy();
  });

  it("a deactivated member can be removed", async () => {
    await openMajorCrime();
    fireEvent.click(membersList().getByLabelText(/Gone Officer/));
    save();
    await waitFor(() => expect(membersCall()).toBeTruthy());
    const { user_ids } = membersCall()!.body as { user_ids: string[] };
    expect(user_ids).toEqual([CASSIE]);
  });

  it("is never offered for adding — only active non-members are", async () => {
    await openMajorCrime();
    // positive control: an active non-member IS offered
    expect(addList().getByLabelText(/Fixture/)).toBeTruthy();
    expect(addList().queryByLabelText(/Gone Officer/)).toBeNull();
  });
});

describe("GRP-16 — All Users counts accounts", () => {
  it("counts every account, not the membership rows", async () => {
    render(<GroupsScreen />);
    await waitFor(() => expect(screen.getByTestId("group-list")).toBeTruthy());
    // All Users is first (system groups sort first) and selected by default.
    await waitFor(() => expect(screen.getByTestId("all-users-grants-nothing")).toBeTruthy());
    const card = within(screen.getByTestId("group-list")).getByText("All Users").closest("button") as HTMLElement;
    // 4 accounts, one deactivated — the rows said 3
    expect(card.textContent).toContain("3 members · 1 deactivated");
    // positive control: an ordinary group still counts its own members
    const plain = within(screen.getByTestId("group-list")).getByText("Major Crime").closest("button") as HTMLElement;
    expect(plain.textContent).toContain("1 member · 1 deactivated");
  });
});

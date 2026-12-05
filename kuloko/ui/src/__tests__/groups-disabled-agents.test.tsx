/**
 * WP-UX4 (UX4-δ) — disabled agents are hidden from the picker, but a disabled
 * agent that is ALREADY A MEMBER is never hidden.
 *
 * Hand-check F6 asked only for the filter. The filter alone is dangerous.
 *
 * `PUT /api/groups/{id}/members` has WHOLE-SET semantics for agents (WP-A1):
 * populate `agent_ids` and the group's agent membership becomes exactly that
 * list. `GroupsScreen` sends it whenever the agent set changed. So if hiding a
 * disabled member ever dropped it from `agentMemberIds`, the next save that
 * touched ANY agent would evict it, report success, and leave no trace — the
 * exact defect WP-A1 was written to fix (`checkpoint-desk` silently removed
 * from Administrators, WP-Agent_Coverage_Probe.md 4b), reintroduced through
 * the UI instead of the API.
 *
 * Test 3 is the trap made executable: it makes a REAL agent change, so
 * `agent_ids` is genuinely sent as a whole set, and asserts the hidden-class
 * member is still in it. A test that saved without touching agents would pass
 * for the wrong reason — `agent_ids` would simply be absent.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const GROUP_ID = "11111111-1111-1111-1111-111111111111";
const AG_OFF_MEMBER = "33333333-3333-3333-3333-333333333333";  // disabled, IS a member
const AG_OFF_STRANGER = "44444444-4444-4444-4444-444444444444"; // disabled, NOT a member
const AG_ON = "55555555-5555-5555-5555-555555555555";           // enabled, not a member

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
          {
            id: GROUP_ID,
            name: "Records Officers",
            description: null,
            is_system: false,
            member_count: 0,
            permissions: ["query.run"],
            levels: [],
            // the trap condition: a DISABLED agent that is already a member
            agent_members: [{ id: AG_OFF_MEMBER, name: "retired-desk" }],
            compartments: []
          }
        ],
        permission_catalog: [
          { slug: "query.run", description: "Submit queries", admin_only: false }
        ]
      };
    }
    if (path === "/api/users") return { users: [] };
    if (path === "/api/classifications") return { classifications: [] };
    if (path === "/api/agents") {
      return {
        agents: [
          { id: AG_OFF_MEMBER, name: "retired-desk", enabled: false },
          { id: AG_OFF_STRANGER, name: "retired-stranger", enabled: false },
          { id: AG_ON, name: "live-desk", enabled: true }
        ]
      };
    }
    return {};
  })
}));

async function renderScreen() {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText("Records Officers")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("live-desk")).toBeTruthy());
}

function membersCall() {
  return mockCp.calls.find((c) => c.path.endsWith("/members"));
}

describe("WP-UX4 δ — disabled agents", () => {
  beforeEach(() => {
    mockCp.calls = [];
  });

  it("line 6 — a disabled agent that is NOT a member does not appear", async () => {
    await renderScreen();
    expect(screen.queryByText("retired-stranger")).toBeNull();
    // positive control for the same list: the enabled one IS offered, so the
    // absence above is a filter and not an empty picker.
    expect(screen.getByText("live-desk")).toBeTruthy();
  });

  it("line 5a — a disabled agent that IS a member is rendered, checked, and marked", async () => {
    await renderScreen();
    const label = screen.getByText("retired-desk").closest("label");
    expect(label).toBeTruthy();
    const box = label!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(box.checked).toBe(true);
    // marked, so an administrator knows why a retired agent is on the list
    expect(label!.textContent).toContain("disabled");
  });

  it("line 5b — THE TRAP: it survives a save that changes a DIFFERENT agent", async () => {
    await renderScreen();
    // A real agent change, so agent_ids is genuinely sent as a whole set.
    fireEvent.click(screen.getByText("live-desk").closest("label")!
      .querySelector('input[type="checkbox"]')!);
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(membersCall()).toBeTruthy());

    const body = membersCall()!.body as { agent_ids?: string[] };
    // The field must actually be present, or this proves nothing.
    expect(Array.isArray(body.agent_ids)).toBe(true);
    expect(body.agent_ids).toContain(AG_ON);
    // THE ASSERTION: the disabled member is still in the whole set. If δ's
    // filtering ever reached agentMemberIds instead of only the rendered
    // roster, this is the line that goes red.
    expect(body.agent_ids).toContain(AG_OFF_MEMBER);
    // and the hidden non-member was never silently added
    expect(body.agent_ids).not.toContain(AG_OFF_STRANGER);
  });

  it("line 5c — a users-only save still omits agent_ids entirely (WP-A1 α holds)", async () => {
    await renderScreen();
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(membersCall()).toBeTruthy());
    // δ must not have made the agent set look changed just by filtering the
    // roster — that would send a whole set on every save.
    expect("agent_ids" in (membersCall()!.body as Record<string, unknown>)).toBe(false);
  });
});

/**
 * WP-A1 (A1-α) pin — GroupsScreen must NOT send `agent_ids` unless the agent
 * set actually changed.
 *
 * `PUT /api/groups/{id}/members` has whole-set semantics for agents: a request
 * that populates `agent_ids` replaces the group's entire agent membership. This
 * screen used to send the field on every save, so an administrator editing only
 * a group's USERS silently evicted every agent the group held — and it happened
 * for real, removing `checkpoint-desk` from Administrators
 * (docs/WP-Agent_Coverage_Probe.md finding 4b).
 *
 * The server side was already correct: an ABSENT `agent_ids` means "leave agents
 * alone" (the D8 absent-field idiom, groups.py:221, same shape as
 * models.py:209). These tests pin the client half that lets it apply.
 *
 * If someone reintroduces the unconditional `agent_ids`, test 1 fails.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const GROUP_ID = "11111111-1111-1111-1111-111111111111";
const USER_ID = "22222222-2222-2222-2222-222222222222";
const AGENT_ID = "33333333-3333-3333-3333-333333333333";

const mockCp = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }> }));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method) {
      mockCp.calls.push({
        path,
        body: init.body ? JSON.parse(init.body) : undefined
      });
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
            member_count: 1,
            permissions: ["query.run"],
            levels: [],
            // the group already holds one agent — the row that used to vanish
            agent_members: [{ id: AGENT_ID, name: "checkpoint-desk" }]
          }
        ]
      };
    }
    if (path === "/api/users") {
      return {
        users: [
          {
            id: USER_ID,
            username: "cassie",
            display_name: "Cassie",
            is_active: true,
            groups: ["Records Officers"]
          },
          {
            id: "44444444-4444-4444-4444-444444444444",
            username: "alba",
            display_name: "Alba",
            is_active: true,
            groups: []
          }
        ]
      };
    }
    if (path === "/api/classifications") return { classifications: [] };
    if (path === "/api/agents") {
      return { agents: [{ id: AGENT_ID, name: "checkpoint-desk", enabled: true }] };
    }
    return {};
  })
}));

async function renderAndSave(mutate?: () => void) {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText("Records Officers")).toBeTruthy());
  // the agent editor renders once the roster loads
  await waitFor(() => expect(screen.getByText("checkpoint-desk")).toBeTruthy());
  mutate?.();
  fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
  await waitFor(() => expect(membersCall()).toBeTruthy());
}

function membersCall() {
  return mockCp.calls.find((c) => c.path.endsWith("/members"));
}

describe("WP-A1 α — GroupsScreen agent_ids is sent only when it changed", () => {
  beforeEach(() => {
    mockCp.calls = [];
  });

  it("OMITS agent_ids on a save that changes only users", async () => {
    await renderAndSave(() => {
      // tick Alba: a pure user-membership edit
      fireEvent.click(screen.getByLabelText("Alba", { exact: false }));
    });
    const body = membersCall()!.body as Record<string, unknown>;
    expect("user_ids" in body).toBe(true);
    // THE ASSERTION: the field must be absent, not empty. `agent_ids: []`
    // would empty the group's agent list — the very eviction 4b describes.
    expect("agent_ids" in body).toBe(false);
  });

  it("omits agent_ids when nothing is touched at all", async () => {
    await renderAndSave();
    expect("agent_ids" in (membersCall()!.body as Record<string, unknown>)).toBe(false);
  });

  it("DOES send agent_ids when the agent set is edited", async () => {
    await renderAndSave(() => {
      // untick the agent: an explicit agent-membership change
      fireEvent.click(screen.getByLabelText("checkpoint-desk", { exact: false }));
    });
    const body = membersCall()!.body as Record<string, unknown>;
    expect("agent_ids" in body).toBe(true);
    expect(body.agent_ids).toEqual([]);
  });
});

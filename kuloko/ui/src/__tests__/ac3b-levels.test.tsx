/**
 * WP-AC3b — level chips on the role screen, hide unused levels (Q-26).
 *
 * 1. The role's levels are a SET: the chips save exactly the ticked codes
 *    (B without A is valid), only when the set changed, never the lowest.
 * 2. No warning when a level is skipped (Tery, 2026-11-04: "Skipping a level
 *    is not suspicious. Remove this warning.").
 * 3. Hide calls PUT /api/classifications/{code}/hidden and shows the server's
 *    409 sentence as is; the lowest level has no Hide.
 * 4. A hidden level is absent from the role chips (and drawn, as "hidden",
 *    only in the rename panel), and absent from the upload picker.
 * 5. visibleLevels is the one filter.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { visibleLevels } from "@/lib/levels";

const G_ID = "11111111-1111-1111-1111-111111111111";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  hidden: new Set<string>(),
  groupLevels: [] as Array<{ code: string; rank: number; display_label: string }>,
  hideRefusal: null as string | null
}));

const LADDER = [
  { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified", description: null },
  { rank: 1, code: "PROTECTED_A", display_label: "Protected A", description: null },
  { rank: 2, code: "PROTECTED_B", display_label: "Protected B", description: null },
  { rank: 3, code: "PROTECTED_C", display_label: "Protected C", description: null }
];

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({
    me: null,
    hasPerm: (p: string) => ["source.view", "source.upload", "groups.manage"].includes(p),
    refresh: vi.fn()
  }),
  useOptionalAuth: () => null
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  const ladder = () =>
    LADDER.map((r) => ({ ...r, hidden: state.hidden.has(r.code) }));
  return {
    ...actual,
    getClassifications: async () => ({
      classifications: ladder(),
      levels: ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B", "PROTECTED_C"],
      default_code: "PROTECTED_C",
      can_downgrade: true
    }),
    getCompartments: async () => ({ compartments: [] }),
    cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method) {
        state.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
        if (path.endsWith("/hidden") && state.hideRefusal) {
          throw new actual.ApiError(409, state.hideRefusal);
        }
        return { status: "ok" };
      }
      if (path === "/api/groups") {
        return {
          groups: [
            { id: G_ID, name: "Payroll", description: null, is_system: false, member_count: 0,
              permissions: [], levels: state.groupLevels, agent_members: [] }
          ],
          permission_catalog: []
        };
      }
      if (path === "/api/users") {
        return { users: [{ id: "u1", username: "alba", display_name: "Alba", is_active: true, groups: [] }] };
      }
      if (path === "/api/classifications") return { classifications: ladder() };
      if (path === "/api/agents") return { agents: [] };
      if (path.startsWith("/api/documents?")) return { documents: [], total: 0 };
      if (path.startsWith("/api/ingestion/events?")) return { events: [] };
      if (path.startsWith("/api/faces/queue")) return { pending: 0, failed: 0, recent_failures: [] };
      return {};
    })
  };
});

import { GroupsScreen } from "@/components/admin/GroupsScreen";
import { IngestPanel } from "@/components/upload/IngestPanel";

beforeEach(() => {
  state.calls = [];
  state.hidden = new Set();
  state.groupLevels = [];
  state.hideRefusal = null;
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const chips = () => screen.getByRole("group", { name: "Clearance granted to members" });
const chip = (label: string) => within(chips()).getByLabelText(label) as HTMLInputElement;
const levelsCall = () => state.calls.find((c) => c.path.endsWith("/levels"));

async function openGroups() {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(chips()).getByLabelText("Protected B")).toBeTruthy());
}

describe("role level chips (a set, not a ladder)", () => {
  it("saves exactly the ticked set — B without A — and never the lowest level", async () => {
    await openGroups();
    expect(chip("Unclassified").checked).toBe(true);
    expect(chip("Unclassified").disabled).toBe(true);
    fireEvent.click(chip("Protected B"));
    expect(chip("Protected A").checked).toBe(false); // ticking B does not tick A
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(levelsCall()).toBeTruthy());
    expect(levelsCall()).toEqual({
      path: `/api/groups/${G_ID}/levels`,
      method: "PUT",
      body: { codes: ["PROTECTED_B"] }
    });
  });

  it("shows no warning when a level is skipped (Tery, 2026-11-04)", async () => {
    await openGroups();
    fireEvent.click(chip("Protected C"));
    // positive control: the edit registered (the preview names the change)
    expect(screen.getByTestId("save-preview").textContent).toContain("none → Protected C");
    const page = document.body.textContent ?? "";
    expect(page).not.toMatch(/intended\?/i);
    expect(page).not.toMatch(/but not Protected/i);
    expect(page).not.toMatch(/skip/i);
  });

  it("sends the levels PUT only when the set changed", async () => {
    state.groupLevels = [{ code: "PROTECTED_B", rank: 2, display_label: "Protected B" }];
    await openGroups();
    expect(chip("Protected B").checked).toBe(true);
    // tick and untick: back to the saved set — nothing to write for levels
    fireEvent.click(chip("Protected A"));
    fireEvent.click(chip("Protected A"));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(state.calls.some((c) => c.path.endsWith("/members"))).toBe(true));
    expect(levelsCall()).toBeUndefined();
    // positive control: a real change does write, with the full new set
    fireEvent.click(chip("Protected A"));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(levelsCall()).toBeTruthy());
    expect(levelsCall()!.body).toEqual({ codes: ["PROTECTED_A", "PROTECTED_B"] });
  });

  it("the member-add confirm lists every granted level", async () => {
    state.groupLevels = [
      { code: "PROTECTED_A", rank: 1, display_label: "Protected A" },
      { code: "PROTECTED_C", rank: 3, display_label: "Protected C" }
    ];
    await openGroups();
    // the header names the set too
    expect(screen.getByText(/grants Protected A, Protected C clearance/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Alba/));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    const msg = vi.mocked(window.confirm).mock.calls[0][0] as string;
    expect(msg).toMatch(/This role grants Protected A, Protected C clearance/);
    expect(msg).toMatch(/those levels/);
  });
});

describe("hide unused levels (Q-26)", () => {
  async function openRenamePanel() {
    await openGroups();
    fireEvent.click(screen.getByRole("button", { name: "Rename classification levels" }));
    return screen.getByRole("form", { name: "Rename classification levels" });
  }

  it("Hide calls the endpoint; the lowest level has no Hide", async () => {
    const form = await openRenamePanel();
    expect(within(form).queryByRole("button", { name: "Hide Unclassified" })).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Hide Protected C" }));
    await waitFor(() => expect(state.calls.some((c) => c.path.endsWith("/hidden"))).toBe(true));
    expect(state.calls.find((c) => c.path.endsWith("/hidden"))).toEqual({
      path: "/api/classifications/PROTECTED_C/hidden",
      method: "PUT",
      body: { hidden: true }
    });
  });

  it("shows the server's 409 sentence as is, on that level's row", async () => {
    const sentence = "This level is in use (2 documents, 1 roles), so it can't be hidden.";
    state.hideRefusal = sentence;
    const form = await openRenamePanel();
    fireEvent.click(within(form).getByRole("button", { name: "Hide Protected B" }));
    const alert = await screen.findByTestId("level-hide-error");
    expect(alert.textContent).toBe(sentence);
    expect(within(screen.getByTestId("level-row-PROTECTED_B")).getByTestId("level-hide-error")).toBe(alert);
  });

  it("a hidden level is absent from the role chips, and shown (with Unhide) only in the rename panel", async () => {
    state.hidden = new Set(["PROTECTED_A"]);
    const form = await openRenamePanel();
    // positive control: the visible levels are chips
    expect(chip("Protected B")).toBeTruthy();
    expect(within(chips()).queryByLabelText("Protected A")).toBeNull();
    const row = within(form).getByTestId("level-row-PROTECTED_A");
    expect(within(row).getByText("hidden")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Unhide Protected A" }));
    await waitFor(() =>
      expect(state.calls.find((c) => c.path.endsWith("/hidden"))?.body).toEqual({ hidden: false })
    );
  });
});

describe("a hidden level leaves the upload picker", () => {
  it("is absent from the upload classification select", async () => {
    state.hidden = new Set(["PROTECTED_A"]);
    render(<IngestPanel />);
    await act(async () => {});
    const select = (await screen.findByLabelText("Classification:")) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(0));
    const codes = Array.from(select.options).map((o) => o.value);
    // positive control: the visible levels are offered
    expect(codes).toContain("PROTECTED_B");
    expect(codes).not.toContain("PROTECTED_A");
  });
});

describe("visibleLevels", () => {
  it("leaves out hidden levels and keeps the order", () => {
    const rungs = [
      { code: "U", hidden: false },
      { code: "PA", hidden: true },
      { code: "PB" },
      { code: "PC", hidden: false }
    ];
    expect(visibleLevels(rungs).map((r) => r.code)).toEqual(["U", "PB", "PC"]);
    expect(visibleLevels(null)).toEqual([]);
  });
});

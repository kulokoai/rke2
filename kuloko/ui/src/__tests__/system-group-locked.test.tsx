/**
 * WP-UX2.1a-1 (α′) — a system group refuses honestly PER WRITER.
 *
 * ┌─ SUPERSESSION NOTE (the C6.1 convention) ──────────────────────────────────┐
 * │ Four assertions in this file were REWRITTEN at WP-UX2.1a-1. They were      │
 * │ correct about `3100f75`'s code and WRONG about the appliance.              │
 * │                                                                            │
 * │ `3100f75` disabled Save on every system group and made `saveChanges()`     │
 * │ bail on `locked`. This file asserted that — "disables Save … NO enabled    │
 * │ Save on this path", "writes NOTHING". Hand check F1 found the cost: the     │
 * │ server PERMITS a populated `PUT /members` against `Administrators` and      │
 * │ calls it "the intended admin-management path … as designed"                │
 * │ (`groups.py:180-182`). Blocking it removed a real capability, and the       │
 * │ tester said so — "There has to be a 'Save' button here otherwise how       │
 * │ would you change the permission for any users."                            │
 * │                                                                            │
 * │ `tests/wp4_rbac.py:221` did not catch it either: it sends                  │
 * │ `{"user_ids": []}` and asserts "emptying Administrators → 409". Nothing     │
 * │ ever tested a POPULATED members PUT against a system group, which is how    │
 * │ over-blocking passed 384 suite assertions and 12 checkpoints.              │
 * │                                                                            │
 * │ So the assertions below are inverted for MEMBERS and kept for PERMISSIONS  │
 * │ and CEILING. See docs/WP-UX2.1a-1_Assumptions_Confirmed.md §8.1 for the    │
 * │ measured per-writer matrix.                                                │
 * └────────────────────────────────────────────────────────────────────────────┘
 *
 * The rule this file now pins, matching `backend/kuloko_api/group_guards.py`:
 *
 *   writer                        Administrators   All Users
 *   PUT /permissions              REFUSED          REFUSED    reject_system_group
 *   PUT /levels (AC3a; was /ceiling) REFUSED          REFUSED    reject_system_group
 *   PUT /members  (user_ids)      PERMITTED        REFUSED    reject_everyone_group
 *   PUT /members  (agent_ids)     REFUSED          REFUSED    reject_system_group
 *
 * POSITIVE CONTROL FIRST: test 1 proves a NON-system group is still fully
 * editable and still saves all three writers. Without it, every "disabled"
 * assertion below could pass because the screen was broken outright.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const ORDINARY_ID = "11111111-1111-1111-1111-111111111111";
const ALLUSERS_ID = "22222222-2222-2222-2222-222222222222";
const ADMINS_ID = "33333333-3333-3333-3333-333333333333";
const USER_ID = "44444444-4444-4444-4444-444444444444";
const OTHER_USER_ID = "55555555-5555-5555-5555-555555555555";
const AGENT_ID = "66666666-6666-6666-6666-666666666666";

const mockCp = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method) {
      mockCp.calls.push({
        path,
        method: init.method,
        body: init.body ? JSON.parse(init.body) : undefined
      });
      return { status: "ok" };
    }
    if (path === "/api/groups") {
      return {
        groups: [
          {
            id: ORDINARY_ID, name: "Records Officers", description: null,
            is_system: false, member_count: 1, permissions: ["query.run"],
            levels: [], agent_members: []
          },
          {
            id: ALLUSERS_ID, name: "All Users", description: "Every active account",
            is_system: true, member_count: 4, permissions: [],
            levels: [], agent_members: []
          },
          {
            id: ADMINS_ID, name: "Administrators", description: null,
            is_system: true, member_count: 2, permissions: ["query.run"],
            levels: [], agent_members: [{ id: AGENT_ID, name: "checkpoint-desk" }]
          }
        ],
        // WP-UX4 (UX4-α): the checklist is rendered from the API now, not from
        // a catalog hardcoded in the component, so a mock that serves no
        // catalog renders no permission rows. FIXTURE ONLY — not one assertion
        // in this file changed; these tests still pin exactly what UX2.1a-1
        // shipped (per-writer refusal, the disabled checklist and ceiling, and
        // the non-system positive control).
        permission_catalog: [
          { slug: "query.run", description: "Submit queries against active data sources", admin_only: false },
          { slug: "audit.view", description: "View and filter the audit log", admin_only: true }
        ]
      };
    }
    if (path === "/api/users") {
      return {
        users: [
          {
            id: USER_ID, username: "admin", display_name: "Admin",
            is_active: true, groups: ["Records Officers", "Administrators"]
          },
          {
            id: OTHER_USER_ID, username: "cassie", display_name: "Cassie",
            is_active: true, groups: ["Administrators"]
          }
        ]
      };
    }
    if (path === "/api/classifications") {
      return { classifications: [
        { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified" },
        { rank: 1, code: "PROTECTED_A", display_label: "Protected A" },
        { rank: 2, code: "PROTECTED_B", display_label: "Protected B" },
        { rank: 3, code: "PROTECTED_C", display_label: "Protected C" }
      ] };
    }
    if (path === "/api/agents") {
      return { agents: [{ id: AGENT_ID, name: "checkpoint-desk", enabled: true }] };
    }
    return {};
  })
}));

async function open(groupName: string) {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText("Records Officers")).toBeTruthy());
  if (groupName !== "Records Officers") {
    fireEvent.click(within(screen.getByTestId("group-list")).getByText(groupName));
    await waitFor(() => expect(screen.getByTestId("system-group-locked")).toBeTruthy());
  }
}

const saveButton = () => screen.getByRole("button", { name: /save changes/i });
// WP-AC3b: changed on purpose — the select became a fieldset of level chips;
// disabling the fieldset disables every chip.
const ceilingSelect = () => screen.getByLabelText("Clearance granted to members");
const levelChip = (label: string) =>
  within(screen.getByRole("group", { name: "Clearance granted to members" })).getByLabelText(label);
const queryRunBox = () =>
  screen.getByText("query.run").closest("label")!.querySelector("input")!;
// Members render through formatIdentity -> "Cassie (cassie)"; agents render
// as a bare name. Match on a substring of the label's own text.
const memberBox = (label: string) => {
  const el = screen
    .getAllByText((_t, node) => {
      if (node?.tagName !== "LABEL") return false;
      return (node.textContent ?? "").includes(label);
    })
    .at(-1)!;
  return el.querySelector("input")!;
};
const writes = () => mockCp.calls.filter((c) => c.method !== "GET");
const callTo = (suffix: string) => writes().find((c) => c.path.endsWith(suffix));

describe("WP-UX2.1a-1 α′ — system groups refuse per writer, not wholesale", () => {
  beforeEach(() => {
    mockCp.calls = [];
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  // ── POSITIVE CONTROL ─────────────────────────────────────────────────────
  it("POSITIVE CONTROL: a NON-system group is fully editable and saves every writer", async () => {
    await open("Records Officers");
    expect(screen.queryByTestId("system-group-locked")).toBeNull();
    expect(saveButton()).not.toBeDisabled();
    expect(ceilingSelect()).not.toBeDisabled();
    expect(queryRunBox()).not.toBeDisabled();

    // Move all three so all three writers must fire (acceptance line 4).
    fireEvent.click(queryRunBox());
    fireEvent.click(levelChip("Protected B")); // WP-AC3b: changed on purpose — a chip, not a select
    fireEvent.click(saveButton());

    await waitFor(() => expect(callTo("/permissions")).toBeTruthy());
    expect(callTo("/members")).toBeTruthy();
    // WP-AC3a: mechanism changed on purpose — PUT /ceiling is gone; the single
    // select writes the full ≤-set through PUT /levels (the migration's rule).
    // WP-AC3a (Tery 2026-11-04): choosing a level grants only that level.
    // WP-AC3b: exactly the ticked set — B without A, no lowest level sent.
    expect(callTo("/levels")?.body).toEqual({ codes: ["PROTECTED_B"] });
    expect(callTo("/ceiling")).toBeUndefined();
    await waitFor(() =>
      expect(screen.getByText(/^Saved "Records Officers"/)).toBeTruthy()
    );
  });

  // ── Administrators: members permitted, the other two refused ─────────────
  describe("Administrators", () => {
    it("states what IS and is NOT editable — not a blanket 'cannot be modified'", async () => {
      await open("Administrators");
      const note = screen.getByTestId("system-group-locked").textContent ?? "";
      expect(note).toContain("Fixed by seed");
      // The half F1 said was missing: membership is editable, and it says so.
      expect(note).toMatch(/Membership IS editable/i);
    });

    it("KEEPS an enabled Save — membership is legitimately editable (F1)", async () => {
      await open("Administrators");
      expect(saveButton()).not.toBeDisabled();
    });

    it("disables the permission checklist and the clearance ceiling", async () => {
      await open("Administrators");
      expect(queryRunBox()).toBeDisabled();
      expect(ceilingSelect()).toBeDisabled();
    });

    it("leaves the USER member checkboxes enabled", async () => {
      await open("Administrators");
      expect(memberBox("(cassie)")).not.toBeDisabled();
    });

    it("disables AGENT member checkboxes (WP-A1 δ refuses agent_ids)", async () => {
      await open("Administrators");
      expect(memberBox("checkpoint-desk")).toBeDisabled();
    });

    // ── THE CORE ASSERTION, on the REQUEST not the outcome (line 1) ────────
    it("sends ONLY the members payload — no permissions, no ceiling", async () => {
      await open("Administrators");
      fireEvent.click(memberBox("(cassie)")); // remove a member: a real edit
      fireEvent.click(saveButton());

      await waitFor(() => expect(callTo("/members")).toBeTruthy());
      expect(callTo("/permissions")).toBeUndefined();
      // WP-AC3a: mechanism changed on purpose — the level writer is PUT /levels.
      expect(callTo("/levels")).toBeUndefined();
      expect(callTo("/ceiling")).toBeUndefined();
      expect(writes()).toHaveLength(1);
    });

    it("never rides agent_ids on that members PUT", async () => {
      await open("Administrators");
      fireEvent.click(memberBox("(cassie)"));
      fireEvent.click(saveButton());
      await waitFor(() => expect(callTo("/members")).toBeTruthy());
      const body = callTo("/members")!.body as Record<string, unknown>;
      expect("user_ids" in body).toBe(true);
      expect("agent_ids" in body).toBe(false);
    });

    // ── Per-writer reporting (line 2) ──────────────────────────────────────
    it("reports PER WRITER — no blanket 'Saved …' covering a refused write", async () => {
      await open("Administrators");
      fireEvent.click(memberBox("(cassie)"));
      fireEvent.click(saveButton());

      await waitFor(() => expect(callTo("/members")).toBeTruthy());
      // The exact string F1 caught must not reappear.
      await waitFor(() =>
        expect(screen.queryByText(/^Saved "Administrators" — changes take effect immediately\./))
          .toBeNull()
      );
      const notice = await screen.findByText(/Members updated/i);
      expect(notice.textContent).toMatch(/Members updated for "Administrators"/i);
    });
  });

  // ── All Users: every writer refused, so no Save at all ───────────────────
  describe("All Users", () => {
    it("shows a visible reason naming the everyone-group rule", async () => {
      await open("All Users");
      const note = screen.getByTestId("system-group-locked").textContent ?? "";
      expect(note).toContain("Fixed by seed");
      expect(note).toMatch(/every account by construction/i);
    });

    it("disables Save — here nothing at all is writable", async () => {
      await open("All Users");
      expect(saveButton()).toBeDisabled();
    });

    it("disables the permission checklist and the clearance ceiling", async () => {
      await open("All Users");
      expect(queryRunBox()).toBeDisabled();
      expect(ceilingSelect()).toBeDisabled();
    });

    it("writes NOTHING and shows no success message when Save is clicked", async () => {
      await open("All Users");
      fireEvent.click(saveButton());
      await new Promise((r) => setTimeout(r, 0));
      expect(writes()).toEqual([]);
      expect(screen.queryByText(/^Saved "/)).toBeNull();
      expect(screen.queryByText(/updated for/i)).toBeNull();
    });
  });
});

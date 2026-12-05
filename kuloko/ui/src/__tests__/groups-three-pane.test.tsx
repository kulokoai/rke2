/**
 * WP-UX8 (β) — the Groups screen re-laid as the wireframe's three panes.
 *
 * Layout moved; the writers did not. What this pins is the NEW surface:
 *   - Select all / Clear all touch only what a single tick could touch —
 *     never adding an admin-only slug, never removing one the group holds;
 *   - neither bulk control exists on a system group;
 *   - the list and member filters are display-only: a member filtered out of
 *     view is still a member, and is still in the saved user_ids.
 *
 * Positive control first: a plain Select all → Save must write the grantable
 * set, or every "it did not add X" assertion below proves nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const OFFICERS = "11111111-1111-1111-1111-111111111111";
const ADMINS = "22222222-2222-2222-2222-222222222222";
const CASSIE = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ALBA = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

const CATALOG = [
  { slug: "query.run", description: "Submit queries", admin_only: false },
  { slug: "prompt.use", description: "Use prompts", admin_only: false },
  { slug: "source.view", description: "See sources", admin_only: false },
  { slug: "audit.view", description: "View the audit log", admin_only: true },
  { slug: "query.history.admin", description: "View any history", admin_only: true }
];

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
            id: OFFICERS,
            name: "Records Officers",
            description: null,
            is_system: false,
            member_count: 2,
            // audit.view is admin-only AND already held — the bulk controls
            // must leave it exactly as it is.
            permissions: ["query.run", "audit.view"],
            levels: [],
            agent_members: []
          },
          {
            id: ADMINS,
            name: "Administrators",
            description: null,
            is_system: true,
            member_count: 1,
            permissions: CATALOG.map((p) => p.slug),
            levels: [],
            agent_members: []
          }
        ],
        permission_catalog: CATALOG
      };
    }
    if (path === "/api/users") {
      return {
        users: [
          { id: CASSIE, username: "cassie", display_name: "Cassie", is_active: true, groups: ["Records Officers", "Administrators"] },
          { id: ALBA, username: "alba", display_name: "Alba", is_active: true, groups: ["Records Officers"] }
        ]
      };
    }
    if (path === "/api/classifications") return { classifications: [] };
    if (path === "/api/agents") return { agents: [] };
    return {};
  })
}));

const groupList = () => within(screen.getByTestId("group-list"));

async function renderScreen() {
  render(<GroupsScreen />);
  await waitFor(() => expect(groupList().getByText("Records Officers")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("query.run")).toBeTruthy());
}

function checkboxForSlug(slug: string): HTMLInputElement {
  const label = screen.getByText(slug).closest("label");
  if (!label) throw new Error(`no row rendered for ${slug}`);
  return within(label as HTMLElement).getByRole("checkbox") as HTMLInputElement;
}

const call = (suffix: string) => mockCp.calls.find((c) => c.path.endsWith(suffix));
const save = () => fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

describe("WP-UX8 three-pane Groups", () => {
  beforeEach(() => {
    mockCp.calls = [];
  });

  it("POSITIVE CONTROL: Select all then Save writes every grantable slug", async () => {
    await renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(checkboxForSlug("prompt.use").checked).toBe(true);
    expect(checkboxForSlug("source.view").checked).toBe(true);
    save();
    await waitFor(() => expect(call("/permissions")).toBeTruthy());
    const { slugs } = call("/permissions")!.body as { slugs: string[] };
    expect(slugs).toEqual(expect.arrayContaining(["query.run", "prompt.use", "source.view"]));
  });

  it("Select all never adds an admin-only slug", async () => {
    await renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    save();
    await waitFor(() => expect(call("/permissions")).toBeTruthy());
    const { slugs } = call("/permissions")!.body as { slugs: string[] };
    expect(slugs).not.toContain("query.history.admin");
  });

  it("Clear all removes grantable slugs but never an admin-only one the group holds", async () => {
    await renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(checkboxForSlug("query.run").checked).toBe(false);
    save();
    await waitFor(() => expect(call("/permissions")).toBeTruthy());
    const { slugs } = call("/permissions")!.body as { slugs: string[] };
    expect(slugs).toEqual(["audit.view"]);
  });

  it("offers no bulk controls on a system group", async () => {
    await renderScreen();
    expect(screen.getByRole("button", { name: "Select all" })).toBeTruthy();
    fireEvent.click(groupList().getByText("Administrators"));
    await waitFor(() => expect(screen.getByTestId("system-group-locked")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
  });

  it("files system groups under System and shows the selected group's name in the header", async () => {
    await renderScreen();
    const list = groupList();
    expect(list.getByText("System")).toBeTruthy();
    expect(list.getByText("Your roles")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Records Officers" })).toBeTruthy();
  });

  it("the group search filters the list only", async () => {
    await renderScreen();
    fireEvent.change(screen.getByLabelText("Search roles"), { target: { value: "admin" } });
    expect(groupList().queryByText("Records Officers")).toBeNull();
    expect(groupList().getByText("Administrators")).toBeTruthy();
  });

  it("a member filtered out of view is still saved as a member", async () => {
    await renderScreen();
    await waitFor(() => expect(screen.getByLabelText(/Alba/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "cass" } });
    expect(screen.queryByLabelText(/Alba/)).toBeNull();
    save();
    await waitFor(() => expect(call("/members")).toBeTruthy());
    const { user_ids } = call("/members")!.body as { user_ids: string[] };
    expect(user_ids.sort()).toEqual([CASSIE, ALBA].sort());
  });
});

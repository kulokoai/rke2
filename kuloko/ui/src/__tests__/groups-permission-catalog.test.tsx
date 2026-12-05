/**
 * WP-UX4 — the Groups & Permissions checklist renders from the API.
 *
 * Hand-check F5: the screen reported "22 granted" on an appliance seeding 29
 * permissions, because the component held a hardcoded 22-slug catalog and the
 * renderer iterated THAT rather than the API. Seven slugs — five of them
 * deliberately delegable, including documents.legalhold, which WP-C6 assigned
 * to records officers by an explicit decision — could not be granted through
 * the product at all. Granting them required SQL.
 *
 * These pin the two halves that stop it recurring:
 *   - the rendered count equals the API's count, asserted against the API and
 *     never against the literal 29, so the test cannot rot when slug 30 lands;
 *   - a slug the category map has never heard of still RENDERS, under "Other".
 *     That is proved by INJECTING one, not by inspecting the map.
 *
 * Line numbering follows the brief's §6.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

const GROUP_ID = "11111111-1111-1111-1111-111111111111";

// The catalog the fake API serves. Deliberately NOT the real 29: these tests
// assert rendered-count === served-count, so the number here is arbitrary and
// the assertions still hold when the appliance seeds more.
const CATALOG = [
  { slug: "query.run", description: "Submit queries against active data sources", admin_only: false },
  { slug: "query.history.view", description: "View own conversation history", admin_only: false },
  // WP-AC4b: changed on purpose — the two slug descriptions say labels (0033).
  { slug: "documents.compartment", description: "Assign or remove a document's labels (audited; separate from classification and governance editors)", admin_only: false },
  { slug: "documents.legalhold", description: "Apply or release a legal hold", admin_only: false },
  { slug: "compartments.manage", description: "Create, rename and deactivate labels (open or need-to-know); grant labels to roles (audited)", admin_only: false },
  { slug: "audit.view", description: "View and filter the audit log", admin_only: true },
  // THE INJECTED ONE. No category in SLUG_CATEGORIES mentions it — it stands
  // in for "slug 30, added by Phase D or R5". It must appear under "Other".
  { slug: "zzz.unmapped.future", description: "A slug the category map has never heard of", admin_only: false }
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
            id: GROUP_ID,
            name: "Records Officers",
            description: null,
            is_system: false,
            member_count: 0,
            permissions: ["query.run"],
            levels: [],
            agent_members: [],
            compartments: [
              { id: "c1", key: "ia-case-kestrel", label: "IA Case — Kestrel" }
            ]
          }
        ],
        permission_catalog: CATALOG
      };
    }
    if (path === "/api/users") return { users: [] };
    if (path === "/api/classifications") return { classifications: [] };
    if (path === "/api/agents") return { agents: [] };
    return {};
  })
}));

async function renderScreen() {
  render(<GroupsScreen />);
  await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText("Records Officers")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("query.run")).toBeTruthy());
}

function permissionsCall() {
  return mockCp.calls.find((c) => c.path.endsWith("/permissions"));
}

/** The checkbox whose row shows this slug. */
function checkboxForSlug(slug: string): HTMLInputElement {
  const label = screen.getByText(slug).closest("label");
  if (!label) throw new Error(`no row rendered for ${slug}`);
  const box = within(label as HTMLElement).getByRole("checkbox");
  return box as HTMLInputElement;
}

describe("WP-UX4", () => {
  beforeEach(() => {
    mockCp.calls = [];
  });

  // ── Line 4 FIRST. Everything below is worthless if the ordinary path is
  // broken: a "documents.compartment now grants" assertion passes just as
  // happily when nothing grants at all.
  it("line 4 — POSITIVE CONTROL: an already-visible slug still grants and revokes", async () => {
    await renderScreen();
    // query.run starts granted; query.history.view does not.
    expect(checkboxForSlug("query.run").checked).toBe(true);
    expect(checkboxForSlug("query.history.view").checked).toBe(false);

    fireEvent.click(checkboxForSlug("query.history.view")); // grant
    fireEvent.click(checkboxForSlug("query.run"));          // revoke
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => expect(permissionsCall()).toBeTruthy());
    const { slugs } = permissionsCall()!.body as { slugs: string[] };
    expect(slugs).toContain("query.history.view");
    expect(slugs).not.toContain("query.run");
  });

  it("line 1 — the rendered count EQUALS the number the API returned", async () => {
    await renderScreen();
    // Asserted against the served catalog, never against a literal, so seeding
    // slug 30 cannot make this test wrong.
    for (const p of CATALOG) {
      expect(screen.getByText(p.slug)).toBeTruthy();
    }
    const counter = screen.getByText(new RegExp(`of ${CATALOG.length} granted`));
    expect(counter).toBeTruthy();
  });

  it("line 2 — a slug ABSENT from the category map renders, under Other", async () => {
    await renderScreen();
    // It rendered at all — the failure mode was vanishing entirely.
    const row = screen.getByText("zzz.unmapped.future").closest("section");
    expect(row).toBeTruthy();
    // ...and it is filed under the fallback heading, not silently dropped.
    expect(within(row as HTMLElement).getByText("Other")).toBeTruthy();
  });

  it("line 3 — documents.compartment is grantable through the product", async () => {
    await renderScreen();
    // The finding itself: this is the grant that needed a script (c2781f1).
    fireEvent.click(checkboxForSlug("documents.compartment"));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(permissionsCall()).toBeTruthy());
    const { slugs } = permissionsCall()!.body as { slugs: string[] };
    expect(slugs).toContain("documents.compartment");
  });

  it("β — the five delegable slugs read as one Documents & Records bundle", async () => {
    await renderScreen();
    const section = screen.getByText("documents.compartment").closest("section");
    expect(within(section as HTMLElement).getByText("Documents & Records")).toBeTruthy();
    for (const slug of ["documents.legalhold", "compartments.manage"]) {
      expect(within(section as HTMLElement).getByText(slug)).toBeTruthy();
    }
  });

  it("α — descriptions come from the API, not from copy restated in the component", async () => {
    await renderScreen();
    // A description only the fake API knows. If the component were still
    // restating its own copy, this string could not appear.
    expect(screen.getByText("A slug the category map has never heard of")).toBeTruthy();
    expect(screen.getByText("Assign or remove a document's labels (audited; separate from classification and governance editors)")).toBeTruthy();
  });

  it("line 7 — ε renders the group's compartments READ-ONLY, with no writer", async () => {
    await renderScreen();
    expect(screen.getByText("IA Case — Kestrel")).toBeTruthy();
    // The link out is an anchor to the C2 editor, not a control.
    // WP-AC4b: changed on purpose — without compartments.manage the chips are
    // read-only and link to the Labels screen (the route keeps its name).
    const link = screen.getByText(/Edit in Topics/);
    expect(link.getAttribute("href")).toBe("/admin/compartments");
    // THE ASSERTION: no save from this screen may target group_compartments.
    // Asserted as an absence, the way W1 asserts no execution-shaped actions.
    fireEvent.click(checkboxForSlug("query.history.view"));
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(permissionsCall()).toBeTruthy());
    expect(mockCp.calls.some((c) => /compartment/i.test(c.path))).toBe(false);
  });
});

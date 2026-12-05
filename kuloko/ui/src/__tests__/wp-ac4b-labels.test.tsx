/**
 * WP-AC4b — the label screens (UI half).
 *
 * 1. Labels screen: create sends the chosen kind (need-to-know by default,
 *    positive control first); the kind toggle calls PUT .../visibility, and
 *    making a label open asks first (a refused confirm sends nothing).
 * 2. Groups screen: with compartments.manage the label chips call THE grant
 *    endpoints (PUT / DELETE /api/compartments/{id}/groups/{gid}) and no
 *    other writer; without it they stay read-only with the link.
 * 3. Groups screen: default labels load from and save to the upload profile.
 * 4. Upload: the profile's default labels are pre-selected; "Upload as…"
 *    (two or more profiles) switches them and is remembered; one profile
 *    shows no chooser.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const HR = { id: "id-hr", key: "hr", label: "Human Resources" };
const PAY = { id: "id-pay", key: "payroll", label: "Payroll" };
const OPS = { id: "id-ops", key: "ops", label: "Operations" };
const GID = "11111111-1111-1111-1111-111111111111";

function managed(c: { id: string; key: string; label: string }, visibility: string, groups: unknown[] = []) {
  return {
    ...c, visibility, active: true, state: "active", retired_at: null,
    created_at: "2026-11-01T00:00:00Z", document_count: 0, groups
  };
}

const h = vi.hoisted(() => ({
  cp: vi.fn(),
  perms: new Set<string>(),
  create: vi.fn(),
  visibility: vi.fn(),
  profiles: [] as unknown[],
  groupCompartments: [] as unknown[],
  profileDefaults: [] as unknown[]
}));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: (s: string) => h.perms.has(s) }),
  useOptionalAuth: () => ({ me: null, hasPerm: (s: string) => h.perms.has(s), refresh: vi.fn() })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: h.cp,
  getManagedCompartments: () =>
    Promise.resolve({ compartments: [managed(HR, "open"), managed(PAY, "need_to_know")] }),
  getCompartmentGroupCandidates: () => Promise.resolve({ groups: [] }),
  getCompartmentReach: () => Promise.resolve({ groups: [], candidate: null }),
  createCompartment: h.create,
  setCompartmentVisibility: h.visibility,
  getClassifications: () =>
    Promise.resolve({
      classifications: [{ code: "PA", rank: 1, display_label: "Protected A" }],
      levels: ["PA"], default_code: "PA", can_downgrade: true
    }),
  getCompartments: () => Promise.resolve({ compartments: [HR, PAY, OPS] }),
  getDocumentHold: () => Promise.resolve({ held: false, hold: null, history: [] })
}));

import { CompartmentsScreen } from "@/components/admin/CompartmentsScreen";
import { GroupsScreen } from "@/components/admin/GroupsScreen";
import { IngestPanel } from "@/components/upload/IngestPanel";

beforeEach(() => {
  vi.restoreAllMocks();
  h.cp.mockReset();
  h.create.mockReset().mockResolvedValue({ id: "new" });
  h.visibility.mockReset().mockResolvedValue({ status: "ok", visibility: "open" });
  h.perms = new Set();
  h.profiles = [];
  h.groupCompartments = [HR];
  h.profileDefaults = [];
  try { window.localStorage.clear(); } catch { /* none */ }
  h.cp.mockImplementation((path: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/api/groups" && method === "GET")
      return Promise.resolve({
        groups: [{
          id: GID, name: "HR Officers", description: null, is_system: false, member_count: 0,
          permissions: ["query.run"], levels: [], agent_members: [], compartments: h.groupCompartments
        }],
        permission_catalog: [{ slug: "query.run", description: "Submit queries", admin_only: false }]
      });
    if (path === "/api/compartments/manage")
      return Promise.resolve({ compartments: [managed(HR, "open"), managed(PAY, "need_to_know")] });
    if (path === "/api/compartments" && method === "GET")
      return Promise.resolve({ compartments: [HR, PAY] });
    if (path === `/api/groups/${GID}/upload-profile` && method === "GET")
      return Promise.resolve({ group_id: GID, default_labels: h.profileDefaults });
    if (path === "/api/upload-profiles") return Promise.resolve({ profiles: h.profiles });
    if (path.startsWith("/api/documents?"))
      return Promise.resolve({ documents: [], total: 0, facets: { owners: [], departments: [], tags: [] },
        clearance: { code: "PA", rank: 1 } });
    if (path.startsWith("/api/ingestion/events")) return Promise.resolve({ events: [] });
    if (path === "/api/users") return Promise.resolve({ users: [] });
    if (path === "/api/classifications") return Promise.resolve({ classifications: [] });
    if (path === "/api/agents") return Promise.resolve({ agents: [] });
    return Promise.resolve({ status: "ok" });
  });
});

const writes = () =>
  h.cp.mock.calls
    .filter((c) => c[1]?.method && c[1].method !== "GET")
    .map((c) => ({ path: c[0] as string, method: c[1].method as string, body: c[1].body }));

describe("WP-AC4b — the Labels screen", () => {
  async function ready() {
    render(<CompartmentsScreen />);
    const list = await screen.findByRole("complementary", { name: "Topics list" });
    await waitFor(() => expect(within(list).getByText("Human Resources")).toBeTruthy());
    return list;
  }

  it("says Labels, and create sends need-to-know by default (positive control)", async () => {
    await ready();
    expect(screen.getByRole("heading", { level: 1, name: "Topics" })).toBeTruthy();
    const form = screen.getByRole("form", { name: "New topic" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Finance" } });
    expect((within(form).getByLabelText("Unlisted") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(form).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith("finance", "Finance", "need_to_know"));
  });

  it("create sends open when Open is chosen", async () => {
    await ready();
    const form = screen.getByRole("form", { name: "New topic" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Finance" } });
    fireEvent.click(within(form).getByLabelText("Listed"));
    fireEvent.click(within(form).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith("finance", "Finance", "open"));
  });

  it("each label shows its kind, with the plain consequence", async () => {
    const list = await ready();
    const card = (name: string) => within(list).getByText(name).closest("button") as HTMLElement;
    expect(within(card("Human Resources")).getByText("Listed")).toBeTruthy();
    expect(within(card("Payroll")).getByText("Unlisted")).toBeTruthy();
    expect(screen.getAllByText(/Listed: everyone who can tag documents sees this name in the list and may file under it\. Unlisted: only the people who have it, and topic managers, know it exists\./).length)
      .toBeGreaterThan(0);
  });

  it("the kind toggle calls PUT .../visibility; making a label open asks first", async () => {
    const list = await ready();
    fireEvent.click(within(list).getByText("Payroll"));
    await screen.findByRole("heading", { level: 2, name: "Payroll" });
    const kind = screen.getByRole("radiogroup", { name: "Kind" });
    // Negative first: a refused confirm sends nothing.
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(within(kind).getByLabelText("Listed"));
    expect(String(confirm.mock.calls[0][0])).toContain("Who sees its documents does not change");
    expect(h.visibility).not.toHaveBeenCalled();
    // Positive: confirmed -> the endpoint.
    confirm.mockReturnValue(true);
    fireEvent.click(within(kind).getByLabelText("Listed"));
    await waitFor(() => expect(h.visibility).toHaveBeenCalledWith("id-pay", "open"));
  });

  it("making a label need-to-know needs no confirm", async () => {
    await ready();
    await screen.findByRole("heading", { level: 2, name: "Human Resources" });
    const confirm = vi.spyOn(window, "confirm");
    const kind = screen.getByRole("radiogroup", { name: "Kind" });
    fireEvent.click(within(kind).getByLabelText("Unlisted"));
    await waitFor(() => expect(h.visibility).toHaveBeenCalledWith("id-hr", "need_to_know"));
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("WP-AC4b — the Groups screen's labels", () => {
  async function ready() {
    render(<GroupsScreen />);
    await waitFor(() => expect(within(screen.getByTestId("group-list")).getByText("HR Officers")).toBeTruthy());
  }

  it("with compartments.manage: untick DELETEs and tick PUTs the C2 grant endpoints", async () => {
    h.perms = new Set(["groups.manage", "compartments.manage"]);
    await ready();
    const chips = await screen.findByRole("group", { name: "Topics this role has" });
    const hr = await within(chips).findByRole("button", { name: /Human Resources/ });
    const pay = await within(chips).findByRole("button", { name: /Payroll/ });
    expect(hr.getAttribute("aria-pressed")).toBe("true");
    expect(pay.getAttribute("aria-pressed")).toBe("false");
    vi.spyOn(window, "confirm").mockReturnValue(true);

    fireEvent.click(pay);
    await waitFor(() => expect(writes()).toContainEqual(
      { path: `/api/compartments/${PAY.id}/groups/${GID}`, method: "PUT", body: "{}" }));
    await waitFor(() => expect(hr.hasAttribute("disabled")).toBe(false));
    fireEvent.click(hr);
    await waitFor(() => expect(writes()).toContainEqual(
      { path: `/api/compartments/${HR.id}/groups/${GID}`, method: "DELETE", body: undefined }));
    // One write path: every label write went to the C2 grant endpoints.
    for (const w of writes().filter((x) => /compartment/.test(x.path))) {
      expect(w.path).toMatch(/^\/api\/compartments\/[^/]+\/groups\/[^/]+$/);
    }
    expect(screen.queryByText(/Edit in Topics/)).toBeNull();
  });

  it("a refused confirm sends no grant write", async () => {
    h.perms = new Set(["groups.manage", "compartments.manage"]);
    await ready();
    const chips = await screen.findByRole("group", { name: "Topics this role has" });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(await within(chips).findByRole("button", { name: /Payroll/ }));
    expect(writes()).toEqual([]);
  });

  it("without compartments.manage: read-only chips and the link, no control", async () => {
    h.perms = new Set(["groups.manage"]);
    await ready();
    expect(await screen.findByText(/Edit in Topics/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Topics this role has" })).toBeNull();
    // No manage list is requested without the slug (no refused, audited call).
    expect(h.cp.mock.calls.some((c) => c[0] === "/api/compartments/manage")).toBe(false);
  });

  it("default labels load from the profile and save the chosen set", async () => {
    h.perms = new Set(["groups.manage", "compartments.manage"]);
    h.profileDefaults = [{ ...HR, visibility: "open" }];
    await ready();
    const defaults = await screen.findByRole("group", { name: "Default topics" });
    const hr = await within(defaults).findByRole("button", { name: /Human Resources/ });
    await waitFor(() => expect(hr.getAttribute("aria-pressed")).toBe("true"));
    const save = screen.getByRole("button", { name: "Save default topics" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // nothing changed yet
    fireEvent.click(within(defaults).getByRole("button", { name: /Payroll/ }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(writes()).toContainEqual({
      path: `/api/groups/${GID}/upload-profile`, method: "PUT",
      body: JSON.stringify({ default_label_ids: [HR.id, PAY.id] })
    }));
    expect(await screen.findByText(/Default topics saved for "HR Officers"/)).toBeTruthy();
  });
});

describe("WP-AC4b — upload profiles pre-select labels", () => {
  beforeEach(() => {
    h.perms = new Set(["source.view", "source.upload", "documents.compartment"]);
  });

  async function picker() {
    render(<IngestPanel />);
    await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
    return (await screen.findByLabelText("Topics:")) as HTMLSelectElement;
  }
  const chosen = (s: HTMLSelectElement) => Array.from(s.selectedOptions, (o) => o.value);

  it("positive control: no profile leaves \"No compartment change\" and shows no chooser", async () => {
    const select = await picker();
    await waitFor(() => expect(h.cp.mock.calls.some((c) => c[0] === "/api/upload-profiles")).toBe(true));
    expect(chosen(select)).toEqual([""]);
    expect(screen.queryByLabelText("Upload as:")).toBeNull();
  });

  it("one profile pre-selects its labels, with no chooser", async () => {
    h.profiles = [{ group_id: "g-hr", name: "HR Officers", default_labels: [HR, PAY] }];
    const select = await picker();
    await waitFor(() => expect(chosen(select)).toEqual([HR.id, PAY.id]));
    expect(screen.queryByLabelText("Upload as:")).toBeNull();
  });

  it("\"Upload as…\" switches the pre-selection and is remembered", async () => {
    h.profiles = [
      { group_id: "g-hr", name: "HR Officers", default_labels: [HR] },
      { group_id: "g-ops", name: "Operations Desk", default_labels: [OPS, PAY] }
    ];
    const select = await picker();
    const uploadAs = (await screen.findByLabelText("Upload as:")) as HTMLSelectElement;
    expect(Array.from(uploadAs.options, (o) => o.textContent)).toEqual(["HR Officers", "Operations Desk"]);
    await waitFor(() => expect(chosen(select)).toEqual([HR.id]));
    fireEvent.change(uploadAs, { target: { value: "g-ops" } });
    expect(chosen(select)).toEqual([PAY.id, OPS.id]);
    expect(window.localStorage.getItem("kuloko.upload.uploadAs")).toBe("g-ops");
  });

  it("defaults to the profile used last", async () => {
    window.localStorage.setItem("kuloko.upload.uploadAs", "g-ops");
    h.profiles = [
      { group_id: "g-hr", name: "HR Officers", default_labels: [HR] },
      { group_id: "g-ops", name: "Operations Desk", default_labels: [OPS] }
    ];
    const select = await picker();
    await waitFor(() => expect(chosen(select)).toEqual([OPS.id]));
    expect((screen.getByLabelText("Upload as:") as HTMLSelectElement).value).toBe("g-ops");
  });
});

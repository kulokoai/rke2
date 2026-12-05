/**
 * UI gap audit — Compartments: reach, grant preview, revoke wording, history.
 *
 * CMP-03: each member group shows how many principals it reaches, expandable
 *         to names; Grant is two-step and the preview names who comes in
 *         (and who is already covered). Negative paired with positive: no
 *         grant call before Confirm; one after.
 * CMP-10: the revoke confirm says other member groups keep coverage, and
 *         names who loses it vs keeps it.
 * CMP-07: created / retired / granted provenance is shown.
 * CMP-11: switching compartments clears the old notice; a failed group list
 *         says so (positive control: a loaded list does not).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  cp: vi.fn(),
  grant: vi.fn(),
  revoke: vi.fn(),
  reach: vi.fn(),
  candidates: vi.fn()
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp,
  getManagedCompartments: () =>
    Promise.resolve({
      compartments: [
        {
          id: "c1", key: "ia-heron", label: "IA Heron", active: true, state: "active", document_count: 0,
          created_at: "2026-03-01T10:00:00Z", retired_at: null,
          created_by_username: "mub", created_by_display_name: "Mike Rogers",
          groups: [
            { id: "g1", name: "Investigators", granted_at: "2026-03-02T10:00:00Z", granted_by_username: "mub", granted_by_display_name: "Mike Rogers" },
            { id: "g2", name: "Supervisors", granted_at: "2026-03-03T10:00:00Z", granted_by_username: null, granted_by_display_name: null }
          ]
        },
        {
          id: "c2", key: "op-old", label: "Op Old", active: false, state: "retired", document_count: 0,
          created_at: "2025-01-01T10:00:00Z", retired_at: "2026-01-05T10:00:00Z",
          created_by_username: "mub", created_by_display_name: "Mike Rogers",
          retired_by_username: "cassie", retired_by_display_name: "Cassie",
          groups: []
        }
      ]
    }),
  getCompartmentGroupCandidates: api.candidates,
  getCompartmentReach: api.reach,
  grantCompartmentGroup: api.grant,
  revokeCompartmentGroup: api.revoke
}));

import { CompartmentsScreen } from "@/components/admin/CompartmentsScreen";

const CASSIE = { id: "u1", username: "cassie", display_name: "Cassie" };
const DANA = { id: "u2", username: "dana", display_name: "Dana" };
const EVAN = { id: "u3", username: "evan", display_name: "Evan" };

const GRANTED = [
  { id: "g1", name: "Investigators", everyone: false, users: [CASSIE, DANA], agents: [{ id: "a1", name: "Brief bot" }] },
  { id: "g2", name: "Supervisors", everyone: false, users: [DANA], agents: [] }
];

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset().mockResolvedValue({});
  api.grant.mockReset().mockResolvedValue({ status: "ok" });
  api.revoke.mockReset().mockResolvedValue({ status: "ok" });
  api.candidates.mockReset().mockResolvedValue({ groups: [
    { id: "g1", name: "Investigators" }, { id: "g2", name: "Supervisors" }, { id: "g3", name: "Major Crimes" }
  ] });
  api.reach.mockReset().mockImplementation(async (_id: string, gid?: string) => ({
    groups: GRANTED,
    candidate: gid === "g3"
      ? { id: "g3", name: "Major Crimes", everyone: false, users: [CASSIE, EVAN], agents: [] }
      : null
  }));
});

async function ready() {
  render(<CompartmentsScreen />);
  await screen.findByRole("heading", { level: 2, name: "IA Heron" });
  await screen.findByRole("button", { name: "2 accounts · 1 agent" });
}

describe("CMP-03 reach and grant preview", () => {
  it("shows each member group's reach, expandable to names", async () => {
    await ready();
    expect(screen.getByRole("button", { name: "1 account" })).toBeTruthy();
    expect(screen.queryByText("Dana (dana)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2 accounts · 1 agent" }));
    const names = screen.getByRole("list", { name: "Members of Investigators" });
    expect(within(names).getByText("Cassie (cassie)")).toBeTruthy();
    expect(within(names).getByText("Brief bot (agent)")).toBeTruthy();
  });

  it("Grant previews first, commits only on Confirm", async () => {
    await ready();
    fireEvent.change(screen.getByLabelText("Give it to a role"), { target: { value: "g3" } });
    fireEvent.click(screen.getByRole("button", { name: "Give…" }));
    const preview = await screen.findByRole("status");
    expect(api.reach).toHaveBeenCalledWith("c1", "g3");
    // Negative: nothing granted yet.
    expect(api.grant).not.toHaveBeenCalled();
    expect(within(preview).getByText("Major Crimes")).toBeTruthy();
    expect(within(preview).getByText("Evan (evan)")).toBeTruthy();
    // Cassie is already covered through Investigators.
    expect(within(preview).getByText(/already covered through another of their roles/)).toBeTruthy();
    // Positive: Confirm commits exactly once.
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.grant).toHaveBeenCalledWith("c1", "g3"));
    expect(api.grant).toHaveBeenCalledTimes(1);
  });

  it("a refused preview shows the server's refusal and grants nothing", async () => {
    const { ApiError } = await import("@/lib/api/controlPlane");
    api.reach.mockImplementation(async (_id: string, gid?: string) => {
      if (gid) throw new ApiError(404, "group not found");
      return { groups: GRANTED, candidate: null };
    });
    await ready();
    fireEvent.change(screen.getByLabelText("Give it to a role"), { target: { value: "g3" } });
    fireEvent.click(screen.getByRole("button", { name: "Give…" }));
    await screen.findByText("group not found");
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(api.grant).not.toHaveBeenCalled();
  });
});

describe("CMP-10 revoke wording", () => {
  it("names who loses coverage and who keeps it through another group", async () => {
    await ready();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const row = screen.getByText("Investigators").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    const msg = String(confirm.mock.calls[0][0]);
    expect(msg).toContain("unless another of their roles also has it");
    expect(msg).toContain("Lose coverage (2): Cassie (cassie), Brief bot (agent)");
    expect(msg).toContain("Keep coverage through another of their roles (1): Dana (dana)");
    expect(api.revoke).not.toHaveBeenCalled();
  });

  it("without reach it still gives the accurate wording", async () => {
    api.reach.mockRejectedValue(new Error("offline"));
    render(<CompartmentsScreen />);
    await screen.findByRole("heading", { level: 2, name: "IA Heron" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const row = screen.getByText("Supervisors").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    const msg = String(confirm.mock.calls[0][0]);
    expect(msg).toContain("unless another of their roles also has it");
    expect(msg).not.toContain("Lose coverage");
    await waitFor(() => expect(api.revoke).toHaveBeenCalledWith("c1", "g2"));
  });
});

describe("CMP-07 history and CMP-11 notices", () => {
  it("shows created / granted provenance, and retired on a retired compartment", async () => {
    await ready();
    expect(screen.getByText(/Created .* by Mike Rogers \(mub\)/)).toBeTruthy();
    expect(screen.getAllByText(/granted .* by Mike Rogers \(mub\)/)).toHaveLength(1);
    const list = screen.getByRole("complementary", { name: "Topics list" }); // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
    fireEvent.click(within(list).getByRole("button", { name: /Retired/ }));
    fireEvent.click(within(list).getByText("Op Old"));
    expect(await screen.findByText(/Retired .* by Cassie \(cassie\)/)).toBeTruthy();
  });

  it("clears the previous compartment's notice on switching", async () => {
    await ready();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const row = screen.getByText("Supervisors").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await screen.findByText(/"Supervisors" no longer has it/);
    const list = screen.getByRole("complementary", { name: "Topics list" }); // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
    fireEvent.click(within(list).getByRole("button", { name: /Retired/ }));
    fireEvent.click(within(list).getByText("Op Old"));
    await screen.findByRole("heading", { level: 2, name: "Op Old" });
    expect(screen.queryByText(/"Supervisors" no longer has it/)).toBeNull();
  });

  it("says when the group list failed to load; a loaded list does not", async () => {
    await ready();
    expect(screen.queryByText(/Couldn.t load roles/)).toBeNull();
  });

  it("failed group list: message and Refresh", async () => {
    api.candidates.mockRejectedValue(new Error("down"));
    render(<CompartmentsScreen />);
    await screen.findByRole("heading", { level: 2, name: "IA Heron" });
    expect(await screen.findByText(/Couldn.t load roles/)).toBeTruthy();
    api.candidates.mockResolvedValue({ groups: [{ id: "g3", name: "Major Crimes" }] });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByText(/Couldn.t load roles/)).toBeNull());
  });
});

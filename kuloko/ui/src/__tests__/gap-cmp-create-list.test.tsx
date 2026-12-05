/**
 * UI gap audit — Compartments: create form, list, selective retag.
 *
 * CMP-05: the create form and list are labelled ("New compartment",
 *         "All compartments (N)").
 * CMP-06: the key follows the label until edited, is checked against the
 *         server's rule before submit, and says it cannot be changed.
 *         Negative (invalid key -> Create disabled) paired with positive.
 * CMP-09: per-state counts; Retired folds away by default and opens on
 *         toggle or search.
 * CMP-08: ticked documents move alone; "Retag visible" still moves all.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  cp: vi.fn(),
  create: vi.fn(),
  retag: vi.fn()
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp,
  getManagedCompartments: () =>
    Promise.resolve({
      compartments: [
        { id: "c1", key: "op-heron", label: "Op Heron", active: true, state: "active", document_count: 2, created_at: "2026-01-01T00:00:00Z", retired_at: null, groups: [] },
        { id: "c2", key: "op-kestrel", label: "Op Kestrel", active: true, state: "active", document_count: 0, created_at: "2026-01-01T00:00:00Z", retired_at: null, groups: [] },
        { id: "c3", key: "op-old", label: "Op Old", active: false, state: "retired", document_count: 0, created_at: "2025-01-01T00:00:00Z", retired_at: "2025-06-01T00:00:00Z", groups: [] }
      ]
    }),
  getCompartmentGroupCandidates: () => Promise.resolve({ groups: [] }),
  getCompartmentReach: () => Promise.resolve({ groups: [], candidate: null }),
  getCompartmentDocuments: () =>
    Promise.resolve({
      compartment: { id: "c1", key: "op-heron", label: "Op Heron", active: true },
      documents: [
        { name: "a.pdf", purged: false, classification: { code: "U", rank: 0, display_label: "Unclassified" } },
        { name: "b.pdf", purged: false, classification: { code: "U", rank: 0, display_label: "Unclassified" } }
      ],
      hidden_count: 0
    }),
  createCompartment: api.create,
  retagCompartmentDocuments: api.retag
}));

import { CompartmentsScreen, suggestKey } from "@/components/admin/CompartmentsScreen";

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset().mockResolvedValue({});
  api.create.mockReset().mockResolvedValue({ id: "c9" });
  api.retag.mockReset().mockResolvedValue({ retagged: ["a.pdf"], skipped_above_clearance: 0, target: null });
});

async function ready() {
  render(<CompartmentsScreen />);
  // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
  const list = await screen.findByRole("complementary", { name: "Topics list" });
  await waitFor(() => expect(within(list).getByText("Op Heron")).toBeTruthy());
  return list;
}

describe("CMP-05 / CMP-06 create form", () => {
  it("suggests a key from the label", () => {
    expect(suggestKey("IA Case Heron")).toBe("ia-case-heron");
    expect(suggestKey("  Opération  Été! ")).toBe("operation-ete");
    expect(suggestKey("---")).toBe("");
  });

  it("labels the form, follows the label, and blocks an invalid key", async () => {
    await ready();
    // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
    const form = screen.getByRole("form", { name: "New topic" });
    expect(within(form).getByText("(cannot be changed later)")).toBeTruthy();
    const label = within(form).getByLabelText("Name") as HTMLInputElement;
    const key = within(form).getByLabelText(/^Key/) as HTMLInputElement;
    const create = within(form).getByRole("button", { name: "Create" }) as HTMLButtonElement;

    fireEvent.change(label, { target: { value: "IA Case Heron" } });
    expect(key.value).toBe("ia-case-heron");
    // Positive: a valid key enables Create.
    expect(create.disabled).toBe(false);

    // Negative: an invalid key (hand-edited) disables it and flags the rule.
    fireEvent.change(key, { target: { value: "IA Case Heron" } });
    expect(create.disabled).toBe(true);
    expect(key.getAttribute("aria-invalid")).toBe("true");
    // Once edited by hand, the key stops following the label.
    fireEvent.change(label, { target: { value: "Something Else" } });
    expect(key.value).toBe("IA Case Heron");

    fireEvent.change(key, { target: { value: "ia-case-heron" } });
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    // WP-AC4b: changed on purpose — create sends the kind (need-to-know by default).
    await waitFor(() => expect(api.create).toHaveBeenCalledWith("ia-case-heron", "Something Else", "need_to_know"));
  });
});

describe("CMP-09 list", () => {
  it("counts per state and folds Retired away until asked", async () => {
    const list = await ready();
    // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
    expect(within(list).getByText("All topics")).toBeTruthy();
    expect(within(list).getByText("(3)")).toBeTruthy();
    expect(within(list).queryByText("Op Old")).toBeNull();
    const toggle = within(list).getByRole("button", { name: /Retired/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(within(list).getByText("Op Old")).toBeTruthy();
    fireEvent.click(toggle);
    expect(within(list).queryByText("Op Old")).toBeNull();
    // Search reaches retired ones too.
    fireEvent.change(within(list).getByLabelText("Search topics"), { target: { value: "old" } });
    expect(within(list).getByText("Op Old")).toBeTruthy();
  });
});

describe("CMP-08 selective retag", () => {
  it("moves only the ticked document; Retag visible still moves all", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Contents (2)" }));
    await screen.findByRole("heading", { name: /Contents/ });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const selectedBtn = screen.getByRole("button", { name: "Retag selected (0)" }) as HTMLButtonElement;
    expect(selectedBtn.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Select a.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Retag selected (1)" }));
    await waitFor(() => expect(api.retag).toHaveBeenCalledWith("c1", null, ["a.pdf"]));

    api.retag.mockClear();
    fireEvent.click(await screen.findByRole("button", { name: "Retag visible document(s)" }));
    await waitFor(() => expect(api.retag).toHaveBeenCalledWith("c1", null, undefined));
  });
});

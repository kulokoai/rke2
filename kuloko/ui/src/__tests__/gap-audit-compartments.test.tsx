/**
 * UI gap audit — Compartments Contents.
 *
 * CMP-02: Contents opens for a manager holding only compartments.manage —
 *         no GET /api/compartments (documents.compartment) is made; retag
 *         targets come from the register already loaded.
 * CMP-01: a compartment whose only tags belong to purged documents can be
 *         retired, and those names are marked purged rather than listed as
 *         ordinary documents. Positive control: one live document keeps
 *         Retire disabled.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  cp: vi.fn(),
  getCompartments: vi.fn(),
  docs: [] as Array<{ name: string; purged?: boolean; classification: { code: string; rank: number; display_label: string } }>
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp,
  getCompartments: api.getCompartments,
  getManagedCompartments: () =>
    Promise.resolve({
      compartments: [
        { id: "c1", key: "op-heron", label: "Op Heron", active: false, state: "dormant", document_count: 1, groups: [] },
        { id: "c2", key: "op-kestrel", label: "Op Kestrel", active: true, state: "active", document_count: 0, groups: [] },
        { id: "c3", key: "op-old", label: "Op Old", active: false, state: "retired", document_count: 0, groups: [] }
      ]
    }),
  getCompartmentGroupCandidates: () => Promise.resolve({ groups: [] }),
  getCompartmentDocuments: () =>
    Promise.resolve({ compartment: { id: "c1", key: "op-heron", label: "Op Heron", active: false }, documents: api.docs, hidden_count: 0 })
}));

import { CompartmentsScreen } from "@/components/admin/CompartmentsScreen";

const U = { code: "U", rank: 0, display_label: "Unclassified" };

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset();
  api.cp.mockResolvedValue({});
  api.getCompartments.mockReset();
  api.getCompartments.mockRejectedValue(new Error("forbidden"));
});

async function openContents() {
  render(<CompartmentsScreen />);
  // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
  const list = await screen.findByRole("complementary", { name: "Topics list" });
  await waitFor(() => expect(within(list).getByText("Op Heron")).toBeTruthy());
  fireEvent.click(within(list).getByText("Op Heron"));
  fireEvent.click(await screen.findByRole("button", { name: "Contents (1)" }));
  await screen.findByRole("heading", { name: /Contents/ });
}

describe("Compartments Contents", () => {
  it("CMP-01/02: an orphan-only compartment opens without documents.compartment and can retire", async () => {
    api.docs = [{ name: "old-case.pdf", purged: true, classification: U }];
    await openContents();
    expect(api.getCompartments).not.toHaveBeenCalled();
    // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
    expect(screen.getByText("(purged — its topic is cleared on retire)")).toBeTruthy();
    // nothing live to move, so no retag control
    expect(screen.queryByLabelText("Retag to")).toBeNull();
    expect((screen.getByRole("button", { name: "Retire" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("positive control: a live document keeps Retire disabled and offers active targets only", async () => {
    api.docs = [{ name: "live.pdf", purged: false, classification: U }];
    await openContents();
    expect((screen.getByRole("button", { name: "Retire" }) as HTMLButtonElement).disabled).toBe(true);
    const options = within(screen.getByLabelText("Retag to")).getAllByRole("option").map((o) => o.textContent);
    // WP-AC4b: changed on purpose — the screen says Labels (Q-9).
    expect(options).toEqual(["Remove this topic", "Op Kestrel"]);
  });
});

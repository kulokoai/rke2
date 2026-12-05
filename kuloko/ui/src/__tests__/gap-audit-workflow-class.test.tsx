/**
 * UI gap audit WFL-04 — a step can't be classified above its workflow. The
 * step picker disables those rungs with a reason, the canvas flags a step
 * left above after the workflow is lowered, and Save names the steps instead
 * of sending a save the server refuses as "classification not available".
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ createWorkflow: vi.fn(async () => ({ id: "w1" })) }));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({
    me: { clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" } },
    permissions: new Set(["agent.create"]),
    hasPerm: () => true,
    refresh: async () => {},
    status: "authenticated"
  })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listWorkflows: vi.fn(async () => ({ workflows: [] })),
  createWorkflow: api.createWorkflow,
  getClassifications: vi.fn(async () => ({
    classifications: [
      { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified", description: null },
      { rank: 1, code: "PROTECTED_A", display_label: "Protected A", description: null },
      { rank: 2, code: "PROTECTED_B", display_label: "Protected B", description: null },
      { rank: 3, code: "PROTECTED_C", display_label: "Protected C", description: null }
    ],
    levels: ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"], default_code: "PROTECTED_B", // WP-AC3a: held set replaces ceiling
    can_downgrade: true
  })),
  getCompartments: vi.fn(async () => ({ compartments: [] }))
}));

import { WorkflowBuilderScreen } from "@/components/workflows/WorkflowBuilderScreen";

describe("WFL-04", () => {
  it("disables rungs above the workflow, flags a stranded step, and blocks Save with the step's name", async () => {
    render(<WorkflowBuilderScreen />);
    fireEvent.click(await screen.findByText("+ New workflow"));
    fireEvent.click(await screen.findByTitle("Add RAG Query (drag to canvas or click)"));
    const stepSelect = (await screen.findByLabelText("Classification context")) as HTMLSelectElement;
    await waitFor(() => expect(stepSelect.options.length).toBeGreaterThan(1));
    // workflow defaults to the author's ceiling (PB): PB allowed, PC above clearance
    fireEvent.change(stepSelect, { target: { value: "PROTECTED_B" } });

    // lower the workflow below the step
    fireEvent.change(screen.getByLabelText("Workflow classification"), { target: { value: "PROTECTED_A" } });
    const pb = within(stepSelect).getByRole("option", { name: /^Protected B/ }) as HTMLOptionElement;
    expect(pb.disabled).toBe(true);
    expect(pb.textContent).toContain("(above this workflow's classification)");
    const pc = within(stepSelect).getByRole("option", { name: /^Protected C/ }) as HTMLOptionElement;
    expect(pc.textContent).toContain("(above your clearance)");
    expect(screen.getByText("above workflow")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Save$/ }));
    expect(await screen.findByText(/set above the workflow's classification \(Protected A\): RAG Query/)).toBeTruthy();
    expect(api.createWorkflow).not.toHaveBeenCalled();
  });
});

/**
 * UI gap audit — Workflow Builder items (WFL-06, 07, 09, 10, 11, 16, 17, 18,
 * 20, 21). Every negative is paired with a positive control.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  addNode, ancestorsOf, connect, emptyDefinition, shapeWarnings,
} from "@/lib/workflows/graph";

const auth = vi.hoisted(() => ({ perms: new Set<string>(["agent.create"]) }));
const api = vi.hoisted(() => ({
  listWorkflows: vi.fn(),
  listDeletedWorkflows: vi.fn(),
  getWorkflow: vi.fn(),
  createWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(),
  restoreWorkflow: vi.fn(),
  listPrompts: vi.fn(),
}));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({
    me: { clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" } },
    permissions: auth.perms,
    hasPerm: (slug: string) => auth.perms.has(slug),
    refresh: async () => {},
    status: "authenticated"
  })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listWorkflows: api.listWorkflows,
  listDeletedWorkflows: api.listDeletedWorkflows,
  getWorkflow: api.getWorkflow,
  createWorkflow: api.createWorkflow,
  updateWorkflow: api.updateWorkflow,
  deleteWorkflow: api.deleteWorkflow,
  restoreWorkflow: api.restoreWorkflow,
  getClassifications: vi.fn(async () => ({
    classifications: [
      { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified", description: null },
      { rank: 2, code: "PROTECTED_B", display_label: "Protected B", description: null }
    ],
    levels: ["UNCLASSIFIED", "PROTECTED_B"], default_code: "PROTECTED_B", // WP-AC3a: held set replaces ceiling
    can_downgrade: false
  })),
  getCompartments: vi.fn(async () => ({ compartments: [] }))
}));

vi.mock("@/lib/api/promptClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listPrompts: api.listPrompts
}));

import { WorkflowBuilderScreen } from "@/components/workflows/WorkflowBuilderScreen";

const cls = { code: "PROTECTED_B", rank: 2, display_label: "Protected B" };
const row = {
  id: "w1", name: "Use-of-force review", status: "draft", classification: cls,
  node_count: 2, created_at: "2026-09-01T10:00:00Z", updated_at: "2026-09-02T10:00:00Z",
  description: "Routes UoF reports to the duty sergeant"
};

beforeEach(() => {
  vi.restoreAllMocks();
  auth.perms = new Set(["agent.create"]);
  api.listWorkflows.mockImplementation(async () => ({ workflows: [row] }));
  api.listDeletedWorkflows.mockImplementation(async () => ({ workflows: [] }));
  api.getWorkflow.mockImplementation(async () => ({
    workflow: { ...row, definition: { nodes: [], edges: [] } }
  }));
  api.createWorkflow.mockImplementation(async () => ({ id: "w2", status: "draft" }));
  api.updateWorkflow.mockImplementation(async () => ({ status: "ok" }));
  api.deleteWorkflow.mockImplementation(async () => ({ status: "ok" }));
  api.restoreWorkflow.mockImplementation(async () => ({ status: "ok" }));
  api.listPrompts.mockImplementation(async () => ({
    prompts: [{ id: "p1", name: "Use-of-Force Policy Review" }],
    ceiling: cls, can: {}
  }));
  for (const fn of Object.values(api)) fn.mockClear();
});

describe("WFL-17 / WFL-10 graph helpers", () => {
  it("refuses an edge into a trigger but accepts one into a step", () => {
    let def = emptyDefinition();
    const a = addNode(def, "new_document", 0, 0); def = a.def;
    const b = addNode(def, "rag_query", 0, 0); def = b.def;
    // positive control: trigger -> step connects
    expect(connect(def, a.id, b.id).edges).toHaveLength(1);
    // negative: step -> trigger refuses
    expect(connect(def, b.id, a.id).edges).toHaveLength(0);
  });

  it("warns about no trigger, loose steps and loops — and nothing on a clean graph", () => {
    let def = emptyDefinition();
    const t = addNode(def, "manual", 0, 0); def = t.def;
    const q = addNode(def, "rag_query", 0, 0); def = q.def;
    const c = addNode(def, "classify", 0, 0); def = c.def;
    def = connect(def, t.id, q.id);
    def = connect(def, q.id, c.id);
    expect(shapeWarnings(def)).toEqual([]); // positive control

    const loose = addNode(def, "generate_draft", 0, 0).def;
    expect(shapeWarnings(loose)).toContain("1 step not connected");

    const looped = connect(def, c.id, q.id);
    expect(shapeWarnings(looped).some((w) => /Loop detected/.test(w))).toBe(true);

    const noTrigger = { nodes: def.nodes.filter((n) => n.id !== t.id), edges: [] };
    expect(shapeWarnings(noTrigger).some((w) => /No trigger/.test(w))).toBe(true);
  });

  it("ancestorsOf lists only the steps before a node", () => {
    let def = emptyDefinition();
    const t = addNode(def, "manual", 0, 0); def = t.def;
    const q = addNode(def, "classify", 0, 0); def = q.def;
    const c = addNode(def, "condition", 0, 0); def = c.def;
    const after = addNode(def, "route_to_user", 0, 0); def = after.def;
    def = connect(def, t.id, q.id);
    def = connect(def, q.id, c.id);
    def = connect(def, c.id, after.id);
    const ids = ancestorsOf(def, c.id).map((n) => n.id).sort();
    expect(ids).toEqual([t.id, q.id].sort());
    expect(ids).not.toContain(after.id);
  });
});

describe("WFL-21 no-access message", () => {
  it("says who to ask and names no permission slug", () => {
    auth.perms = new Set();
    render(<WorkflowBuilderScreen />);
    const msg = screen.getByText(/do not have workflow authoring permission/i);
    expect(msg.textContent).toContain("Ask your Kuloko administrator");
    expect(msg.textContent).not.toContain("agent.create");
    expect(msg.textContent).not.toContain("server-side");
  });
});

describe("Workflow library", () => {
  it("WFL-18 shows purpose and created date; WFL-06 explains workflows", async () => {
    render(<WorkflowBuilderScreen />);
    expect(await screen.findByText("Routes UoF reports to the duty sergeant")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Created" })).toBeInTheDocument();
    expect(screen.getByText(/A workflow is a recipe/)).toBeInTheDocument();
  });

  it("WFL-11 delete says it is recoverable, and Restore brings a row back", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    api.listDeletedWorkflows.mockImplementation(async () => ({
      workflows: [{ ...row, id: "w9", name: "Old draft", deleted_at: "2026-09-03T10:00:00Z" }]
    }));
    render(<WorkflowBuilderScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(confirm.mock.calls[0][0]).toMatch(/Recently deleted/);
    expect(confirm.mock.calls[0][0]).not.toMatch(/removed/);
    await waitFor(() => expect(api.deleteWorkflow).toHaveBeenCalledWith("w1"));

    fireEvent.click(screen.getByRole("button", { name: /Recently deleted \(1\)/ }));
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(api.restoreWorkflow).toHaveBeenCalledWith("w9"));
  });

  it("WFL-11 hides Recently deleted when there is nothing to restore", async () => {
    render(<WorkflowBuilderScreen />);
    await screen.findByText("Use-of-force review"); // positive control: library loaded
    expect(screen.queryByText(/Recently deleted/)).not.toBeInTheDocument();
  });

  it("WFL-16 Duplicate posts the definition back as a copy", async () => {
    render(<WorkflowBuilderScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalled());
    const body = api.createWorkflow.mock.calls[0][0];
    expect(body.name).toBe("Copy of Use-of-force review");
    expect(body.classification_code).toBe("PROTECTED_B");
    expect(body.description).toBe(row.description);
  });
});

describe("Workflow canvas", () => {
  async function openNew() {
    render(<WorkflowBuilderScreen />);
    fireEvent.click(await screen.findByText("+ New workflow"));
    await screen.findByTestId("wf-canvas");
  }

  it("WFL-06 shows group captions and step descriptions; WFL-07 labels the header", async () => {
    await openNew();
    expect(screen.getByText(/Triggers start a workflow/)).toBeInTheDocument();
    expect(screen.getByText("Searches your documents and answers a question")).toBeInTheDocument();
    expect(screen.getByText("Classification of this workflow")).toBeInTheDocument();
    expect(screen.getByText(/choose the lowest level that fits/)).toBeInTheDocument();
  });

  it("WFL-20 clears Saved once the workflow changes again; WFL-18 saves the purpose", async () => {
    await openNew();
    fireEvent.change(screen.getByLabelText("Purpose (optional)"), { target: { value: "Test purpose" } });
    fireEvent.click(screen.getByRole("button", { name: /Save$/ }));
    expect(await screen.findByText("Saved.")).toBeInTheDocument(); // positive control
    expect(api.createWorkflow.mock.calls[0][0].description).toBe("Test purpose");
    expect(screen.queryByText(/Audited/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: "Renamed workflow" } });
    await waitFor(() => expect(screen.queryByText("Saved.")).not.toBeInTheDocument());
  });

  it("WFL-17 shows the checklist without blocking Save", async () => {
    await openNew();
    fireEvent.click(screen.getByTitle("Add RAG Query (drag to canvas or click)"));
    const list = await screen.findByRole("list", { name: "Workflow checks" });
    expect(within(list).getByText(/No trigger/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Save$/ }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalled());
  });

  it("WFL-09 picks a saved prompt by id and hides the free-text box", async () => {
    await openNew();
    fireEvent.click(screen.getByTitle("Add RAG Query (drag to canvas or click)"));
    // positive control: free text offered while "Write my own" is selected
    expect(await screen.findByLabelText("Your prompt")).toBeInTheDocument();
    const pick = screen.getByLabelText("Prompt") as HTMLSelectElement;
    await waitFor(() => expect(pick.options.length).toBe(2));
    fireEvent.change(pick, { target: { value: "p1" } });
    expect(screen.queryByLabelText("Your prompt")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Save$/ }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalled());
    const node = api.createWorkflow.mock.calls[0][0].definition.nodes[0];
    expect(node.config.prompt_id).toBe("p1");
    expect(node.config.prompt_name).toBe("Use-of-Force Policy Review");
  });

  it("WFL-10 the Condition step records what decides it", async () => {
    await openNew();
    fireEvent.click(screen.getByTitle("Add Classify (drag to canvas or click)"));
    fireEvent.click(screen.getByTitle("Add Condition (drag to canvas or click)"));
    const decide = (await screen.findByLabelText("Decide based on")) as HTMLSelectElement;
    expect(within(decide).getByRole("option", { name: "Classify" })).toBeInTheDocument();
    fireEvent.change(decide, { target: { value: "n1" } });
    fireEvent.change(screen.getByLabelText("Branch labels (comma-separated)"), { target: { value: "High risk, Low risk" } });
    fireEvent.change(screen.getByLabelText(/“High risk” when the value is/), { target: { value: "High" } });
    fireEvent.click(screen.getByRole("button", { name: /Save$/ }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalled());
    const cond = api.createWorkflow.mock.calls[0][0].definition.nodes.find(
      (n: { type: string }) => n.type === "condition");
    expect(cond.config.decide_on).toBe("n1");
    expect(cond.config.branch_values).toEqual({ "High risk": "High" });
  });
});

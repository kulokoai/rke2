/**
 * WP-W1 pins — Workflow Builder (authoring only).
 *
 * 1. Graph model round-trip: the §6.1 "Compliance Review Agent" graph
 *    serialises and deserialises faithfully (what Save sends is what
 *    load restores), and the pure ops (add/connect/remove) behave.
 * 2. Palette completeness: exactly the twelve wireframe node types in
 *    the three groups, and each renders in the palette.
 * 3. Deploy is HONESTLY stubbed (W1-α): visible, disabled, with the
 *    "execution not yet available" message — pinned so no later change
 *    can silently turn it into a fake-success button.
 * 4. No authoring surface without agent.create (reflection only — the
 *    server enforces regardless).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WorkflowBuilderScreen } from "@/components/workflows/WorkflowBuilderScreen";
import {
  NODE_CATALOG, WF_GROUPS, addNode, connect, deserialize, emptyDefinition,
  removeNode, serialize, setEdgeLabel, updateNode,
} from "@/lib/workflows/graph";

const mockAuth = vi.hoisted(() => ({ perms: new Set<string>() }));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({
    me: { clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" } },
    permissions: mockAuth.perms,
    hasPerm: (slug: string) => mockAuth.perms.has(slug),
    refresh: async () => {},
    status: "authenticated"
  })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listWorkflows: vi.fn(async () => ({ workflows: [] })),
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

describe("workflow graph model (WP-W1 §6.1 round-trip)", () => {
  it("builds and round-trips the Compliance Review Agent graph", () => {
    let def = emptyDefinition();
    const ids: string[] = [];
    for (const [type, x, y] of [
      ["new_document", 130, 80], ["rag_query", 330, 160], ["classify", 510, 255],
      ["condition", 510, 340], ["human_checkpoint", 270, 375], ["route_to_user", 680, 370],
    ] as const) {
      const r = addNode(def, type, x, y);
      def = r.def;
      ids.push(r.id);
    }
    def = updateNode(def, ids[1], {
      config: {
        prompt: "Use-of-Force Policy Review", guardrail_threshold: 72, top_k: 8,
        classification_code: "PROTECTED_B"
      }
    });
    def = updateNode(def, ids[3], { config: { branches: "High risk, Low risk" } });
    def = connect(def, ids[0], ids[1]);
    def = connect(def, ids[1], ids[2]);
    def = connect(def, ids[2], ids[3]);
    def = connect(def, ids[3], ids[4]);
    def = connect(def, ids[3], ids[5]);
    def = setEdgeLabel(def, ids[3], ids[4], "High risk");

    expect(def.nodes).toHaveLength(6);
    expect(def.edges).toHaveLength(5);
    expect(def.edges.find((e) => e.from === ids[3] && e.to === ids[4])?.label).toBe("High risk");

    // The round-trip IS the save/load contract.
    const restored = deserialize(serialize(def));
    expect(restored).toEqual(def);

    // Self-edges and duplicates refuse; node removal sweeps its edges.
    expect(connect(def, ids[1], ids[1])).toEqual(def);
    expect(connect(def, ids[0], ids[1])).toEqual(def);
    const pruned = removeNode(def, ids[3]);
    expect(pruned.nodes).toHaveLength(5);
    expect(pruned.edges).toHaveLength(2);
  });

  it("catalog holds exactly the twelve wireframe types in three groups", () => {
    expect(NODE_CATALOG).toHaveLength(12);
    expect(WF_GROUPS).toEqual(["Triggers", "AI Actions", "Control"]);
    for (const group of WF_GROUPS) {
      expect(NODE_CATALOG.filter((s) => s.group === group)).toHaveLength(4);
    }
  });
});

describe("WorkflowBuilderScreen (WP-W1)", () => {
  beforeEach(() => {
    mockAuth.perms = new Set();
  });

  it("shows no authoring surface without agent.create", () => {
    render(<WorkflowBuilderScreen />);
    expect(screen.getByText(/do not have workflow authoring permission/i)).toBeInTheDocument();
    expect(screen.queryByText("+ New workflow")).not.toBeInTheDocument();
  });

  it("renders all twelve palette nodes and the honest Deploy stub", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<WorkflowBuilderScreen />);
    fireEvent.click(await screen.findByText("+ New workflow"));

    await waitFor(() => {
      expect(screen.getByTestId("wf-canvas")).toBeInTheDocument();
    });
    for (const spec of NODE_CATALOG) {
      expect(screen.getByTitle(`Add ${spec.title} (drag to canvas or click)`)).toBeInTheDocument();
    }

    // W1-α pin: Deploy present, DISABLED, and says why — never a silent
    // no-op or fake success.
    const deploy = screen.getByRole("button", { name: /deploy/i });
    expect(deploy).toBeDisabled();
    expect(deploy).toHaveAttribute("title", expect.stringMatching(/not yet available/i));
    expect(screen.getByText("execution not yet available")).toBeInTheDocument();
  });

  it("click-placing a palette node puts it on the canvas with a config panel", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<WorkflowBuilderScreen />);
    fireEvent.click(await screen.findByText("+ New workflow"));
    fireEvent.click(await screen.findByTitle("Add RAG Query (drag to canvas or click)"));

    await waitFor(() => {
      expect(screen.getByText("🔍 RAG Query — Configuration")).toBeInTheDocument();
    });
    // W1-γ: the scoped node offers data-scope capture in its config.
    expect(screen.getByLabelText("Classification context")).toBeInTheDocument();
    // WP-AC4a: changed on purpose — the picker says "Labels".
    expect(screen.getByText("No labels available to you.")).toBeInTheDocument();
  });
});

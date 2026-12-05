/**
 * WP-B3 pins — Agent Studio.
 *
 * 1. Per-surface gating (LOCKED nuance): agent.run shows run/read, not
 *    manage; agent.create shows manage, not run; neither shows no agent UI.
 *    The server enforces regardless — these pin the REFLECTION.
 * 2. The ceiling picker NEVER offers a level above the caller's clearance.
 * 3. The progress state machine derives only from the server's run row.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AgentStudioScreen } from "@/components/agents/AgentStudioScreen";
import { agentLevelList, ceilingOptions, runProgressLine } from "@/lib/agents/runProgress";
import { createAgent, type AgentRunDetail } from "@/lib/api/agentClient";

const mockAuth = vi.hoisted(() => ({
  perms: new Set<string>(),
  // WP-AC3b: classifications marked hidden (Q-26) for the hidden-level test.
  hidden: new Set<string>(),
  me: {
    clearance: { code: "PROTECTED_A", rank: 1, display_label: "Protected A" },
    // WP-AC3a: mechanism changed on purpose — the picker reads the held set.
    levels: [
      { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" },
      { code: "PROTECTED_A", rank: 1, display_label: "Protected A" }
    ]
  }
}));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({
    me: mockAuth.me,
    permissions: mockAuth.perms,
    hasPerm: (slug: string) => mockAuth.perms.has(slug),
    refresh: async () => {},
    status: "authenticated"
  })
}));

vi.mock("@/lib/api/agentClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listAgents: vi.fn(async () => ({ agents: [] })),
  listRuns: vi.fn(async () => ({ runs: [] })),
  createAgent: vi.fn(async () => ({ id: "new", clearance: { code: "PROTECTED_A", rank: 1, display_label: "Protected A" } }))
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async () => ({
    classifications: [
      { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified", description: null },
      { rank: 1, code: "PROTECTED_A", display_label: "Protected A", description: null },
      { rank: 2, code: "PROTECTED_B", display_label: "Protected B", description: null },
      { rank: 3, code: "PROTECTED_C", display_label: "Protected C", description: null }
    ].map((r) => ({ ...r, hidden: mockAuth.hidden.has(r.code) })),
    levels: ["UNCLASSIFIED", "PROTECTED_A"], // WP-AC3a: mechanism changed on purpose
    default_code: "PROTECTED_A",
    can_downgrade: false
  }))
}));

describe("Agent Studio per-surface gating (WP-B3)", () => {
  beforeEach(() => {
    mockAuth.perms = new Set();
    mockAuth.hidden = new Set();
    vi.mocked(createAgent).mockClear();
  });

  it("shows no agent UI with neither slug", async () => {
    render(<AgentStudioScreen />);
    expect(await screen.findByText(/do not have access to research agents/i)).toBeInTheDocument();
    expect(screen.queryByText(/Run a research agent/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Manage agents/)).not.toBeInTheDocument();
  });

  it("agent.run only: run surface without manage controls", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    render(<AgentStudioScreen />);
    expect(await screen.findByText(/Run a research agent/)).toBeInTheDocument();
    expect(screen.queryByText(/Manage agents/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Create agent/)).not.toBeInTheDocument();
  });

  it("agent.create only: manage surface without the run surface", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    expect(await screen.findByText(/Manage agents/)).toBeInTheDocument();
    expect(screen.queryByText(/Run a research agent/)).not.toBeInTheDocument();
  });

  // WP-AC3b: changed on purpose — the single ceiling select became level
  // chips (a set). The cap is the same: only levels the caller holds.
  it("level chips offer NO level the caller does not hold", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    await screen.findByText(/Manage agents/);
    await waitFor(() => {
      expect(screen.getByLabelText("Protected A")).toBeInTheDocument();
    });
    expect(screen.queryByLabelText("Protected B")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Protected C")).not.toBeInTheDocument();
  });

  it("WP-AC3b: the agent chips send `levels` (exactly the ticked set)", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    mockAuth.me.levels = [
      { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" },
      { code: "PROTECTED_A", rank: 1, display_label: "Protected A" },
      { code: "PROTECTED_B", rank: 2, display_label: "Protected B" }
    ];
    try {
      render(<AgentStudioScreen />);
      await screen.findByText(/Manage agents/);
      const b = (await screen.findByLabelText("Protected B")) as HTMLInputElement;
      const a = screen.getByLabelText("Protected A") as HTMLInputElement;
      // the default is the most sensitive held level, as the server's
      await waitFor(() => expect(b.checked).toBe(true));
      expect(a.checked).toBe(false);
      // the lowest level is everyone's: ticked and fixed
      expect((screen.getByLabelText("Unclassified") as HTMLInputElement).disabled).toBe(true);
      fireEvent.click(a);
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Desk" } });
      fireEvent.click(screen.getByRole("button", { name: "+ Create agent" }));
      await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
      const body = vi.mocked(createAgent).mock.calls[0][0];
      expect(body.levels).toEqual(["PROTECTED_A", "PROTECTED_B"]);
      expect(body.clearance_code).toBeUndefined();
    } finally {
      mockAuth.me.levels = [
        { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" },
        { code: "PROTECTED_A", rank: 1, display_label: "Protected A" }
      ];
    }
  });

  it("WP-AC3b: B without A is sent as is, with no warning", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    mockAuth.me.levels = [
      { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" },
      { code: "PROTECTED_A", rank: 1, display_label: "Protected A" },
      { code: "PROTECTED_B", rank: 2, display_label: "Protected B" }
    ];
    try {
      render(<AgentStudioScreen />);
      await screen.findByText(/Manage agents/);
      const b = (await screen.findByLabelText("Protected B")) as HTMLInputElement;
      await waitFor(() => expect(b.checked).toBe(true));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Desk" } });
      fireEvent.click(screen.getByRole("button", { name: "+ Create agent" }));
      await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
      expect(vi.mocked(createAgent).mock.calls[0][0].levels).toEqual(["PROTECTED_B"]);
      expect(screen.queryByText(/intended|but not|skip/i)).toBeNull();
    } finally {
      mockAuth.me.levels = [
        { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" },
        { code: "PROTECTED_A", rank: 1, display_label: "Protected A" }
      ];
    }
  });

  it("WP-AC3b: a hidden level is not offered as an agent chip", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    mockAuth.hidden = new Set(["PROTECTED_A"]);
    render(<AgentStudioScreen />);
    await screen.findByText(/Manage agents/);
    // positive control: the visible held level is there
    await waitFor(() => expect(screen.getByLabelText("Unclassified")).toBeInTheDocument());
    expect(screen.queryByLabelText("Protected A")).not.toBeInTheDocument();
  });
});

describe("ceilingOptions (the picker cap, pure)", () => {
  const ladder = [
    { rank: 3, code: "PROTECTED_C", display_label: "C", description: null },
    { rank: 0, code: "UNCLASSIFIED", display_label: "U", description: null },
    { rank: 2, code: "PROTECTED_B", display_label: "B", description: null },
    { rank: 1, code: "PROTECTED_A", display_label: "A", description: null }
  ];

  // WP-AC3a: mechanism changed on purpose — the cap takes the held SET of
  // codes, not a rank. The nested sets below give the same options as before.
  it("caps at own rank and sorts ascending", () => {
    expect(ceilingOptions(ladder, ["UNCLASSIFIED", "PROTECTED_A"]).map((r) => r.code)).toEqual(["UNCLASSIFIED", "PROTECTED_A"]);
  });

  it("rank 0 sees only Unclassified; rank 3 sees the whole ladder", () => {
    expect(ceilingOptions(ladder, ["UNCLASSIFIED"]).map((r) => r.code)).toEqual(["UNCLASSIFIED"]);
    expect(ceilingOptions(ladder, ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B", "PROTECTED_C"])).toHaveLength(4);
  });

  it("WP-AC3a: a non-nested held set offers exactly what is held", () => {
    expect(ceilingOptions(ladder, ["PROTECTED_B", "UNCLASSIFIED"]).map((r) => r.code)).toEqual(["UNCLASSIFIED", "PROTECTED_B"]);
  });

  it("WP-AC3b: a hidden level is never offered, even when held", () => {
    const withHidden = ladder.map((r) => ({ ...r, hidden: r.code === "PROTECTED_A" }));
    expect(ceilingOptions(withHidden, ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"]).map((r) => r.code)).toEqual([
      "UNCLASSIFIED",
      "PROTECTED_B"
    ]);
  });
});

describe("agentLevelList (WP-AC3b, the agent's set for its chips)", () => {
  const ladder = [
    { rank: 0, code: "U", display_label: "Unclassified", description: null },
    { rank: 1, code: "PA", display_label: "Protected A", description: null },
    { rank: 2, code: "PB", display_label: "Protected B", description: null }
  ];
  const clearance = { code: "PB", rank: 2, display_label: "Protected B" };

  it("names every level the agent holds, rank order, without the lowest", () => {
    expect(agentLevelList({ levels: ["PB", "U", "PA"], clearance }, ladder).map((l) => l.display_label)).toEqual([
      "Protected A",
      "Protected B"
    ]);
  });

  it("B without A names B only; the lowest alone is named", () => {
    expect(agentLevelList({ levels: ["U", "PB"], clearance }, ladder).map((l) => l.code)).toEqual(["PB"]);
    expect(agentLevelList({ levels: ["U"], clearance: { code: "U", rank: 0, display_label: "Unclassified" } }, ladder)
      .map((l) => l.code)).toEqual(["U"]);
  });

  it("falls back to the single clearance when the row has no levels", () => {
    expect(agentLevelList({ clearance }, ladder).map((l) => l.code)).toEqual(["PB"]);
  });
});

describe("runProgressLine (state machine from the server's run row)", () => {
  const base: AgentRunDetail = {
    id: "r", agent_id: "a", question: "q", plan: null, status: "running",
    sub_questions_used: 0, retrievals_used: 0, bounds_hit: {}, error: null,
    effective_clearance: { code: "PROTECTED_A", rank: 1, display_label: "Protected A" },
    brief_classification: null, has_brief: false, findings: null,
    findings_withheld: false, started_at: "", finished_at: null
  };

  it("planning until the plan lands", () => {
    expect(runProgressLine(base)).toBe("Planning…");
  });

  it("gathering N of M while sub-questions complete", () => {
    const run = { ...base, plan: { sub_questions: ["a", "b", "c"] }, sub_questions_used: 1 };
    expect(runProgressLine(run)).toBe("Gathering 2 of 3…");
  });

  it("synthesizing once all sub-questions are gathered but status is running", () => {
    const run = { ...base, plan: { sub_questions: ["a", "b"] }, sub_questions_used: 2 };
    expect(runProgressLine(run)).toBe("Synthesizing…");
  });

  it("terminal states are legible, partial named as partial", () => {
    expect(runProgressLine({ ...base, status: "completed" })).toBe("Completed");
    expect(runProgressLine({ ...base, status: "partial" })).toMatch(/partial/);
    expect(runProgressLine({ ...base, status: "failed", error: "boom" })).toMatch(/Failed — boom/);
  });
});

/**
 * UI gap audit (PRM) — Agent Studio.
 *
 * PRM-01 edit an agent · PRM-02 cancel a run · PRM-11 run details/resume ·
 * PRM-12 labels, not codes · PRM-14 model choice · PRM-15 confirm Disable ·
 * PRM-16 limits in words + inline validation · PRM-17 brief chip colour ·
 * PRM-18 empty "My runs".
 *
 * The server enforces every rule; these pin what the screen shows and sends.
 * Each negative check has a positive control beside it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AgentRecord, AgentRunDetail, AgentRunSummary } from "@/lib/api/agentClient";

const mockAuth = vi.hoisted(() => ({
  perms: new Set<string>(),
  me: {
    clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" },
    // WP-AC3a: mechanism changed on purpose — the ceiling picker reads the held set.
    levels: [
      { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" },
      { code: "PROTECTED_A", rank: 1, display_label: "Protected A" },
      { code: "PROTECTED_B", rank: 2, display_label: "Protected B" }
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

const api = vi.hoisted(() => ({
  agents: [] as unknown[],
  runs: [] as unknown[],
  run: null as unknown,
  listAgents: vi.fn(),
  listRuns: vi.fn(),
  createAgent: vi.fn(),
  updateAgent: vi.fn(),
  getRun: vi.fn(),
  cancelRun: vi.fn(),
  startRun: vi.fn()
}));
vi.mock("@/lib/api/agentClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listAgents: api.listAgents,
  listRuns: api.listRuns,
  createAgent: api.createAgent,
  updateAgent: api.updateAgent,
  getRun: api.getRun,
  cancelRun: api.cancelRun,
  startRun: api.startRun
}));
vi.mock("@/lib/notifications/agentRuns", () => ({ watchAgentRun: vi.fn() }));
vi.mock("@/lib/chat/useCatalogModels", () => ({
  useCatalogModels: () => ({
    models: [
      { tag: "llama3:8b", name: "Llama 3", purpose: "chat", is_default: true },
      { tag: "bge-reranker", name: "Reranker", purpose: "reranker", is_default: false }
    ],
    loaded: true,
    defaultTag: "llama3:8b"
  })
}));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: vi.fn(async () => ({
    classifications: [
      { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified", description: null },
      { rank: 1, code: "PROTECTED_A", display_label: "Protected A", description: null },
      { rank: 2, code: "PROTECTED_B", display_label: "Protected B", description: null },
      { rank: 3, code: "PROTECTED_C", display_label: "Protected C", description: null }
    ],
    levels: ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"], default_code: "PROTECTED_B", // WP-AC3a: held set replaces ceiling
    can_downgrade: false
  }))
}));

import { AgentStudioScreen } from "@/components/agents/AgentStudioScreen";

const AGENT: AgentRecord = {
  id: "a1",
  name: "Major Crimes Researcher",
  description: "Searches case files",
  clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" },
  model_tag: null,
  bounds: { max_sub_questions: 6, max_retrievals: 8 },
  enabled: true,
  created_by: { username: "insp", display_name: "Inspector" },
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z"
};

const RUN: AgentRunSummary = {
  id: "r1",
  question: "What happened on Elm St?",
  status: "completed",
  agent_name: AGENT.name,
  effective_clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" },
  brief_classification: "PROTECTED_A",
  brief_rank: 1,
  brief_label: "Protected A",
  error: null,
  has_brief: true,
  started_at: "2026-10-06T09:40:00Z",
  finished_at: "2026-10-06T09:44:30Z"
};

const DETAIL: AgentRunDetail = {
  id: "r1", agent_id: "a1", question: RUN.question,
  plan: { sub_questions: ["Who reported it?", "When?"] }, status: "running",
  sub_questions_used: 1, retrievals_used: 1, bounds_hit: {}, error: null,
  effective_clearance: { code: "PROTECTED_B", rank: 2, display_label: "Protected B" },
  brief_classification: null, has_brief: false, findings: null,
  findings_withheld: false, started_at: RUN.started_at, finished_at: null
};

beforeEach(() => {
  vi.restoreAllMocks();
  mockAuth.perms = new Set();
  api.agents = [AGENT];
  api.runs = [];
  api.run = DETAIL;
  api.listAgents.mockImplementation(async () => ({ agents: api.agents }));
  api.listRuns.mockImplementation(async () => ({ runs: api.runs }));
  api.createAgent.mockReset().mockImplementation(async () => ({ id: "new", clearance: AGENT.clearance }));
  api.updateAgent.mockReset().mockImplementation(async () => ({ ok: true }));
  api.getRun.mockReset().mockImplementation(async () => api.run);
  api.cancelRun.mockReset().mockImplementation(async () => ({ ok: true, cancelled: true, status: "failed" }));
});

describe("PRM-01 — edit an agent", () => {
  it("Edit opens the same form, pre-filled, and saves only what changed", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = await screen.findByTestId("agent-edit-form");
    const desc = within(form).getByLabelText("Description") as HTMLInputElement;
    expect(desc.value).toBe("Searches case files");
    fireEvent.change(desc, { target: { value: "Searches PB case files" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateAgent).toHaveBeenCalledTimes(1));
    expect(api.updateAgent).toHaveBeenCalledWith("a1", { description: "Searches PB case files" });
    expect(api.createAgent).not.toHaveBeenCalled();
  });

  // WP-AC3b: changed on purpose — the ceiling select became level chips.
  it("the edit level chips still offer nothing the editor does not hold", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = await screen.findByTestId("agent-edit-form");
    await waitFor(() => expect(within(form).getByLabelText("Protected B")).toBeTruthy());
    // the agent's current set (no `levels` on the row: its clearance) is ticked
    expect((within(form).getByLabelText("Protected B") as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByLabelText("Protected A") as HTMLInputElement).checked).toBe(false);
    expect(within(form).queryByLabelText("Protected C")).toBeNull();
  });

  it("WP-AC3b: changing the ticked levels sends `levels`, and only then", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = await screen.findByTestId("agent-edit-form");
    fireEvent.click(await within(form).findByLabelText("Protected A"));
    fireEvent.click(within(form).getByLabelText("Protected B"));
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateAgent).toHaveBeenCalledTimes(1));
    expect(api.updateAgent).toHaveBeenCalledWith("a1", { levels: ["PROTECTED_A"] });
  });
});

describe("PRM-14 — model choice", () => {
  it("offers only chat models the author may use, default first, and sends the pick", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    await screen.findByText("Major Crimes Researcher");
    const select = screen.getByLabelText("Model") as HTMLSelectElement;
    const labels = Array.from(select.options).map((o) => o.textContent);
    expect(labels).toEqual(["Each user's default model", "Llama 3 (llama3:8b)"]);
    expect(labels.join()).not.toContain("Reranker");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New one" } });
    fireEvent.change(select, { target: { value: "llama3:8b" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Create agent" }));
    await waitFor(() => expect(api.createAgent).toHaveBeenCalled());
    expect(api.createAgent.mock.calls[0][0].model_tag).toBe("llama3:8b");
  });
});

describe("PRM-15 — confirm Disable", () => {
  it("declining the confirm leaves the agent enabled; accepting disables it", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AgentStudioScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable" }));
    expect(confirm.mock.calls[0][0]).toMatch(/disappears from everyone's Run picker/);
    expect(api.updateAgent).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(api.updateAgent).toHaveBeenCalledWith("a1", { enabled: false }));
  });

  it("Enable needs no confirm", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    api.agents = [{ ...AGENT, enabled: false }];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AgentStudioScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Enable" }));
    await waitFor(() => expect(api.updateAgent).toHaveBeenCalledWith("a1", { enabled: true }));
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("PRM-16 — limits in words, validated inline", () => {
  it("shows limits as words, not 6q/8r", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    expect(await screen.findByText("6 sub-questions · 8 searches")).toBeTruthy();
    expect(screen.queryByText(/6q/)).toBeNull();
  });

  it("an out-of-range limit is refused in the form, not silently replaced", async () => {
    mockAuth.perms = new Set(["agent.create"]);
    render(<AgentStudioScreen />);
    await screen.findByText("Major Crimes Researcher");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "X" } });
    const create = screen.getByRole("button", { name: "+ Create agent" });
    expect((create as HTMLButtonElement).disabled).toBe(false); // positive control
    fireEvent.change(screen.getByLabelText(/Max sub-questions/), { target: { value: "20" } });
    expect(screen.getByRole("alert").textContent).toMatch(/1 to 10/);
    expect((create as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Max sub-questions/), { target: { value: "0" } });
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});

describe("PRM-12 — the run picker explains the agent", () => {
  // WP-AC3b: changed on purpose — an agent holds a SET of levels, so "reads up
  // to X" / "the lower of X and yours" became "reads X, Y" / "both hold".
  it("uses display labels and shows the description and the 'both hold' rule", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    api.agents = [{ ...AGENT, levels: ["UNCLASSIFIED", "PROTECTED_B"] }];
    render(<AgentStudioScreen />);
    const option = await screen.findByRole("option", { name: /Major Crimes Researcher/ });
    await waitFor(() => expect(option.textContent).toContain("reads Protected B"));
    expect(option.textContent).not.toContain("ceiling");
    expect(screen.queryByTestId("agent-about")).toBeNull();
    fireEvent.change(screen.getByLabelText("Agent"), { target: { value: "a1" } });
    const about = screen.getByTestId("agent-about").textContent ?? "";
    expect(about).toContain("Searches case files");
    expect(about).toContain("This agent reads Protected B.");
    expect(about).toMatch(/only the levels both this agent and you\s+hold/);
  });
});

describe("PRM-18 / PRM-17 / PRM-11 — My runs", () => {
  it("is shown with an empty state when there are no runs", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    render(<AgentStudioScreen />);
    expect(await screen.findByText("No runs yet — your runs appear here.")).toBeTruthy();
  });

  it("colours the brief chip by the brief's own level, and shows started/duration", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    api.runs = [RUN];
    render(<AgentStudioScreen />);
    const chip = await screen.findByText("Protected A");
    expect(chip.className).toContain("k-chip-blue"); // brief rank 1, run rank 2 (gold)
    expect(chip.className).not.toContain("k-chip-gold");
    expect(screen.getByText("Started")).toBeTruthy();
    expect(screen.getByText("4m 30s")).toBeTruthy();
  });

  it("Details opens any run, including a failed one with its reason", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    api.runs = [{ ...RUN, status: "failed", has_brief: false, brief_classification: null, error: "planner produced no sub-questions" }];
    api.run = { ...DETAIL, status: "failed", error: "planner produced no sub-questions", finished_at: RUN.finished_at };
    render(<AgentStudioScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "Details" }));
    const detail = await screen.findByTestId("run-detail");
    expect(detail.textContent).toContain("Failed — planner produced no sub-questions");
    expect(detail.textContent).toContain("Who reported it?");
  });

  it("resumes progress for a run still going when the page opens", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    api.runs = [{ ...RUN, status: "running", finished_at: null, has_brief: false, brief_classification: null }];
    render(<AgentStudioScreen />);
    await waitFor(() => expect(api.getRun).toHaveBeenCalledWith("r1"));
    expect((await screen.findByTestId("active-run")).textContent).toContain("Gathering 2 of 2");
  });
});

describe("PRM-02 — cancel a run", () => {
  it("a running run can be cancelled; a finished one offers no Cancel", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    api.runs = [{ ...RUN, status: "running", finished_at: null, has_brief: false, brief_classification: null }];
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AgentStudioScreen />);
    const active = await screen.findByTestId("active-run");
    expect(active.textContent).toContain("Running at Protected B");
    api.run = { ...DETAIL, status: "failed", error: "cancelled by user", finished_at: RUN.finished_at };
    fireEvent.click(within(active).getByRole("button", { name: "Cancel run" }));
    await waitFor(() => expect(api.cancelRun).toHaveBeenCalledWith("r1"));
    await waitFor(() =>
      expect(screen.getByTestId("active-run").textContent).toContain("Failed — cancelled by user")
    );
    expect(within(screen.getByTestId("active-run")).queryByRole("button", { name: "Cancel run" })).toBeNull();
  });

  it("declining the confirm does not cancel", async () => {
    mockAuth.perms = new Set(["agent.run"]);
    api.runs = [{ ...RUN, status: "running", finished_at: null, has_brief: false, brief_classification: null }];
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AgentStudioScreen />);
    const active = await screen.findByTestId("active-run");
    fireEvent.click(await within(active).findByRole("button", { name: "Cancel run" }));
    expect(api.cancelRun).not.toHaveBeenCalled();
  });
});

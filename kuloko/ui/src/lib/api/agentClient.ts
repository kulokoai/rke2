// WP-B3 — research-agent client (kuloko-api /api/agents). The server
// enforces BOTH axes on every call — agent.create / agent.run slugs, the
// ceiling ≤ creator rule, and min(ceiling, invoker) at run — this client is
// convenience only. All requests go through cp() (the ONE request wrapper:
// CSRF header, 401 redirect, ApiError shaping — the WP2a lesson).

import { cp, cpText, ApiError } from "@/lib/api/controlPlane";
import type { Clearance } from "@/lib/api/controlPlane";
import { termsNow } from "@/lib/terms";

export type AgentBounds = {
  max_sub_questions?: number;
  max_retrievals?: number;
  max_minutes?: number;
};

export type AgentRecord = {
  id: string;
  name: string;
  description: string | null;
  // Display: the most sensitive level in `levels`.
  clearance: Clearance;
  // WP-AC3b (γ): the agent's level SET (codes, rank order). A run reads the
  // levels both the agent and the person running it hold.
  levels?: string[];
  model_tag: string | null;
  bounds: AgentBounds;
  enabled: boolean;
  created_by: { username: string | null; display_name: string | null };
  created_at: string;
  updated_at: string;
};

export type AgentRunSummary = {
  id: string;
  question: string;
  status: "running" | "completed" | "partial" | "failed";
  agent_name: string;
  effective_clearance: Clearance;
  brief_classification: string | null;
  // PRM-17: the brief's own level, so its chip is coloured by it (older API: absent).
  brief_rank?: number | null;
  brief_label?: string | null;
  // PRM-11: why a failed run failed, readable from the history.
  error?: string | null;
  has_brief: boolean;
  started_at: string;
  finished_at: string | null;
};

export type AgentRunDetail = {
  id: string;
  agent_id: string;
  question: string;
  plan: { sub_questions: string[]; kinds?: string[] } | null;
  status: "running" | "completed" | "partial" | "failed";
  sub_questions_used: number;
  retrievals_used: number;
  bounds_hit: Record<string, boolean>;
  error: string | null;
  effective_clearance: Clearance;
  brief_classification: string | null;
  has_brief: boolean;
  findings: unknown | null;
  findings_withheld: boolean;
  started_at: string;
  finished_at: string | null;
};

export const listAgents = () =>
  cp<{ agents: AgentRecord[] }>("/api/agents");

export const createAgent = (body: {
  name: string;
  description?: string;
  clearance_code?: string;
  // WP-AC3b (γ): the level set; wins over clearance_code. Each must be held.
  levels?: string[];
  // PRM-14: omit for "each user's default model".
  model_tag?: string;
  bounds?: AgentBounds;
}) => cp<{ id: string; clearance: Clearance }>("/api/agents", {
  method: "POST",
  body: JSON.stringify(body)
});

export const updateAgent = (
  id: string,
  body: Partial<{
    name: string;
    description: string;
    clearance_code: string;
    levels: string[];
    // PRM-14: "" clears the pin back to each user's default model.
    model_tag: string;
    bounds: AgentBounds;
    enabled: boolean;
  }>
) => cp<{ ok: boolean }>(`/api/agents/${id}`, {
  method: "PATCH",
  body: JSON.stringify(body)
});

// PRM-02: stop a run in progress (owner or agent manager; idempotent).
export const cancelRun = (runId: string) =>
  cp<{ ok: boolean; cancelled: boolean; status: string }>(
    `/api/agents/runs/${runId}/cancel`,
    { method: "POST" }
  );

export const startRun = (agentId: string, question: string) =>
  cp<{ run_id: string; effective_clearance: Clearance }>(
    `/api/agents/${agentId}/run`,
    { method: "POST", body: JSON.stringify({ question }) }
  );

export const getRun = (runId: string) =>
  cp<AgentRunDetail>(`/api/agents/runs/${runId}`);

export const listRuns = () =>
  cp<{ runs: AgentRunSummary[] }>("/api/agents/runs");

// The brief is the server's own self-contained HTML document — fetched
// authenticated and rendered VERBATIM (sandboxed iframe srcdoc), so the
// in-app view matches the download byte-for-byte. 404 covers both
// "no brief" and the no-oracle clearance refusal; the caller renders that
// gracefully.
export async function fetchBriefHtml(runId: string): Promise<string> {
  try {
    return await cpText(`/api/agents/runs/${runId}/brief`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      throw new Error(
        `Brief not available — it may be ${termsNow().notVisibleToYou}.`
      );
    }
    throw error;
  }
}

export const briefDownloadUrl = (runId: string) =>
  `/api/agents/runs/${runId}/brief`;

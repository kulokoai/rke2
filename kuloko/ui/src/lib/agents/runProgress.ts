// WP-B3 — pure helpers for the Agent Studio screen. Kept DOM-free so the
// progress state machine and the ceiling-picker cap are unit-testable.

import type { ClassificationRung } from "@/lib/api/controlPlane";
import type { AgentRunDetail } from "@/lib/api/agentClient";
import { visibleLevels } from "@/lib/levels";

/**
 * The polled progress line: planning → gathering N of M → synthesizing →
 * terminal. Derived ONLY from the run row the server returns — the UI
 * invents nothing.
 */
export function runProgressLine(run: AgentRunDetail): string {
  if (run.status === "failed") {
    return `Failed — ${run.error ?? "see the audit log"}`;
  }
  if (run.status === "completed") return "Completed";
  if (run.status === "partial") {
    return "Completed (partial — a run bound was hit; see the brief's coverage line)";
  }
  // status === "running"
  const planned = run.plan?.sub_questions?.length ?? 0;
  if (!planned) return "Planning…";
  if (run.sub_questions_used < planned) {
    return `Gathering ${Math.min(run.sub_questions_used + 1, planned)} of ${planned}…`;
  }
  return "Synthesizing…";
}

// The server's own bound defaults and caps (agent.py BOUND_DEFAULTS/CAPS).
// Display and client-side validation only; the server re-validates.
export const BOUND_DEFAULTS = { max_sub_questions: 6, max_retrievals: 8, max_minutes: 15 };
export const BOUND_CAPS = { max_sub_questions: 10, max_retrievals: 12 };

/** PRM-16: "6 sub-questions · 8 searches" instead of "6q/8r". */
export function boundsSummary(bounds: {
  max_sub_questions?: number;
  max_retrievals?: number;
}): string {
  const q = bounds.max_sub_questions ?? BOUND_DEFAULTS.max_sub_questions;
  const r = bounds.max_retrievals ?? BOUND_DEFAULTS.max_retrievals;
  return `${q} sub-question${q === 1 ? "" : "s"} · ${r} search${r === 1 ? "" : "es"}`;
}

/**
 * PRM-16: inline validation for the limits inputs. The old form turned 0 or
 * a blank into the default silently (`Number(x) || default`) and let 20
 * through to a raw server error. Returns an error sentence, or null.
 */
export function boundsError(subQ: string, retr: string): string | null {
  const check = (raw: string, cap: number, what: string) => {
    const n = Number(raw);
    if (!raw.trim() || !Number.isInteger(n) || n < 1 || n > cap) {
      return `${what} must be a whole number from 1 to ${cap}.`;
    }
    return null;
  };
  return (
    check(subQ, BOUND_CAPS.max_sub_questions, "Sub-questions") ??
    check(retr, BOUND_CAPS.max_retrievals, "Searches")
  );
}

/** PRM-11: how long a run took (or has been going). */
export function runDuration(startedAt: string, finishedAt: string | null, now = Date.now()): string {
  const start = Date.parse(startedAt);
  const end = finishedAt ? Date.parse(finishedAt) : now;
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return "—";
  const secs = Math.round((end - start) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${String(secs % 60).padStart(2, "0")}s`;
}

/**
 * The ceiling picker's options: ONLY levels at or below the caller's own
 * clearance (the ceiling ≤ creator rule). The server re-enforces this on
 * every create/edit regardless — this cap is honesty in the UI, not the
 * gate.
 *
 * WP-AC3a (γ, ε): levels are a held SET, so "at or below the caller's
 * clearance" becomes "a level the caller holds". Today every held set is
 * nested, so the options are identical.
 */
export function ceilingOptions(
  ladder: ClassificationRung[],
  heldCodes: readonly string[]
): ClassificationRung[] {
  const held = new Set(heldCodes);
  // WP-AC3b (Q-26): a hidden level is never offered.
  return visibleLevels(ladder)
    .filter((rung) => held.has(rung.code))
    .sort((a, b) => a.rank - b.rank);
}

/**
 * WP-AC3b (γ): an agent's level SET as labelled levels, rank order, for its
 * chips and its picker line. Hidden levels are left out (Q-26). The lowest
 * level is everyone's, so it is named only when it is all the agent holds.
 * An agent row without `levels` falls back to its single `clearance`.
 */
export function agentLevelList(
  agent: { levels?: readonly string[]; clearance: { code: string; rank: number; display_label?: string | null } },
  ladder: readonly ClassificationRung[]
): Array<{ code: string; rank: number; display_label: string }> {
  const byCode = new Map(ladder.map((r) => [r.code, r]));
  const codes = agent.levels?.length ? agent.levels : [agent.clearance.code];
  const all = codes
    .map((code) => {
      const r = byCode.get(code);
      if (r) return r.hidden ? null : { code, rank: r.rank, display_label: r.display_label || code };
      return code === agent.clearance.code
        ? { code, rank: agent.clearance.rank, display_label: agent.clearance.display_label || code }
        : { code, rank: -1, display_label: code };
    })
    .filter((l): l is { code: string; rank: number; display_label: string } => l !== null)
    .sort((a, b) => a.rank - b.rank);
  const lowest = ladder.reduce<ClassificationRung | null>((low, r) => (!low || r.rank < low.rank ? r : low), null);
  const beyond = all.filter((l) => l.code !== lowest?.code);
  return beyond.length ? beyond : all;
}

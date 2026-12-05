/**
 * Agent runs in the notification area.
 *
 * A research run keeps going on the appliance after the user leaves Agent
 * Studio, but the screen's own poll stops when it unmounts — so without this
 * the only way to learn a run had finished was to go back and look. This
 * watcher is module-level: it polls the run to a terminal state wherever the
 * user is, and reports it once.
 *
 * Says no more than the run list on Agent Studio does: the agent's name and
 * the run's status. Never the question, the plan or the findings — those are
 * the brief's content, classified at the brief's level, and they stay on the
 * screen that is entitled to render them.
 */

import { getRun } from "@/lib/api/agentClient";
import { notify, updateNotification } from "@/lib/notifications/store";

const POLL_MS = 4000;
/** Stop asking after this long; the run is still on the appliance. */
const GIVE_UP_MS = 30 * 60 * 1000;

const watching = new Set<string>();

export function watchAgentRun(runId: string, agentName: string): void {
  if (watching.has(runId)) return;
  watching.add(runId);

  const id = notify({
    id: `agent-run-${runId}`,
    source: "agent",
    tone: "progress",
    title: `${agentName} is researching`,
    detail: "Running on the appliance. You can keep working.",
    href: "/agents"
  });
  const started = Date.now();

  const tick = async () => {
    try {
      const run = await getRun(runId);
      if (run.status === "running") {
        if (Date.now() - started > GIVE_UP_MS) {
          updateNotification(id, {
            tone: "info",
            title: `${agentName} is still running`,
            detail: "Open Agents for the latest status."
          });
          watching.delete(runId);
          return;
        }
        window.setTimeout(tick, POLL_MS);
        return;
      }
      watching.delete(runId);
      updateNotification(
        id,
        run.status === "completed"
          ? { tone: "success", title: `${agentName} finished`, detail: "The research brief is ready." }
          : run.status === "partial"
            ? { tone: "warning", title: `${agentName} finished with partial results`, detail: "Open Agents to review the brief." }
            : { tone: "error", title: `${agentName} did not finish`, detail: "Open Agents for details." }
      );
    } catch {
      // Transient failure (or the session ended, which signs the user out
      // and discards this page anyway): try again on the next tick.
      window.setTimeout(tick, POLL_MS);
    }
  };
  window.setTimeout(tick, POLL_MS);
}

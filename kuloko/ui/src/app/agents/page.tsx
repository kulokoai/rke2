import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { AgentStudioScreen } from "@/components/agents/AgentStudioScreen";

// WP-B3: Agent Studio — Phase B read-only research agents
// (kuloko-api-backed, /api/agents). Server-side slugs + clearance are the
// gate; this page only reflects them.
export default function AgentsPage() {
  return (
    <AppSidebarShell>
      <AgentStudioScreen />
    </AppSidebarShell>
  );
}

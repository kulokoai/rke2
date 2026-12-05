import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { WorkflowBuilderScreen } from "@/components/workflows/WorkflowBuilderScreen";

// WP-W1: Workflow Builder — definition AUTHORING only (kuloko-api-backed,
// /api/workflows, agent.create-gated server-side). No execution exists;
// Deploy is honestly stubbed. This page only reflects the server's gates.
export default function WorkflowsPage() {
  return (
    <AppSidebarShell>
      <WorkflowBuilderScreen />
    </AppSidebarShell>
  );
}

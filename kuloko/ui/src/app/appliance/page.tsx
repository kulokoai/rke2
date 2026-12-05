/**
 * Appliance status (WP-UX6-δ). Was the `/` landing page; Phase 2 moved it
 * here so Home can greet and start work. Tiles stay query-backed and
 * slug-gated — this is a route move, not a dashboard rewrite.
 */
import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { ApplianceDashboard } from "@/components/dashboard/ApplianceDashboard";

export default function AppliancePage() {
  return (
    <AppSidebarShell>
      <ApplianceDashboard />
    </AppSidebarShell>
  );
}

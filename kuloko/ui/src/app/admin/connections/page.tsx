import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { ConnectionsScreen } from "@/components/admin/ConnectionsScreen";

export default function AdminConnectionsPage() {
  return (
    <AppSidebarShell>
      <ConnectionsScreen />
    </AppSidebarShell>
  );
}

import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { GroupsScreen } from "@/components/admin/GroupsScreen";

export default function AdminGroupsPage() {
  return (
    <AppSidebarShell>
      <GroupsScreen />
    </AppSidebarShell>
  );
}

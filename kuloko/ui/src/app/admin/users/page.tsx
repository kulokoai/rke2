import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { UsersScreen } from "@/components/admin/UsersScreen";

// WP6: auth + RBAC live in kuloko-api. The middleware gates page access by
// session cookie; /api/users itself is behind users.manage, so a user
// without the slug sees the screen's 403 message and no data.
export default function AdminUsersPage() {
  return (
    <AppSidebarShell>
      <UsersScreen />
    </AppSidebarShell>
  );
}

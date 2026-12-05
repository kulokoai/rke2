import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { ProfileSecurityPanel } from "@/components/profile/ProfileSecurityPanel";

export default function ProfilePage() {
  return (
    <AppSidebarShell>
      <ProfileSecurityPanel />
    </AppSidebarShell>
  );
}

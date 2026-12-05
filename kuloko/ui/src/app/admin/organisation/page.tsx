import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { OrganisationScreen } from "@/components/admin/OrganisationScreen";

export default function AdminOrganisationPage() {
  return (
    <AppSidebarShell>
      <OrganisationScreen />
    </AppSidebarShell>
  );
}

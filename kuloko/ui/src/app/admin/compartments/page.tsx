import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { CompartmentsScreen } from "@/components/admin/CompartmentsScreen";

export default function AdminCompartmentsPage() {
  return (
    <AppSidebarShell>
      <CompartmentsScreen />
    </AppSidebarShell>
  );
}

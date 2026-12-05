import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { ModelsScreen } from "@/components/admin/ModelsScreen";

export default function AdminModelsPage() {
  return (
    <AppSidebarShell>
      <ModelsScreen />
    </AppSidebarShell>
  );
}

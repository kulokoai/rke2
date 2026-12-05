import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { MyCasesScreen } from "@/components/cases/MyCasesScreen";

export default function MyCasesPage() {
  return (
    <AppSidebarShell>
      <MyCasesScreen />
    </AppSidebarShell>
  );
}

import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { InventoryScreen } from "@/components/inventory/InventoryScreen";

export default function InventoryPage() {
  return (
    <AppSidebarShell>
      <InventoryScreen />
    </AppSidebarShell>
  );
}

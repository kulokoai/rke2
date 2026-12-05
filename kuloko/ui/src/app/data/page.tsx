import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { StructuredDataScreen } from "@/components/data/StructuredDataScreen";

/** External read-only SQL (feature-flagged). Server re-checks query.run. */
export default function DataPage() {
  return (
    <AppSidebarShell>
      <StructuredDataScreen />
    </AppSidebarShell>
  );
}

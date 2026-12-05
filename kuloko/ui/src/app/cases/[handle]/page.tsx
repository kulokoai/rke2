import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { CasePage } from "@/components/cases/CasePage";

export default async function CaseByHandlePage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return (
    <AppSidebarShell>
      <CasePage handle={decodeURIComponent(handle)} />
    </AppSidebarShell>
  );
}

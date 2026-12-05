import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { GeneratedDashboardPage } from "@/components/dashboard/GeneratedDashboardPage";

export default async function DashboardByIdPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  // WFL-12: `c` = the conversation that produced the dashboard.
  searchParams: Promise<{ c?: string | string[] }>;
}) {
  const { id } = await params;
  const { c } = await searchParams;
  return (
    <AppSidebarShell>
      <GeneratedDashboardPage dashboardId={id} conversationId={typeof c === "string" && c ? c : undefined} />
    </AppSidebarShell>
  );
}

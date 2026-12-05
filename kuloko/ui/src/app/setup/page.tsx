"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { FirstRunWizard } from "@/components/setup/FirstRunWizard";

function SetupInner() {
  const params = useSearchParams();
  return <FirstRunWizard rerun={params.get("rerun") === "1"} />;
}

export default function SetupPage() {
  return (
    <AppSidebarShell>
      <Suspense fallback={null}>
        <SetupInner />
      </Suspense>
    </AppSidebarShell>
  );
}

import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { PromptLibraryScreen } from "@/components/prompts/PromptLibraryScreen";

// WP2a: the Prompt Library, kuloko-api-backed (/api/prompts). The old
// next-auth-era /prompts page was parked in Phase 1 and deleted in B3;
// this is its Phase 2 replacement.
export default function PromptsPage() {
  return (
    <AppSidebarShell>
      <PromptLibraryScreen />
    </AppSidebarShell>
  );
}

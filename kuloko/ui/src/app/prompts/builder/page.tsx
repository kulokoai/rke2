import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { PromptBuilderScreen } from "@/components/prompts/PromptBuilderScreen";

// WP2b: the Prompt Builder — authoring, versions, and Test Prompt through
// the gated query path. /prompts/builder for new, ?id=<uuid> to edit.
export default function PromptBuilderPage() {
  return (
    <AppSidebarShell>
      <PromptBuilderScreen />
    </AppSidebarShell>
  );
}

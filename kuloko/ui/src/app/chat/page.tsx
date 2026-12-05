/**
 * WP-UX6: Chat, moved here from `/` when the dashboard became the landing
 * page. Wrapped in AppSidebarShell like every other nav-reachable route so
 * the OS chrome, dirty-nav guard, and administrator-floor banner apply.
 * Conversation deep links remain /chat?conversationId=… .
 */
import { Suspense } from "react";
import { AppSidebarShell } from "@/components/layout/AppSidebarShell";
import { KulokoChatShell } from "@/components/chat/KulokoChatShell";

export default function ChatPage() {
  return (
    <AppSidebarShell>
      <Suspense>
        <KulokoChatShell />
      </Suspense>
    </AppSidebarShell>
  );
}

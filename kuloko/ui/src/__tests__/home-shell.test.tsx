import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/"
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>{children}</a>
  )
}));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useSession: () => ({ data: { user: { id: "u1", username: "admin" } } }),
  useAuth: () => ({ hasPerm: () => true, me: { admin_count: 3 }, status: "authenticated" }),
  useOptionalAuth: () => null
}));
vi.mock("@/lib/api/conversationClient", () => ({
  listConversations: vi.fn(async () => []),
  createConversation: vi.fn(),
  appendConversationMessage: vi.fn(),
  renameConversation: vi.fn()
}));
vi.mock("@/lib/api/systemStatus", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/systemStatus")>()),
  getServiceHealth: vi.fn(async () => ({ services: { a: true }, probe_timeout_seconds: 1 }))
}));
vi.mock("@/lib/api/userPreferenceClient", () => ({
  getUserPreferenceClient: () => Promise.resolve({ defaultTopK: 8 }),
  patchUserPreferenceClient: () => Promise.resolve({})
}));
vi.mock("@/lib/chat/useCatalogModels", () => ({
  useCatalogModels: () => ({ models: [{ tag: "qwen", name: "Qwen" }], loaded: true, defaultTag: "qwen" })
}));
vi.mock("@/lib/chat/useChatModelDisplay", () => ({ useChatModelDisplay: () => ({ stageLabel: "Qwen" }) }));
vi.mock("@/components/prompts/PromptPickerModal", () => ({ PromptPickerModal: () => null }));

import HomePage from "@/app/page";

describe("WP-S1: the real home page (shell + search start)", () => {
  it("the menu button hides the sidebar (composition test, not just SidebarChrome)", async () => {
    Element.prototype.scrollTo = vi.fn();
    render(<HomePage />);
    await act(async () => {});
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull());
  });
});

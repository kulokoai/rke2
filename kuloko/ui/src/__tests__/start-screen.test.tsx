/**
 * WP-S1 — the chat screen as the search's start ("/"): it opens on nothing
 * (positive control: /chat still opens the most recent conversation for old
 * links), and the conversations it creates or changes reach the sidebar.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({
  submitQueryStream: vi.fn(),
  createConversation: vi.fn(),
  appendConversationMessage: vi.fn(),
  listConversations: vi.fn(),
  renameConversation: vi.fn()
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
}));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useSession: () => ({ data: { user: { id: "u1", username: "cassie" } } }),
  useAuth: () => ({ hasPerm: () => true, me: null }),
  useOptionalAuth: () => null
}));
vi.mock("@/lib/api/queryStreamClient", () => ({ submitQueryStream: api.submitQueryStream }));
vi.mock("@/lib/api/userPreferenceClient", () => ({
  getUserPreferenceClient: () => Promise.resolve({ defaultTopK: 8 }),
  patchUserPreferenceClient: () => Promise.resolve({})
}));
vi.mock("@/lib/api/conversationClient", () => ({
  listConversations: api.listConversations,
  createConversation: api.createConversation,
  appendConversationMessage: api.appendConversationMessage,
  renameConversation: api.renameConversation
}));
vi.mock("@/lib/chat/useCatalogModels", () => ({
  useCatalogModels: () => ({ models: [{ tag: "qwen", name: "Qwen" }], loaded: true, defaultTag: "qwen" })
}));
vi.mock("@/lib/chat/useChatModelDisplay", () => ({ useChatModelDisplay: () => ({ stageLabel: "Qwen" }) }));
vi.mock("@/components/prompts/PromptPickerModal", () => ({ PromptPickerModal: () => null }));

import { KulokoChatShell } from "@/components/chat/KulokoChatShell";
import { onConversationEvent, type ConversationEvent } from "@/lib/chat/conversationEvents";

const OLD = {
  id: "old-1",
  title: "Where was a silver van last seen?",
  updatedAt: "2026-10-05T10:26:00Z",
  messages: [
    { id: "m1", role: "user", content: "Where was a silver van last seen?", createdAt: "2026-10-05T10:26:00Z" },
    { id: "m2", role: "assistant", content: "34 Rowanwood Ave.", createdAt: "2026-10-05T10:26:05Z" }
  ]
};

let events: ConversationEvent[];
let off: () => void;
beforeEach(() => {
  sessionStorage.clear();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listConversations.mockResolvedValue([OLD]);
  api.createConversation.mockResolvedValue({ id: "new-1", title: "New chat", updatedAt: "2026-10-26T09:00:00Z", messages: [] });
  api.appendConversationMessage.mockResolvedValue({});
  api.renameConversation.mockImplementation((id: string, title: string) => Promise.resolve({ id, title }));
  api.submitQueryStream.mockResolvedValue({ answer: "An answer.", model: "qwen", sources: [] });
  Element.prototype.scrollTo = vi.fn();
  events = [];
  off = onConversationEvent((e) => events.push(e));
});
afterEach(() => off());

describe("the search start", () => {
  it("POSITIVE CONTROL: /chat still opens the most recent conversation", async () => {
    render(<KulokoChatShell />);
    expect(await screen.findByText("34 Rowanwood Ave.")).toBeTruthy();
  });

  it("the start selects nothing: the search box, not an old conversation", async () => {
    render(<KulokoChatShell start />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText("34 Rowanwood Ave.")).toBeNull();
    expect(screen.getByLabelText("Your question")).toBeTruthy();
  });

  it("a search sent from the start reaches the sidebar's history", async () => {
    render(<KulokoChatShell start />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    await act(async () => {});
    expect(events).toEqual([]); // the initial list is the sidebar's own to load
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Who owns the van?" } });
    fireEvent.keyDown(screen.getByLabelText("Your question"), { key: "Enter" });
    await waitFor(() => expect(api.submitQueryStream).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(events.some((e) => e.type === "upsert" && e.item.id === "new-1" && e.item.title === "Who owns the van?")).toBe(true)
    );
    expect(events.some((e) => e.type === "remove")).toBe(false);
  });
});

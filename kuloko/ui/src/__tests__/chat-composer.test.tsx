/**
 * The chat composer's two promises:
 *
 *  1. A question asked on Home is SENT, in a NEW conversation — not parked
 *     unsent in the composer of the most recent chat (which made the user ask
 *     twice and filed the question under an unrelated conversation).
 *  2. Enter sends; Ctrl+Enter / Shift+Enter add a new line.
 *
 * Positive control first: a typed question + Enter must reach the query
 * client, or "Ctrl+Enter did NOT send" proves nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { handleComposerKeyDown } from "@/lib/chat/composerKeys";
import { LANDING_DRAFT_KEY } from "@/lib/chrome/landing";

const api = vi.hoisted(() => ({
  submitQueryStream: vi.fn(),
  createConversation: vi.fn(),
  appendConversationMessage: vi.fn(),
  listConversations: vi.fn(),
  renameConversation: vi.fn()
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn() })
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
  useCatalogModels: () => ({
    models: [{ tag: "qwen", name: "Qwen" }],
    loaded: true,
    defaultTag: "qwen"
  })
}));
vi.mock("@/lib/chat/useChatModelDisplay", () => ({
  useChatModelDisplay: () => ({ stageLabel: "Qwen" })
}));
vi.mock("@/components/prompts/PromptPickerModal", () => ({ PromptPickerModal: () => null }));

import { KulokoChatShell } from "@/components/chat/KulokoChatShell";

const OLD = {
  id: "old-1",
  title: "Where was a silver van last seen?",
  updatedAt: "2026-10-05T10:26:00Z",
  messages: [
    { id: "m1", role: "user", content: "Where was a silver van last seen?", createdAt: "2026-10-05T10:26:00Z" },
    { id: "m2", role: "assistant", content: "34 Rowanwood Ave.", createdAt: "2026-10-05T10:26:05Z" }
  ]
};

beforeEach(() => {
  sessionStorage.clear();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listConversations.mockResolvedValue([OLD]);
  api.createConversation.mockResolvedValue({
    id: "new-1",
    title: "New chat",
    updatedAt: "2026-10-06T09:00:00Z",
    messages: []
  });
  api.appendConversationMessage.mockResolvedValue({});
  api.renameConversation.mockImplementation((id: string, title: string) =>
    Promise.resolve({ id, title })
  );
  api.submitQueryStream.mockResolvedValue({ answer: "An answer.", model: "qwen", sources: [] });
  // jsdom: no layout, no scrollTo on elements.
  Element.prototype.scrollTo = vi.fn();
});

const composer = () => screen.getByLabelText("Your question") as HTMLTextAreaElement;

describe("chat composer keyboard", () => {
  it("POSITIVE CONTROL: Enter sends the typed question", async () => {
    render(<KulokoChatShell />);
    await waitFor(() => expect(screen.getByText("34 Rowanwood Ave.")).toBeTruthy());
    fireEvent.change(composer(), { target: { value: "Who owns it?" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await waitFor(() => expect(api.submitQueryStream).toHaveBeenCalledTimes(1));
    expect(api.submitQueryStream.mock.calls[0][0].query).toBe("Who owns it?");
  });

  it("Ctrl+Enter and Shift+Enter do not send", async () => {
    render(<KulokoChatShell />);
    await waitFor(() => expect(screen.getByText("34 Rowanwood Ave.")).toBeTruthy());
    fireEvent.change(composer(), { target: { value: "line one" } });
    fireEvent.keyDown(composer(), { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(composer(), { key: "Enter", shiftKey: true });
    await act(async () => {});
    expect(api.submitQueryStream).not.toHaveBeenCalled();
  });

  it("Ctrl+Enter writes a newline at the caret; Enter mid-IME does nothing", () => {
    const send = vi.fn();
    const setValue = vi.fn();
    const el = document.createElement("textarea");
    el.value = "ab";
    el.selectionStart = el.selectionEnd = 1;
    const base = { key: "Enter", currentTarget: el, preventDefault: vi.fn() };

    handleComposerKeyDown(
      { ...base, ctrlKey: true, nativeEvent: { isComposing: false } } as never,
      send,
      setValue
    );
    expect(setValue).toHaveBeenCalledWith("a\nb");
    expect(send).not.toHaveBeenCalled();

    handleComposerKeyDown(
      { ...base, nativeEvent: { isComposing: true } } as never,
      send,
      setValue
    );
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a question asked on Home", () => {
  it("is sent at once, in a NEW conversation, not appended to the most recent one", async () => {
    sessionStorage.setItem(LANDING_DRAFT_KEY, "hi");
    render(<KulokoChatShell />);

    await waitFor(() => expect(api.submitQueryStream).toHaveBeenCalledTimes(1));
    expect(api.submitQueryStream.mock.calls[0][0].query).toBe("hi");
    expect(api.createConversation).toHaveBeenCalledTimes(1);
    // Every message write went to the new conversation, none to the old one.
    const targets = api.appendConversationMessage.mock.calls.map((c) => c[0].conversationId);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.every((id) => id === "new-1")).toBe(true);
    // Consumed: a reload must not send it again.
    expect(sessionStorage.getItem(LANDING_DRAFT_KEY)).toBeNull();
    // And the composer is empty, not holding the question a second time.
    await waitFor(() => expect(composer().value).toBe(""));
  });
});

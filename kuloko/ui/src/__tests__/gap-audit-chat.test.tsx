/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Chat.
 *
 * CHT-02: query.run without query.history.view can still ask. The chat runs in
 *         memory: no conversation route is called (each would 403), History is
 *         hidden, and the page says nothing is saved. Positive control: WITH
 *         the slug the same send goes through the conversation routes.
 * CHT-03: Top K is capped at the gateway's 200, a stored default above it is
 *         clamped, and a failed query reads as a sentence, not response JSON.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { clampTopK, TOP_K_MAX } from "@/lib/query/topKConfig";

const api = vi.hoisted(() => ({
  submitQueryStream: vi.fn(),
  createConversation: vi.fn(),
  appendConversationMessage: vi.fn(),
  listConversations: vi.fn(),
  renameConversation: vi.fn(),
  perms: new Set<string>()
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn() })
}));
vi.mock("@/components/providers/AuthSessionProvider", () => {
  const auth = () => ({
    me: { id: "u1", username: "counter" },
    status: "authenticated",
    permissions: api.perms,
    hasPerm: (slug: string) => api.perms.has(slug),
    refresh: async () => {}
  });
  return {
    useSession: () => ({ data: { user: { id: "u1", username: "counter" } } }),
    useAuth: auth,
    useOptionalAuth: auth
  };
});
vi.mock("@/lib/api/queryStreamClient", () => ({ submitQueryStream: api.submitQueryStream }));
vi.mock("@/lib/api/userPreferenceClient", () => ({
  getUserPreferenceClient: () => Promise.resolve({ defaultTopK: 250 }),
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
vi.mock("@/lib/chat/useChatModelDisplay", () => ({
  useChatModelDisplay: () => ({ stageLabel: "Qwen" })
}));
vi.mock("@/components/prompts/PromptPickerModal", () => ({ PromptPickerModal: () => null }));
// These tests cover the options row, which is hidden by default.
vi.mock("@/lib/chat/composerOptions", () => ({ SHOW_COMPOSER_OPTIONS: true }));

import { KulokoChatShell } from "@/components/chat/KulokoChatShell";

beforeEach(() => {
  sessionStorage.clear();
  [api.submitQueryStream, api.createConversation, api.appendConversationMessage, api.listConversations, api.renameConversation]
    .forEach((fn) => fn.mockReset());
  api.listConversations.mockResolvedValue([]);
  api.createConversation.mockResolvedValue({ id: "new-1", title: "New chat", updatedAt: "2026-10-06T09:00:00Z", messages: [] });
  api.appendConversationMessage.mockResolvedValue({});
  api.renameConversation.mockResolvedValue({ title: "x" });
  api.submitQueryStream.mockResolvedValue({ answer: "Answer one.", model: "qwen", sources: [] });
  // jsdom: no layout, no scrollTo on elements (was 19 uncaught errors).
  Element.prototype.scrollTo = vi.fn();
});

function ask(text: string) {
  const box = screen.getByLabelText("Your question");
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
}

describe("CHT-02 — asking without the history permission", () => {
  it("answers in memory: no conversation route, a not-saved note, history carried locally", async () => {
    api.perms = new Set(["query.run"]);
    render(<KulokoChatShell />);
    expect(await screen.findByTestId("chat-not-saved")).toBeTruthy();
    ask("Where was the van?");
    await waitFor(() => expect(screen.getByText("Answer one.")).toBeTruthy());
    // a follow-up still carries the first turn as context
    api.submitQueryStream.mockResolvedValueOnce({ answer: "Answer two.", model: "qwen", sources: [] });
    ask("And after that?");
    await waitFor(() => expect(screen.getByText("Answer two.")).toBeTruthy());
    expect(api.submitQueryStream.mock.calls[1][0].history?.length).toBe(2);
    expect(api.listConversations).not.toHaveBeenCalled();
    expect(api.createConversation).not.toHaveBeenCalled();
    expect(api.appendConversationMessage).not.toHaveBeenCalled();
    expect(api.renameConversation).not.toHaveBeenCalled();
  });

  it("positive control: with query.history.view the conversation routes are used", async () => {
    api.perms = new Set(["query.run", "query.history.view"]);
    render(<KulokoChatShell />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    expect(screen.queryByTestId("chat-not-saved")).toBeNull();
    ask("Where was the van?");
    await waitFor(() => expect(screen.getByText("Answer one.")).toBeTruthy());
    expect(api.createConversation).toHaveBeenCalledTimes(1);
    expect(api.appendConversationMessage).toHaveBeenCalledTimes(2);
  });
});

describe("CHT-04 — an ungrounded answer says so", () => {
  it("no sources: a plain note, and an empty list is saved with the message", async () => {
    api.perms = new Set(["query.run", "query.history.view"]);
    api.submitQueryStream.mockResolvedValueOnce({ answer: "General answer.", model: "qwen" });
    render(<KulokoChatShell />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    ask("What is a warrant?");
    expect(await screen.findByTestId("no-sources-note")).toBeTruthy();
    expect(screen.getByTestId("no-sources-note").textContent).toBe("No documents were used for this answer.");
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(2));
    const saved = api.appendConversationMessage.mock.calls[1][0];
    expect(saved.metadata.sources).toEqual([]);
  });

  it("positive control: an answer with sources shows the pill, not the note", async () => {
    api.perms = new Set(["query.run", "query.history.view"]);
    api.submitQueryStream.mockResolvedValueOnce({
      answer: "Grounded.", model: "qwen", sources: [{ source: "report.pdf", text: "x" }]
    });
    render(<KulokoChatShell />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    ask("Where?");
    await waitFor(() => expect(screen.getByText("Grounded.")).toBeTruthy());
    expect(screen.queryByTestId("no-sources-note")).toBeNull();
    expect(screen.getByRole("button", { name: /Show 1 source/ })).toBeTruthy();
  });
});

describe("CHT-03 — Top K matches the server", () => {
  it("caps at the gateway's 200", () => {
    expect(TOP_K_MAX).toBe(200);
    expect(clampTopK(250)).toBe(200);
  });

  it("a refused query reads as a sentence, never the response body", async () => {
    const { plainQueryError } = await vi.importActual<typeof import("@/lib/api/queryStreamClient")>(
      "@/lib/api/queryStreamClient"
    );
    const body = JSON.stringify({ detail: [{ type: "less_than_equal", loc: ["body", "top_k"] }] });
    const msg = plainQueryError(422, body);
    expect(msg).toMatch(/Top K/);
    expect(msg).not.toContain("less_than_equal");
    expect(plainQueryError(422, JSON.stringify({ detail: "query too long" }))).toMatch(/too long/);
    expect(plainQueryError(503, "pipeline unavailable")).toMatch(/Try again/);
  });

  it("a stored default above the cap is clamped before it is sent", async () => {
    api.perms = new Set(["query.run", "query.history.view"]);
    render(<KulokoChatShell />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    await waitFor(() => expect((screen.getByLabelText(/top k/i) as HTMLInputElement).value).toBe("200"));
    ask("Anything");
    await waitFor(() => expect(api.submitQueryStream).toHaveBeenCalled());
    expect(api.submitQueryStream.mock.calls[0][0].top_k).toBe(200);
  });
});

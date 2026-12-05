/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Chat, shell behaviour.
 *
 * Every feature is exercised in BOTH history modes where it touches storage:
 * saved (query.history.view) uses the conversation routes; memory mode
 * (query.run only) must never call one (CHT-02).
 *
 * CHT-10/21 answer meta · CHT-11 passages box · CHT-12 dashboard note ·
 * CHT-14 lazy messages · CHT-15 Stop · CHT-17 regenerate appends ·
 * CHT-20 answer numbering · CHT-22 rename keeps order.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  submitQueryStream: vi.fn(),
  createConversation: vi.fn(),
  appendConversationMessage: vi.fn(),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  renameConversation: vi.fn(),
  patchPrefs: vi.fn(),
  perms: new Set<string>(),
  // WP-S1: History opens from the sidebar's "All searches" link (?history=1).
  searchParams: new URLSearchParams("")
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => api.searchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>
}));
vi.mock("@/components/providers/AuthSessionProvider", () => {
  const auth = () => ({
    me: { id: "u1", username: "cassie" },
    status: "authenticated",
    permissions: api.perms,
    hasPerm: (slug: string) => api.perms.has(slug),
    refresh: async () => {}
  });
  return {
    useSession: () => ({ data: { user: { id: "u1", username: "cassie" } } }),
    useAuth: auth,
    useOptionalAuth: auth
  };
});
vi.mock("@/lib/api/queryStreamClient", () => ({ submitQueryStream: api.submitQueryStream }));
vi.mock("@/lib/api/userPreferenceClient", () => ({
  getUserPreferenceClient: () => Promise.resolve({ defaultTopK: 30 }),
  patchUserPreferenceClient: api.patchPrefs
}));
vi.mock("@/lib/api/conversationClient", () => ({
  listConversations: api.listConversations,
  getConversation: api.getConversation,
  createConversation: api.createConversation,
  appendConversationMessage: api.appendConversationMessage,
  renameConversation: api.renameConversation
}));
vi.mock("@/lib/chat/useCatalogModels", () => ({
  useCatalogModels: () => ({
    models: [{ tag: "qwen", name: "Qwen 2.5 14B" }],
    loaded: true,
    defaultTag: "qwen"
  })
}));
vi.mock("@/lib/chat/useChatModelDisplay", () => ({
  useChatModelDisplay: () => ({ stageLabel: "Qwen" })
}));
vi.mock("@/components/prompts/PromptPickerModal", () => ({ PromptPickerModal: () => null }));
// These tests cover the options row, which is hidden by default.
vi.mock("@/lib/chat/composerOptions", () => ({ SHOW_COMPOSER_OPTIONS: true }));

import { KulokoChatShell } from "@/components/chat/KulokoChatShell";

const SAVED = ["query.run", "query.history.view"];
const MEMORY = ["query.run"];

const DASHBOARD = JSON.stringify({
  type: "dashboard",
  id: "dash-1",
  title: "Break-ins by district",
  executiveSummary: "Mostly downtown.",
  widgets: [{ id: "k1", type: "kpi", title: "Total", value: "12" }],
  layout: { type: "grid", columns: 1 }
});

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  Object.values(api).forEach((fn) => {
    if (typeof fn === "function") (fn as ReturnType<typeof vi.fn>).mockReset();
  });
  api.listConversations.mockResolvedValue([]);
  api.getConversation.mockResolvedValue({ id: "x", title: "x", updatedAt: "", messages: [] });
  api.createConversation.mockResolvedValue({
    id: "new-1",
    title: "New chat",
    updatedAt: "2026-10-06T09:00:00Z",
    messages: []
  });
  api.appendConversationMessage.mockResolvedValue({});
  api.renameConversation.mockImplementation((id: string, title: string) => Promise.resolve({ id, title }));
  api.patchPrefs.mockResolvedValue({});
  api.submitQueryStream.mockResolvedValue({ answer: "Answer one.", model: "qwen", sources: [] });
  Element.prototype.scrollTo = vi.fn();
});

function ask(text: string) {
  const box = screen.getByLabelText("Your question");
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
}

describe("CHT-14 — the list carries titles only; messages load on open", () => {
  it("saved mode: opening a listed chat fetches its messages by id", async () => {
    api.perms = new Set(SAVED);
    api.listConversations.mockResolvedValue([
      { id: "c1", title: "Van", updatedAt: "2026-10-05T10:00:00Z", messages: [], messagesLoaded: false, messageCount: 2 }
    ]);
    api.getConversation.mockResolvedValue({
      id: "c1",
      title: "Van",
      updatedAt: "2026-10-05T10:00:00Z",
      messages: [
        { id: "1", role: "user", content: "Where was the van?", createdAt: "2026-10-05T10:00:00Z" },
        { id: "2", role: "assistant", content: "On Rowanwood.", createdAt: "2026-10-05T10:00:05Z" }
      ]
    });
    render(<KulokoChatShell />);
    expect(await screen.findByText("On Rowanwood.")).toBeTruthy();
    expect(api.listConversations).toHaveBeenCalledWith();
    expect(api.getConversation).toHaveBeenCalledWith("c1");
  });

  it("memory mode never calls getConversation (or any conversation route)", async () => {
    api.perms = new Set(MEMORY);
    render(<KulokoChatShell />);
    ask("Where?");
    await waitFor(() => expect(screen.getByText("Answer one.")).toBeTruthy());
    expect(api.getConversation).not.toHaveBeenCalled();
    expect(api.listConversations).not.toHaveBeenCalled();
  });
});

describe("CHT-15 — Stop cancels an answer in progress", () => {
  function hangingQuery() {
    api.submitQueryStream.mockImplementation(
      (_req: unknown, handlers: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          handlers.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          );
        })
    );
  }

  it.each([
    ["saved", SAVED],
    ["memory", MEMORY]
  ])("%s mode: Stop aborts, leaves a 'Stopped' note, no error, nothing saved", async (_m, perms) => {
    api.perms = new Set(perms);
    hangingQuery();
    render(<KulokoChatShell />);
    if (perms === SAVED) await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    ask("Wrong name typed");
    // the signal reached the query client (wait for it: in saved mode the
    // conversation is created first, which re-mounts the composer)
    await waitFor(() => expect(api.submitQueryStream).toHaveBeenCalled());
    expect(api.submitQueryStream.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(await screen.findByTestId("answer-stopped")).toBeTruthy();
    expect(document.querySelector(".userMessage")?.textContent).toContain("Wrong name typed");
    expect(document.querySelector(".errorText")).toBeNull();
    // the stopped marker is not an answer: never saved
    const assistantSaves = api.appendConversationMessage.mock.calls.filter((c) => c[0].role === "assistant");
    expect(assistantSaves).toHaveLength(0);
    // and never sent back as history
    api.submitQueryStream.mockResolvedValueOnce({ answer: "Fine.", model: "qwen", sources: [] });
    ask("Right name");
    await waitFor(() => expect(screen.getByText("Fine.")).toBeTruthy());
    const history = api.submitQueryStream.mock.calls[1][0].history ?? [];
    expect(history.some((t: { content: string }) => /Stopped/.test(t.content))).toBe(false);
  });

  it("positive control: Send (not Stop) shows when idle", async () => {
    api.perms = new Set(MEMORY);
    render(<KulokoChatShell />);
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });
});

describe("CHT-10 / CHT-21 — answers carry time, model and their search settings", () => {
  it("shows the model name; non-default settings are shown and saved", async () => {
    api.perms = new Set(SAVED);
    render(<KulokoChatShell />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    const box = screen.getByLabelText(/passages to search/i);
    fireEvent.change(box, { target: { value: "8" } });
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole("button", { name: /Advanced/ }));
    fireEvent.change(screen.getByPlaceholderText("e.g. invoice, q4 report"), { target: { value: "invoice" } });
    ask("Any reports about X?");
    await waitFor(() => expect(screen.getByText("Answer one.")).toBeTruthy());
    const meta = screen.getByTestId("answer-meta");
    expect(within(meta).getByText("Qwen 2.5 14B")).toBeTruthy();
    expect(within(meta).getByTestId("answer-settings").textContent).toBe("Searched with 1 filter · 8 passages");
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(2));
    const saved = api.appendConversationMessage.mock.calls[1][0].metadata;
    expect(saved.topK).toBe(8);
    expect(saved.filters).toEqual({ filenames: "invoice" });
  });

  it("positive control: default settings add no settings line (model still shown)", async () => {
    api.perms = new Set(MEMORY);
    render(<KulokoChatShell />);
    ask("Anything");
    await waitFor(() => expect(screen.getByText("Answer one.")).toBeTruthy());
    expect(within(screen.getByTestId("answer-meta")).getByText("Qwen 2.5 14B")).toBeTruthy();
    expect(screen.queryByTestId("answer-settings")).toBeNull();
    expect(screen.getByLabelText("AI model")).toBeTruthy();
  });
});

describe("CHT-11 — the passages box no longer rewrites the saved default", () => {
  it("changing it does not save; 'Save as my default' does, 'Reset' restores", async () => {
    api.perms = new Set(MEMORY);
    render(<KulokoChatShell />);
    await act(async () => {}); // let the saved preference load first
    const box = screen.getByLabelText(/passages to search/i) as HTMLInputElement;
    // empty while typing — no snap back to 30
    fireEvent.change(box, { target: { value: "" } });
    expect(box.value).toBe("");
    fireEvent.change(box, { target: { value: "12" } });
    fireEvent.blur(box);
    expect(box.value).toBe("12");
    expect(api.patchPrefs).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save as my default" }));
    await waitFor(() => expect(api.patchPrefs).toHaveBeenCalledWith({ defaultTopK: 12 }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reset to default" })).toBeNull());
    fireEvent.change(box, { target: { value: "50" } });
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(box.value).toBe("12");
  });
});

describe("CHT-12 — Output says what Dashboard does", () => {
  it("Dashboard shows the one-question-at-a-time note; Text answer does not", () => {
    api.perms = new Set(MEMORY);
    render(<KulokoChatShell />);
    expect(screen.getByRole("option", { name: "Text answer" })).toBeTruthy();
    expect(screen.queryByTestId("output-format-note")).toBeNull();
    fireEvent.change(screen.getByLabelText("Output format"), { target: { value: "dashboard" } });
    expect(screen.getByTestId("output-format-note").textContent).toMatch(/don.t use earlier messages/);
  });
});

describe("CHT-20 — 'Sources for answer N' counts answers only", () => {
  it("the first answer's drawer says answer 1", async () => {
    api.perms = new Set(MEMORY);
    api.submitQueryStream.mockResolvedValueOnce({
      answer: "Grounded.", model: "qwen", sources: [{ source: "report.pdf" }]
    });
    render(<KulokoChatShell />);
    ask("Where?");
    fireEvent.click(await screen.findByRole("button", { name: /Show 1 source/ }));
    expect(screen.getByRole("heading", { name: "Sources for answer 1" })).toBeTruthy();
  });
});

describe("CHT-17 — a regenerated dashboard is appended and kept", () => {
  const conversation = (regenModel = "qwen") => ({
    id: "c1",
    title: "Dash",
    updatedAt: "2026-10-05T10:00:00Z",
    messages: [
      { id: "1", role: "user", content: "Break-ins by district", createdAt: "2026-10-05T10:00:00Z" },
      {
        id: "2",
        role: "assistant",
        content: DASHBOARD,
        createdAt: "2026-10-05T10:00:05Z",
        metadata: JSON.stringify({
          sources: [], model: regenModel, outputFormat: "dashboard",
          originalUserPrompt: "Break-ins by district", topK: 8, filters: { filenames: "incident" }
        })
      }
    ]
  });

  it("saved mode: appended (both versions on screen), saved, original settings reused", async () => {
    api.perms = new Set(SAVED);
    api.listConversations.mockResolvedValue([conversation()]);
    api.submitQueryStream.mockResolvedValueOnce({ answer: DASHBOARD, model: "qwen", sources: [], output_format: "dashboard" });
    render(<KulokoChatShell />);
    await screen.findAllByText("Break-ins by district");
    fireEvent.change(screen.getByLabelText("Dashboard regeneration instructions"), { target: { value: "stacked" } });
    fireEvent.click(screen.getByRole("button", { name: /Regenerate/ }));
    await waitFor(() => expect(screen.getAllByLabelText("Dashboard regeneration instructions")).toHaveLength(2));
    expect(screen.getByText("Regenerated: stacked")).toBeTruthy();
    const req = api.submitQueryStream.mock.calls[0][0];
    expect(req.top_k).toBe(8);
    expect(req.filters).toEqual({ filenames: "incident" });
    expect(req.chat_model).toBe("qwen");
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(1));
    const saved = api.appendConversationMessage.mock.calls[0][0];
    expect(saved.conversationId).toBe("c1");
    expect(saved.role).toBe("assistant");
    expect(saved.metadata.regenerationInstructions).toBe("stacked");
  });
});

describe("CHT-22 — renaming keeps a chat's place in the list", () => {
  it("an older chat renamed stays below the newer one", async () => {
    api.perms = new Set(SAVED);
    api.listConversations.mockResolvedValue([
      { id: "new", title: "Newer chat", updatedAt: "2026-10-06T09:00:00Z", messages: [] },
      { id: "old", title: "Older chat", updatedAt: "2026-03-01T09:00:00Z", messages: [] }
    ]);
    // WP-S1: the chat screen has no History button; the sidebar's
    // "All searches" link (?history=1) opens the same sheet.
    api.searchParams = new URLSearchParams("history=1");
    render(<KulokoChatShell />);
    await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
    api.searchParams = new URLSearchParams("");
    const renames = await screen.findAllByRole("button", { name: "Rename" });
    fireEvent.click(renames[1]);
    const input = screen.getByLabelText("Rename conversation");
    fireEvent.change(input, { target: { value: "Older chat renamed" } });
    await act(async () => {
      fireEvent.blur(input);
    });
    await waitFor(() => expect(api.renameConversation).toHaveBeenCalledWith("old", "Older chat renamed"));
    const titles = screen
      .getAllByRole("button")
      .filter((b) => b.className.includes("k-os-sheet-item"))
      .map((b) => b.textContent);
    expect(titles).toEqual(["Newer chat", "Older chat renamed"]);
  });
});

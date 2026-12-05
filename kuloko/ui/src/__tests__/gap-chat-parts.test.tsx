/**
 * UI gap audit (docs/Kuloko_UI_Gap_Audit_2026-10-04.md) — Chat, components
 * and clients.
 *
 * CHT-09 passage + page per source (stream merge and drawer) · CHT-13 History
 * filter, dates/counts, cap note, server search · CHT-14 title-only list
 * request · CHT-16 Markdown tables and mixed blocks · CHT-10 settings text.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const cpMock = vi.hoisted(() => ({ cp: vi.fn() }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/controlPlane")>()),
  cp: cpMock.cp
}));

import { submitQueryStream } from "@/lib/api/queryStreamClient";
import { getConversation, listConversations } from "@/lib/api/conversationClient";
import { SourceDrawer } from "@/components/chat/KulokoChatShell";
import { ChatHistorySheet } from "@/components/chat/ChatHistorySheet";
import { MessageContent } from "@/components/chat/MessageContent";
import { describeAnswerSettings } from "@/lib/chat/answerSettings";

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

beforeEach(() => {
  vi.restoreAllMocks();
  cpMock.cp.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CHT-09 — the passage and page each source contributed", () => {
  it("stamps excerpt + page from the classification frame onto ONLY the answer's sources", async () => {
    const frames = [
      `data: {"type":"classification","sources":{},"excerpts":{"report-page-3.pdf":{"excerpt":"Notification at 01:15.","page":3},"other.pdf":{"excerpt":"Not cited.","page":null}}}\n\n`,
      `data: {"type":"answer","answer":"At 01:15.","model":"qwen","sources":[{"source":"report-page-3.pdf"}]}\n\n`
    ];
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(frames)));
    const response = await submitQueryStream({ query: "When?" });
    // Only the source the answer returned — the other retrieved point adds
    // nothing (no count, no row): sources describe what was returned.
    expect(response.sources).toHaveLength(1);
    expect(response.sources?.[0].excerpt).toBe("Notification at 01:15.");
    expect(response.sources?.[0].page).toBe(3);
  });

  it("positive control: without an excerpts map the source is unchanged", async () => {
    const frames = [
      `data: {"type":"classification","sources":{}}\n\n`,
      `data: {"type":"answer","answer":"x","model":"qwen","sources":[{"source":"a.pdf"}]}\n\n`
    ];
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(frames)));
    const response = await submitQueryStream({ query: "q" });
    expect(response.sources?.[0].excerpt).toBeUndefined();
  });

  it("the drawer shows the passage (as text, never markup) and the page", () => {
    render(
      <SourceDrawer
        title="Sources for answer 1"
        sources={[{ source: "r.pdf", excerpt: "<b>Notification</b> at 01:15", page: 4 }]}
        onClose={() => {}}
      />
    );
    const quote = screen.getByTestId("source-excerpt");
    expect(quote.textContent).toBe("<b>Notification</b> at 01:15");
    expect(quote.querySelector("b")).toBeNull();
    expect(screen.getByText("Page 4")).toBeTruthy();
  });

  it("positive control: a source without one shows no passage block", () => {
    render(<SourceDrawer title="Sources" sources={[{ source: "r.pdf" }]} onClose={() => {}} />);
    expect(screen.queryByTestId("source-excerpt")).toBeNull();
    expect(screen.queryByText(/^Page /)).toBeNull();
    // CHT-20: the muted state is explained on hover
    expect(screen.getByText("Source not tracked").getAttribute("title")).toMatch(/no index date/);
  });
});

describe("CHT-14 — the conversation list is requested without messages", () => {
  it("lists titles only, and fetches one conversation by id", async () => {
    cpMock.cp.mockResolvedValueOnce({
      conversations: [{ id: "c1", title: "Van", created_at: "", updated_at: "", message_count: 4 }]
    });
    const rows = await listConversations();
    expect(cpMock.cp).toHaveBeenCalledWith("/api/conversations");
    expect(rows[0].messagesLoaded).toBe(false);
    expect(rows[0].messageCount).toBe(4);

    cpMock.cp.mockResolvedValueOnce({
      id: "c1", title: "Van", created_at: "", updated_at: "",
      messages: [{ id: 1, role: "user", content: "hi", metadata: null, created_at: "" }]
    });
    const one = await getConversation("c1");
    expect(cpMock.cp).toHaveBeenLastCalledWith("/api/conversations/c1");
    expect(one.messages).toHaveLength(1);
    expect(one.messagesLoaded).toBeUndefined();
  });

  it("CHT-13: a search goes to the server as ?q=", async () => {
    cpMock.cp.mockResolvedValueOnce({ conversations: [] });
    await listConversations({ q: "whyte ave" });
    expect(cpMock.cp).toHaveBeenCalledWith("/api/conversations?q=whyte%20ave");
  });
});

describe("CHT-13 — searching History", () => {
  const now = new Date("2026-10-06T18:00:00");
  const chats = [
    { id: "a", title: "Whyte Ave break-ins", updatedAt: "2026-10-06T12:00:00", messageCount: 4 },
    { id: "b", title: "Silver van", updatedAt: "2026-07-01T12:00:00", messageCount: 1 }
  ];

  function open(extra: Partial<React.ComponentProps<typeof ChatHistorySheet>> = {}) {
    const props = {
      conversations: chats,
      activeId: null,
      loading: false,
      now,
      onSelect: vi.fn(),
      onRename: vi.fn(),
      ...extra
    };
    render(<ChatHistorySheet {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    return props;
  }

  it("filters titles as you type; rows show a date and a message count", () => {
    open();
    expect(screen.getByText("6h ago · 4 messages")).toBeTruthy();
    expect(screen.getByText(/1 message$/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Filter conversations"), { target: { value: "whyte" } });
    expect(screen.getByRole("button", { name: "Whyte Ave break-ins" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Silver van" })).toBeNull();
  });

  it("says when the list was cut off at 200 — and positive control: not when it wasn't", () => {
    const { unmount } = render(
      <ChatHistorySheet conversations={chats} activeId={null} loading={false} capped onSelect={() => {}} onRename={() => {}} />
    );
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.getByTestId("history-capped").textContent).toBe(
      "Showing your 200 most recent conversations."
    );
    unmount();
    open();
    expect(screen.queryByTestId("history-capped")).toBeNull();
  });

  it("'Search messages too' asks the server and opens a result with its row", async () => {
    const hit = { id: "old", title: "Older chat about a van", updatedAt: "2025-01-01T00:00:00", messageCount: 9 };
    const onSearch = vi.fn().mockResolvedValue([hit]);
    const props = open({ onSearch });
    fireEvent.change(screen.getByLabelText("Filter conversations"), { target: { value: "van" } });
    fireEvent.click(screen.getByRole("button", { name: "Search messages too" }));
    await waitFor(() => expect(screen.getByTestId("history-search-results")).toBeTruthy());
    expect(onSearch).toHaveBeenCalledWith("van");
    fireEvent.click(screen.getByRole("button", { name: "Older chat about a van" }));
    expect(props.onSelect).toHaveBeenCalledWith("old", hit);
  });

  it("positive control: no server search button without onSearch", () => {
    open();
    fireEvent.change(screen.getByLabelText("Filter conversations"), { target: { value: "van" } });
    expect(screen.queryByRole("button", { name: "Search messages too" })).toBeNull();
  });
});

describe("CHT-16 — Markdown tables and mixed blocks", () => {
  it("renders a pipe table as a table, with inline formatting in cells", () => {
    const { container } = render(
      <MessageContent text={"| Exhibit | Where |\n|---|---|\n| **E-1** | Locker 3 |\n| E-2 | Lab |"} />
    );
    const table = container.querySelector("table");
    expect(table).toBeTruthy();
    expect(Array.from(table!.querySelectorAll("th")).map((th) => th.textContent)).toEqual(["Exhibit", "Where"]);
    expect(table!.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(table!.querySelector("strong")?.textContent).toBe("E-1");
    expect(container.textContent).not.toContain("|");
  });

  it("splits an intro line followed by a list", () => {
    const { container } = render(<MessageContent text={"Exhibits found:\n- knife\n- phone"} />);
    expect(container.querySelector("p")?.textContent).toBe("Exhibits found:");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.textContent).not.toContain("- knife");
  });

  it("positive control: a sentence with a pipe and no separator stays a paragraph; HTML stays text", () => {
    const { container } = render(<MessageContent text={"a | b <img src=x onerror=alert(1)>"} />);
    expect(container.querySelector("table")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("a | b <img");
  });
});

describe("CHT-10 — the settings line", () => {
  it("names only what was not the default", () => {
    expect(describeAnswerSettings({ topK: 30 })).toBeNull();
    expect(describeAnswerSettings({ topK: 3, filters: { filenames: "invoice" } })).toBe(
      "Searched with 1 filter · 3 passages"
    );
    expect(describeAnswerSettings({ filters: { ingested_from: "2026-01-01", contents: "x" } })).toBe(
      "Searched with 2 filters"
    );
  });
});

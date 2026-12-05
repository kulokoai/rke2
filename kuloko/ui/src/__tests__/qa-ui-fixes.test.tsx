/**
 * QA round (2026-10-26) — UI-02, UI-05, UI-06, UI-07, UI-08.
 * (UI-01, UI-03 and UI-04 live with the Documents tests:
 * gap-docs-register.test.tsx and gap-docs-actions.test.tsx.)
 *
 * UI-02 the Sources drawer and the account menu close on Escape and on a
 *       click outside; the drawer starts below the top bar so its close
 *       button is visible.
 * UI-05 History opens from the sidebar link and is resizable.
 * UI-06 chats can be archived (and restored) or deleted, with confirmation.
 * UI-07 the drawer marks the sources the answer names, and says when a
 *       source has no passage.
 * UI-08 About shows which build is running and why the appliance's version
 *       is unknown.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const cpMock = vi.hoisted(() => ({ cp: vi.fn() }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/controlPlane")>()),
  cp: cpMock.cp,
  postLogout: vi.fn()
}));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: () => false, me: { display_name: "Vanessa Sherman" } })
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));

import { ApiError } from "@/lib/api/controlPlane";
import { SourceDrawer } from "@/components/chat/KulokoChatShell";
import { ChatHistorySheet } from "@/components/chat/ChatHistorySheet";
import { OsAccountMenu } from "@/components/chrome/OsAccountMenu";
import { AboutModal } from "@/components/about/AboutModal";
import { citedSourceKeys } from "@/lib/chat/sources";
import {
  deleteConversation,
  listConversations,
  setConversationArchived
} from "@/lib/api/conversationClient";
import { OS_DOCK_ITEMS, visibleDockItems } from "@/lib/chrome/navConfig";
import { formatBuildDate } from "@/lib/version";

const SRC = resolve(__dirname, "..");

beforeEach(() => {
  cpMock.cp.mockReset();
});
afterEach(() => cleanup());

describe("UI-02 — the Sources drawer closes like a panel should", () => {
  const sources = [{ source: "memo.docx" }];

  it("Escape closes it", () => {
    const onClose = vi.fn();
    render(<SourceDrawer title="Sources for answer 1" sources={sources} onClose={onClose} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a click outside closes it; a click inside does not", () => {
    const onClose = vi.fn();
    render(
      <div>
        <p>the conversation</p>
        <SourceDrawer title="Sources for answer 1" sources={sources} onClose={onClose} />
      </div>
    );
    fireEvent.pointerDown(screen.getByText("Sources for answer 1"));
    expect(onClose).not.toHaveBeenCalled(); // positive control: inside is inert
    fireEvent.pointerDown(screen.getByText("the conversation"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("another sources pill re-targets it rather than closing it", () => {
    const onClose = vi.fn();
    render(
      <div>
        <button type="button" data-opens-sources="">3 sources</button>
        <SourceDrawer title="Sources" sources={sources} onClose={onClose} />
      </div>
    );
    fireEvent.pointerDown(screen.getByText("3 sources"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape is left to a dialog open on top of it (the photo viewer)", () => {
    const onClose = vi.fn();
    render(
      <div>
        <div role="dialog" aria-modal="true">viewer</div>
        <SourceDrawer title="Sources" sources={sources} onClose={onClose} />
      </div>
    );
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.pointerDown(screen.getByText("viewer"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("has a visible close button, and the drawer starts below the top bar", () => {
    const onClose = vi.fn();
    render(<SourceDrawer title="Sources" sources={sources} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close sources panel" }));
    expect(onClose).toHaveBeenCalled();
    // The bug: top: 0 under the z-index 40 top bar hid the header.
    const css = readFileSync(resolve(SRC, "app/globals.css"), "utf8");
    const rule = css.slice(css.indexOf(".sourceDrawer {"), css.indexOf("}", css.indexOf(".sourceDrawer {")));
    expect(rule).toContain("top: var(--k-side-top-h");
    expect(rule).not.toMatch(/\btop: 0;/);
  });
});

describe("UI-02 — the account menu closes on Escape and outside click", () => {
  it("opens, then closes on Escape and on a click elsewhere", () => {
    render(
      <div>
        <p>page</p>
        <OsAccountMenu username="vsherman" showIdentity />
      </div>
    );
    const button = screen.getByRole("button", { name: /Vanessa Sherman/ });
    fireEvent.click(button);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("menuitem", { name: /Profile/ }));
    expect(screen.getByRole("menu")).toBeInTheDocument(); // positive control: inside stays open
    fireEvent.mouseDown(screen.getByText("page"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("UI-07 — the drawer says which sources the answer names", () => {
  const sources = [
    { source: "throwaway_memo.docx", excerpt: "The relay code is falcon-207.", page: 2 },
    { source: "throwaway_flyer.pdf" },
    { source: "unrelated.txt", excerpt: "Something else." }
  ];
  const answer = "The code is falcon-207.\nSources: throwaway_memo.docx, throwaway_flyer.pdf";

  it("matches whole file names only", () => {
    const keys = citedSourceKeys(sources, answer);
    expect([...keys].sort()).toEqual(["throwaway_flyer.pdf", "throwaway_memo.docx"]);
    expect(citedSourceKeys([{ source: "a.pdf" }], "see data.pdf").size).toBe(0);
    expect(citedSourceKeys([{ source: "report.pdf" }], "See report.pdf.").size).toBe(1);
  });

  it("marks the named ones, lists them first, and says so", () => {
    render(<SourceDrawer title="Sources" sources={sources} answerText={answer} onClose={() => {}} />);
    expect(screen.getAllByTestId("source-cited")).toHaveLength(2);
    expect(screen.getByTestId("source-cited-note").textContent).toContain("names 2 of these 3 sources");
    // The excerpt and page are on the row (CHT-09) …
    expect(screen.getByText("The relay code is falcon-207.")).toBeInTheDocument();
    expect(screen.getByText("Page 2")).toBeInTheDocument();
    // … and a source without one says so instead of showing nothing.
    expect(screen.getAllByTestId("source-no-excerpt")).toHaveLength(1);
  });

  it("positive control: an answer that names nothing marks nothing", () => {
    render(<SourceDrawer title="Sources" sources={sources} answerText="No names here." onClose={() => {}} />);
    expect(screen.queryByTestId("source-cited")).toBeNull();
    expect(screen.queryByTestId("source-cited-note")).toBeNull();
  });
});

describe("UI-05 — History is reachable from the sidebar and resizable", () => {
  const chats = [{ id: "a", title: "What is the amber falcon relay code?", updatedAt: new Date().toISOString() }];

  it("the sidebar has a Chat history entry, for holders of query.history.view only", () => {
    const item = OS_DOCK_ITEMS.find((i) => i.id === "history");
    expect(item).toMatchObject({ href: "/chat?history=1", sidebarLabel: "Chat history" });
    const has = (slugs: string[]) => (s: string) => slugs.includes(s);
    expect(visibleDockItems("chat", has(["query.run", "query.history.view"])).map((i) => i.id)).toContain("history");
    expect(visibleDockItems("chat", has(["query.run"])).map((i) => i.id)).not.toContain("history");
  });

  it("an open request (the link) opens the sheet", () => {
    const { rerender } = render(
      <ChatHistorySheet conversations={chats} activeId={null} loading={false} onSelect={() => {}} onRename={() => {}} />
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(
      <ChatHistorySheet
        conversations={chats}
        activeId={null}
        loading={false}
        onSelect={() => {}}
        onRename={() => {}}
        openRequest="1"
      />
    );
    expect(screen.getByRole("dialog", { name: "Conversations" })).toBeInTheDocument();
  });

  it("is wider than before and widens from the keyboard; the width is remembered", () => {
    window.localStorage.removeItem("kuloko.chatHistoryWidth");
    render(
      <ChatHistorySheet conversations={chats} activeId={null} loading={false} onSelect={() => {}} onRename={() => {}} />
    );
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const sheet = screen.getByRole("dialog");
    expect(sheet.style.width).toBe("min(440px, 92vw)");
    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize history panel" }), { key: "ArrowLeft" });
    expect(sheet.style.width).toBe("min(480px, 92vw)");
    expect(window.localStorage.getItem("kuloko.chatHistoryWidth")).toBe("480");
    window.localStorage.removeItem("kuloko.chatHistoryWidth");
  });
});

describe("UI-06 — archive and delete chats", () => {
  const chats = [
    { id: "a", title: "Amber falcon", updatedAt: new Date().toISOString(), messageCount: 2 },
    { id: "b", title: "Throwaway sheet", updatedAt: new Date().toISOString(), messageCount: 4 }
  ];

  function renderSheet(overrides: Partial<React.ComponentProps<typeof ChatHistorySheet>> = {}) {
    const props = {
      conversations: chats,
      activeId: null,
      loading: false,
      onSelect: vi.fn(),
      onRename: vi.fn(),
      onArchive: vi.fn(async () => {}),
      onDelete: vi.fn(async () => {}),
      onLoadArchived: vi.fn(async () => [chats[1]]),
      ...overrides
    };
    render(<ChatHistorySheet {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    return props;
  }

  it("Archive archives at once and offers Undo", async () => {
    const props = renderSheet();
    fireEvent.click(screen.getAllByRole("button", { name: "Archive" })[0]);
    await waitFor(() => expect(props.onArchive).toHaveBeenCalledWith("a", true, chats[0]));
    expect(await screen.findByText(/Archived “Amber falcon”/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(props.onArchive).toHaveBeenCalledWith("a", false, chats[0]));
  });

  it("Delete asks first; Cancel deletes nothing; Delete chat deletes", async () => {
    const props = renderSheet();
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    const confirm = screen.getByRole("group", { name: "Delete Amber falcon" });
    expect(within(confirm).getByText(/removed from your history/)).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(props.onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(props.onDelete).toHaveBeenCalledWith("a"));
    expect(await screen.findByText(/Deleted “Amber falcon”/)).toBeInTheDocument();
  });

  it("a failed delete says so", async () => {
    renderSheet({ onDelete: vi.fn(async () => { throw new Error("nope"); }) });
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));
    expect(await screen.findByText(/Couldn't delete “Amber falcon”/)).toBeInTheDocument();
  });

  it("Archived chats lists them with Restore", async () => {
    const props = renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Archived chats" }));
    const list = await screen.findByTestId("history-archived");
    expect(within(list).getByText("Throwaway sheet")).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(props.onArchive).toHaveBeenCalledWith("b", false, chats[1]));
    expect(await screen.findByText(/Restored “Throwaway sheet”/)).toBeInTheDocument();
  });

  it("positive control: without the handlers (chats not saved) there is no Archive or Delete", () => {
    renderSheet({ onArchive: undefined, onDelete: undefined, onLoadArchived: undefined });
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Rename" })).toHaveLength(2);
  });

  it("the client calls the conversation routes", async () => {
    cpMock.cp.mockResolvedValue({ conversations: [] });
    await listConversations({ archived: true });
    expect(cpMock.cp).toHaveBeenLastCalledWith("/api/conversations?archived=true");
    await setConversationArchived("c 1", true);
    expect(cpMock.cp).toHaveBeenLastCalledWith("/api/conversations/c%201", {
      method: "PATCH",
      body: JSON.stringify({ archived: true })
    });
    await deleteConversation("c1");
    expect(cpMock.cp).toHaveBeenLastCalledWith("/api/conversations/c1", { method: "DELETE" });
  });

  it("the server soft-deletes, audits, and every route ignores a deleted chat", () => {
    const api = readFileSync(resolve(SRC, "../../backend/kuloko_api/routers/conversations.py"), "utf8");
    expect(api).not.toMatch(/DELETE FROM conversations/);
    expect(api).toContain("SET deleted_at = now()");
    expect(api).toContain('"conversation.delete"');
    expect(api).toContain('_LIVE = "user_id = :uid AND deleted_at IS NULL"');
    expect(api).toContain("c.deleted_at IS NULL AND c.archived_at IS");
  });
});

describe("UI-08 — About says which build this is", () => {
  it("shows the appliance's level and build alongside its version", async () => {
    cpMock.cp.mockResolvedValue({
      api_version: "0.1.0",
      api_level: 2,
      build: { id: "src-8296270861", date: "2026-10-26T17:29:55+00:00" },
      support_contact: null
    });
    render(<AboutModal open onClose={() => {}} />);
    expect(await screen.findByText("0.1.0")).toBeInTheDocument();
    expect(screen.getByText(/API level 2/)).toBeInTheDocument();
    expect(screen.getByTestId("about-api-build-id").textContent).toBe("src-8296270861");
    expect(screen.getByText(/built Oct 26, 2026, 17:29 UTC/)).toBeInTheDocument();
  });

  it("names the appliance it is talking to (the page's origin in the web UI)", async () => {
    cpMock.cp.mockResolvedValue({ api_version: "0.1.0", support_contact: null });
    render(<AboutModal open onClose={() => {}} />);
    expect((await screen.findByTestId("about-appliance-address")).textContent).toBe(
      window.location.origin
    );
  });

  it("an appliance too old to answer is named as such, not 'Couldn't check'", async () => {
    cpMock.cp.mockRejectedValue(new ApiError(404, "Not Found"));
    render(<AboutModal open onClose={() => {}} />);
    expect((await screen.findByTestId("about-api-failure")).textContent).toMatch(
      /older software than this app/
    );
  });

  it("other failures say what happened", async () => {
    cpMock.cp.mockRejectedValue(new ApiError(502, "bad gateway"));
    render(<AboutModal open onClose={() => {}} />);
    expect((await screen.findByTestId("about-api-failure")).textContent).toBe(
      "Couldn't check (the appliance answered 502)."
    );
  });

  it("an unstamped build says so rather than inventing an id; Escape closes", async () => {
    cpMock.cp.mockResolvedValue({ api_version: "0.1.0", support_contact: null });
    const onClose = vi.fn();
    render(<AboutModal open onClose={onClose} />);
    await screen.findByText("0.1.0");
    expect(screen.getByText("Development build (not stamped)")).toBeInTheDocument();
    expect(screen.queryByTestId("about-ui-build-id")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("formats build dates in UTC and refuses junk", () => {
    expect(formatBuildDate("2026-10-26T17:29:55Z")).toBe("Oct 26, 2026, 17:29 UTC");
    expect(formatBuildDate("not a date")).toBeNull();
    expect(formatBuildDate(null)).toBeNull();
  });

  it("both builds are stamped at build time", () => {
    const next = readFileSync(resolve(SRC, "../next.config.ts"), "utf8");
    expect(next).toContain("KULOKO_BUILD_ID: stamp.id");
    const vite = readFileSync(resolve(SRC, "../../windows-client/app/vite.config.ts"), "utf8");
    expect(vite).toContain('"process.env.KULOKO_BUILD_ID": JSON.stringify(stamp.id)');
    const docker = readFileSync(resolve(SRC, "../../backend/Dockerfile"), "utf8");
    expect(docker).toContain("build-stamp.json");
  });
});

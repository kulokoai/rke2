/**
 * WP-S1 — the one search screen's shell: the history in the sidebar (no
 * History tab), kept current by the chat screen's events; the appliance status
 * light; and the start of a search selecting nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  listConversations: vi.fn(),
  getServiceHealth: vi.fn()
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));
vi.mock("@/lib/api/conversationClient", () => ({ listConversations: api.listConversations }));
vi.mock("@/lib/api/systemStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/systemStatus")>()),
  getServiceHealth: api.getServiceHealth
}));

import { ApplianceStatusLight } from "@/components/chrome/ApplianceStatusLight";
import { SidebarHistory } from "@/components/chrome/SidebarHistory";
import { emitConversationEvent } from "@/lib/chat/conversationEvents";
import { ApiError } from "@/lib/api/controlPlane";

const NOW = new Date("2026-10-26T15:00:00");
const CHATS = [
  { id: "c1", title: "Who was near Lift 3, Oct 18?", updatedAt: "2026-10-26T14:00:00", messages: [], messageCount: 4 },
  { id: "c2", title: "Silver van, last seen", updatedAt: "2026-10-22T10:00:00", messages: [] },
  { id: "c3", title: "Use-of-force policy", updatedAt: "2026-08-01T10:00:00", messages: [] }
];

beforeEach(() => {
  api.listConversations.mockReset();
  api.getServiceHealth.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("SidebarHistory", () => {
  it("lists the caller's searches by when, links each, and marks the open one", async () => {
    api.listConversations.mockResolvedValue(CHATS);
    render(<SidebarHistory activeId="c1" now={NOW} />);
    const open = await screen.findByRole("link", { name: /Who was near Lift 3/ });
    expect(open.getAttribute("href")).toBe("/chat?conversationId=c1");
    expect(open.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: /Silver van/ }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByRole("link", { name: "All searches →" }).getAttribute("href")).toBe("/chat?history=1");
  });

  it("typing shows title matches at once", async () => {
    api.listConversations.mockImplementation(async (opts?: { q?: string }) => (opts?.q ? [] : CHATS));
    render(<SidebarHistory now={NOW} />);
    await screen.findByRole("link", { name: /Silver van/ });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search your history" }), { target: { value: "van" } });
    expect(screen.getByRole("link", { name: /Silver van/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Lift 3/ })).toBeNull();
  });

  it("BUG FIX: a FOLLOW-UP question is found too, by typing alone (not just the first question, which is the title)", async () => {
    // "red jacket" was asked as a follow-up inside c1, whose title is its
    // first question. Only the server, searching the messages, can find it.
    api.listConversations.mockImplementation(async (opts?: { q?: string }) =>
      opts?.q === "red jacket" ? [CHATS[0]] : CHATS);
    render(<SidebarHistory now={NOW} />);
    await screen.findByRole("link", { name: /Silver van/ });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search your history" }), { target: { value: "red jacket" } });
    // No Enter: the server is asked after the typing pause.
    expect(await screen.findByRole("link", { name: /Who was near Lift 3/ })).toBeTruthy();
    expect(api.listConversations).toHaveBeenLastCalledWith({ q: "red jacket" });
    expect(screen.queryByRole("link", { name: /Silver van/ })).toBeNull();
  });

  it("one request per pause, and a slower earlier answer never overwrites a newer one", async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    api.listConversations.mockImplementation((opts?: { q?: string }) => {
      if (!opts?.q) return Promise.resolve(CHATS);
      if (opts.q === "lift") return new Promise((r) => { resolveFirst = r; });
      return Promise.resolve([CHATS[1]]);
    });
    render(<SidebarHistory now={NOW} />);
    await screen.findByRole("link", { name: /Silver van/ });
    const box = screen.getByRole("searchbox", { name: "Search your history" });
    fireEvent.change(box, { target: { value: "l" } });
    fireEvent.change(box, { target: { value: "li" } });
    fireEvent.change(box, { target: { value: "lift" } });
    await waitFor(() => expect(api.listConversations).toHaveBeenCalledWith({ q: "lift" }));
    expect(api.listConversations).not.toHaveBeenCalledWith({ q: "l" });
    fireEvent.change(box, { target: { value: "silver" } });
    await screen.findByRole("link", { name: /Silver van/ });
    await act(async () => resolveFirst([CHATS[2]]));
    expect(screen.queryByRole("link", { name: /Use-of-force/ })).toBeNull();
  });

  it("Enter asks at once, and clearing the box brings the full list back", async () => {
    api.listConversations.mockImplementation(async (opts?: { q?: string }) => (opts?.q ? [CHATS[2]] : CHATS));
    render(<SidebarHistory now={NOW} />);
    await screen.findByRole("link", { name: /Silver van/ });
    const box = screen.getByRole("searchbox", { name: "Search your history" });
    fireEvent.change(box, { target: { value: "notification" } });
    fireEvent.submit(box.closest("form")!);
    expect(await screen.findByRole("link", { name: /Use-of-force/ })).toBeTruthy();
    fireEvent.change(box, { target: { value: "" } });
    expect(screen.getByRole("link", { name: /Silver van/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Who was near Lift 3/ })).toBeTruthy();
  });

  it("follows the chat screen: a new or renamed search moves to the top, a removed one goes", async () => {
    api.listConversations.mockResolvedValue(CHATS);
    render(<SidebarHistory now={NOW} />);
    await screen.findByRole("link", { name: /Silver van/ });
    act(() => emitConversationEvent({
      type: "upsert",
      item: { id: "c4", title: "Pictures of skiing", updatedAt: "2026-10-26T14:55:00" }
    }));
    const titles = () => screen.getAllByRole("link").map((a) => a.textContent ?? "").filter((t) => !t.startsWith("All"));
    expect(titles()[0]).toMatch(/^Pictures of skiing/);
    act(() => emitConversationEvent({ type: "remove", id: "c2" }));
    expect(screen.queryByRole("link", { name: /Silver van/ })).toBeNull();
    // Exactly one list was fetched: the rest came from the events.
    expect(api.listConversations).toHaveBeenCalledTimes(1);
  });

  it("a failed load says so rather than showing an empty history", async () => {
    api.listConversations.mockRejectedValue(new Error("down"));
    render(<SidebarHistory now={NOW} />);
    expect(await screen.findByText("Couldn't load your history.")).toBeTruthy();
  });
});

describe("ApplianceStatusLight", () => {
  const has = (slugs: string[]) => (s: string) => slugs.includes(s);

  it("is not shown to a caller the health route would refuse, and asks nothing", () => {
    const { container } = render(<ApplianceStatusLight hasPerm={has(["query.run"])} />);
    expect(container.innerHTML).toBe("");
    expect(api.getServiceHealth).not.toHaveBeenCalled();
  });

  it("positive control: an admin sees OK when every service answers", async () => {
    api.getServiceHealth.mockResolvedValue({ services: { ollama: true, qdrant: true }, probe_timeout_seconds: 2 });
    render(<ApplianceStatusLight hasPerm={has(["audit.view"])} />);
    const light = await screen.findByRole("link", { name: "Appliance status: Appliance OK" });
    expect(light.getAttribute("href")).toBe("/appliance");
    expect(light.getAttribute("data-state")).toBe("ok");
  });

  it("counts the services that are down, and says when it couldn't check", async () => {
    api.getServiceHealth.mockResolvedValueOnce({ services: { ollama: false, qdrant: true, docling: false }, probe_timeout_seconds: 2 });
    const { unmount } = render(<ApplianceStatusLight hasPerm={has(["users.manage"])} />);
    expect(await screen.findByText("2 services down")).toBeTruthy();
    unmount();
    api.getServiceHealth.mockRejectedValueOnce(new Error("refused"));
    render(<ApplianceStatusLight hasPerm={has(["users.manage"])} />);
    const light = await screen.findByRole("link", { name: "Appliance status: Status unknown" });
    expect(light.getAttribute("data-state")).toBe("unknown");
  });

  it("an appliance without the health route (404) shows no light, and is not asked again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.getServiceHealth.mockRejectedValue(new ApiError(404, "Not Found"));
    const { container } = render(<ApplianceStatusLight hasPerm={has(["audit.view"])} />);
    await waitFor(() => expect(api.getServiceHealth).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(container.innerHTML).toBe("");
    await act(async () => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    expect(api.getServiceHealth).toHaveBeenCalledTimes(1);
  });
});

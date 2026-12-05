import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { OsHomeLanding } from "@/components/chrome/OsHomeLanding";
import { listConversations } from "@/lib/api/conversationClient";
import {
  formatRecentWhen,
  greetingForHour,
  LANDING_DRAFT_KEY,
  LANDING_RECENT_LIMIT
} from "@/lib/chrome/landing";
import type { ConversationDto } from "@/lib/types/conversation";

const authState = vi.hoisted(() => ({
  perms: new Set<string>(["query.run"]),
  displayName: "Cassie" as string | null,
  username: "cassie"
}));
const listState = vi.hoisted(() => ({ rows: [] as ConversationDto[] }));
const navState = vi.hoisted(() => ({ push: vi.fn() }));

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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navState.push })
}));

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({
    me: {
      id: "u1",
      username: authState.username,
      display_name: authState.displayName,
      permissions: [...authState.perms]
    },
    status: "authenticated" as const,
    permissions: authState.perms,
    hasPerm: (slug: string) => authState.perms.has(slug),
    refresh: async () => {}
  }),
  useSession: () => ({
    data: { user: { username: authState.username } },
    status: "authenticated" as const
  })
}));

vi.mock("@/lib/api/conversationClient", () => ({
  listConversations: vi.fn(async () => listState.rows)
}));

function chat(id: string, title: string, updatedAt: string): ConversationDto {
  return { id, title, createdAt: updatedAt, updatedAt, messages: [] };
}

afterEach(() => {
  cleanup();
  listState.rows = [];
  authState.perms = new Set(["query.run"]);
  authState.displayName = "Cassie";
  navState.push.mockReset();
  vi.mocked(listConversations).mockImplementation(async () => listState.rows);
  sessionStorage.clear();
});

describe("landing helpers", () => {
  it("greets by local hour", () => {
    expect(greetingForHour(8)).toBe("Good morning");
    expect(greetingForHour(14)).toBe("Good afternoon");
    expect(greetingForHour(21)).toBe("Good evening");
  });

  it("formats recents without inventing a timestamp", () => {
    const now = new Date("2026-09-17T18:00:00");
    expect(formatRecentWhen("2026-09-17T17:59:30", now)).toBe("Just now");
    expect(formatRecentWhen("2026-09-17T17:10:00", now)).toBe("50m ago");
    expect(formatRecentWhen("2026-09-16T12:00:00", now)).toBe("Yesterday");
    expect(formatRecentWhen("not-a-date", now)).toBe("");
  });
});

describe("OsHomeLanding", () => {
  const noon = new Date("2026-09-17T12:00:00");

  it("greets with formatIdentity and caps recents at six", async () => {
    listState.rows = Array.from({ length: 8 }, (_, i) =>
      chat(`c${i}`, `Chat ${i}`, `2026-09-17T1${i}:00:00Z`)
    );
    render(<OsHomeLanding now={noon} />);
    expect(screen.getByText("Good afternoon, Cassie (cassie)")).toBeTruthy();
    // The recent-chat cards (UI-05 added one more link: "All chats").
    const recentLinks = () =>
      screen.getAllByRole("link").filter((a) => a.getAttribute("href")?.startsWith("/chat?conversationId="));
    await waitFor(() => expect(recentLinks().length).toBe(LANDING_RECENT_LIMIT));
    expect(screen.getByRole("link", { name: /Chat 7/ })).toHaveAttribute(
      "href",
      "/chat?conversationId=c7"
    );
    expect(screen.queryByText("Chat 1")).toBeNull();
    // UI-05: the whole history is one click from Home.
    expect(screen.getByRole("link", { name: "All chats →" })).toHaveAttribute("href", "/chat?history=1");
  });

  it("omits the composer when query.run is absent", async () => {
    authState.perms = new Set();
    listState.rows = [];
    render(<OsHomeLanding now={noon} />);
    await waitFor(() => expect(screen.getByText("No recent chats.")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Ask" })).toBeNull();
  });

  it("hands draft text to /chat without creating a conversation", async () => {
    listState.rows = [];
    render(<OsHomeLanding now={noon} />);
    await waitFor(() => expect(screen.getByText("No recent chats.")).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText("Ask anything to begin a conversation"), {
      target: { value: "What is in the register?" }
    });
    fireEvent.submit(screen.getByRole("button", { name: "Ask" }).closest("form") as HTMLFormElement);
    expect(sessionStorage.getItem(LANDING_DRAFT_KEY)).toBe("What is in the register?");
    expect(navState.push).toHaveBeenCalledWith("/chat");
  });

  it("Enter asks; Ctrl+Enter does not; an empty box goes nowhere", async () => {
    listState.rows = [];
    render(<OsHomeLanding now={noon} />);
    await waitFor(() => expect(screen.getByText("No recent chats.")).toBeTruthy());
    const box = screen.getByPlaceholderText("Ask anything to begin a conversation");

    fireEvent.keyDown(box, { key: "Enter" });
    expect(navState.push).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: "Where was the van?" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(navState.push).not.toHaveBeenCalled();

    fireEvent.keyDown(box, { key: "Enter" });
    expect(sessionStorage.getItem(LANDING_DRAFT_KEY)).toBe("Where was the van?");
    expect(navState.push).toHaveBeenCalledWith("/chat");
  });

  it("says a load failure omitted recents rather than estimating them", async () => {
    const { listConversations } = await import("@/lib/api/conversationClient");
    vi.mocked(listConversations).mockRejectedValueOnce(new Error("unavailable"));
    render(<OsHomeLanding now={noon} />);
    await waitFor(() =>
      expect(screen.getByText(/omitted rather than estimated/i)).toBeTruthy()
    );
  });
});

describe("Phase 2 landing wiring", () => {
  const src = resolve(__dirname, "..");
  const read = (rel: string) => readFileSync(resolve(src, rel), "utf8");

  it("home is the OS landing and the dashboard lives at /appliance", () => {
    expect(read("app/page.tsx")).toContain("OsHomeLanding");
    expect(read("app/page.tsx")).not.toContain("ApplianceDashboard");
    expect(read("app/appliance/page.tsx")).toContain("ApplianceDashboard");
    expect(read("components/layout/AppSidebarShell.tsx")).toContain("chatMain--landing");
    expect(read("components/chat/KulokoChatShell.tsx")).toContain("LANDING_DRAFT_KEY");
  });

  it("uses a self-hosted blurred landscape, not a remote image", () => {
    const css = read("styles/kuloko-os-chrome.css");
    expect(css).toContain('url("/os/landing-sky.jpg")');
    expect(css).toContain("filter: blur(24px)");
    expect(css).not.toMatch(/https?:\/\//);
    expect(read("components/chrome/OsAppChrome.tsx")).toContain("k-os-shell--sky");
  });
});

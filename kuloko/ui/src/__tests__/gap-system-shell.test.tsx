/**
 * UI gap audit — SYS shell items: SYS-05 (Audit reads ?action), SYS-13 (a
 * policies.manage holder can navigate to the policies), SYS-17 (dock name on
 * focus), SYS-19 (banner steps without slug names), SYS-20 (Home for users
 * who can't chat), SYS-29 (About shows the API version and support line).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const api = vi.hoisted(() => ({ cp: vi.fn() }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp
}));

const authState = vi.hoisted(() => ({ perms: new Set<string>() }));
vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({
    me: { id: "u1", username: "rec", display_name: null, permissions: [...authState.perms] },
    status: "authenticated" as const,
    permissions: authState.perms,
    hasPerm: (slug: string) => authState.perms.has(slug),
    refresh: async () => {}
  }),
  useSession: () => ({ data: { user: { username: "rec" } }, status: "authenticated" as const })
}));

vi.mock("@/lib/api/conversationClient", () => ({ listConversations: vi.fn(async () => []) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>{children}</a>
  )
}));

import { AdminFloorBanner } from "@/components/ui/StandingBanner";
import { OsHomeLanding } from "@/components/chrome/OsHomeLanding";
import { AboutModal } from "@/components/about/AboutModal";
import { AuditScreen } from "@/components/admin/AuditScreen";
import { visibleSidebarSections } from "@/lib/chrome/navConfig";

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset();
  authState.perms = new Set();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("SYS-19 — the administrator banner gives steps, not slugs", () => {
  it("one administrator: says how, in screen names", () => {
    render(<AdminFloorBanner adminCount={1} />);
    const text = screen.getByTestId("standing-banner").textContent ?? "";
    expect(text).toContain("Administrators role");
    expect(text).not.toContain("groups.manage");
  });

  it("zero administrators: no slug jargon either", () => {
    render(<AdminFloorBanner adminCount={0} />);
    const text = screen.getByTestId("standing-banner").textContent ?? "";
    expect(text).toContain("Administrators role");
    expect(text).not.toContain("groups.manage");
  });
});

describe("SYS-20 — Home for an account that can't chat", () => {
  it("lists only the apps it holds, each with a purpose, and a visible Recent chats heading", async () => {
    authState.perms = new Set(["source.view", "audit.view"]);
    render(<OsHomeLanding now={new Date("2026-10-06T10:00:00")} />);
    expect(screen.getByRole("heading", { name: "Your apps" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Documents/ }).getAttribute("href")).toBe("/documents");
    expect(screen.getByRole("link", { name: /Audit Log/ }).getAttribute("href")).toBe("/admin/audit");
    expect(screen.queryByRole("link", { name: /Users/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Chat/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Recent chats" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("No recent chats.")).toBeTruthy());
  });

  it("positive control: a chat user gets the question box, not the apps row", async () => {
    authState.perms = new Set(["query.run", "source.view"]);
    render(<OsHomeLanding now={new Date("2026-10-06T10:00:00")} />);
    expect(screen.getByRole("button", { name: "Ask" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Your apps" })).toBeNull();
    await waitFor(() => expect(screen.getByText("No recent chats.")).toBeTruthy());
  });
});

describe("SYS-13 — policies are reachable from the nav", () => {
  const has = (slugs: string[]) => (s: string) => slugs.includes(s);
  it("policies.manage alone shows the Models & Policies entry", () => {
    const items = visibleSidebarSections(has(["policies.manage"])).flatMap((s) => s.items);
    const models = items.find((i) => i.id === "models");
    expect(models?.sidebarLabel).toBe("Models & Policies");
  });
  it("positive control: nobody without either slug sees it", () => {
    const items = visibleSidebarSections(has(["query.run"])).flatMap((s) => s.items);
    expect(items.find((i) => i.id === "models")).toBeUndefined();
  });
});

describe("SYS-17 — dock names show on keyboard focus", () => {
  it("the label is revealed by focus-within, not only by pointer position", () => {
    const css = readFileSync(resolve(__dirname, "../styles/gap-system.css"), "utf8");
    expect(css).toMatch(/\.k-os-dock-item:focus-within \.k-os-dock-label\s*\{[^}]*opacity:\s*1/);
  });
});

describe("SYS-29 — About is useful for a support call", () => {
  it("shows the API version and the configured support contact, and no git footnote", async () => {
    api.cp.mockImplementation(async (path: string) => {
      if (path === "/api/dashboard/about") return { api_version: "0.1.0", support_contact: "Synciant support, 555-0100" };
      return {};
    });
    render(<AboutModal open onClose={() => {}} />);
    expect(await screen.findByText("0.1.0")).toBeTruthy();
    expect(screen.getByText("Synciant support, 555-0100")).toBeTruthy();
    expect(screen.queryByText(/git push/)).toBeNull();
  });

  it("an unset support contact is omitted, not a placeholder", async () => {
    api.cp.mockImplementation(async () => ({ api_version: "0.1.0", support_contact: null }));
    render(<AboutModal open onClose={() => {}} />);
    expect(await screen.findByText("0.1.0")).toBeTruthy();
    expect(screen.queryByText("Support")).toBeNull();
  });
});

describe("SYS-05 — Audit reads its action filter from the link", () => {
  it("?action=authz.denied filters the first-visible query", async () => {
    window.history.replaceState(null, "", "/admin/audit?action=authz.denied");
    api.cp.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/audit")) return { total: 0, items: [] };
      return { users: [] };
    });
    render(<AuditScreen />);
    await waitFor(() =>
      expect(api.cp.mock.calls.some(([p]) => String(p).includes("action=authz.denied"))).toBe(true)
    );
    expect((screen.getByPlaceholderText(/action prefix/) as HTMLInputElement).value).toBe("authz.denied");
  });

  it("positive control: no parameter, no filter", async () => {
    api.cp.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/audit")) return { total: 0, items: [] };
      return { users: [] };
    });
    render(<AuditScreen />);
    await waitFor(() => expect(api.cp.mock.calls.some(([p]) => String(p).startsWith("/api/audit"))).toBe(true));
    expect(api.cp.mock.calls.some(([p]) => String(p).includes("action="))).toBe(false);
  });
});

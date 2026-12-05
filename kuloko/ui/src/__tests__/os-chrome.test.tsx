import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { OsAppChrome } from "@/components/chrome/OsAppChrome";
import {
  firstDockHref,
  itemIsVisible,
  segmentForPath,
  visibleDockItems,
  visibleSegments
} from "@/lib/chrome/navConfig";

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

function has(slugs: string[]) {
  const set = new Set(slugs);
  return (slug: string) => set.has(slug);
}

describe("OS chrome nav config", () => {
  it("hides admin apps from a workspace-only user", () => {
    const perm = has(["query.run", "prompt.use", "source.view"]);
    const chat = visibleDockItems("chat", perm).map((item) => item.id);
    // WP-AC5b: changed on purpose — "My cases" is for every session (anyone may be a case member).
    // Merge of inventory: Data (query.run) is Mike Rosen's structured-data screen.
    expect(chat).toEqual(["home", "chat", "prompts", "documents", "cases", "data", "appliance"]);
    expect(visibleDockItems("admin", perm)).toEqual([]);
    expect(visibleSegments(perm)).toEqual(["chat"]);
  });

  it("shows Agents only when an agent slug is held", () => {
    const perm = has(["query.run", "agent.create"]);
    expect(visibleSegments(perm)).toEqual(["chat", "agents"]);
    expect(visibleDockItems("agents", perm).map((item) => item.id)).toEqual([
      "agents",
      "workflows"
    ]);
  });

  it("empty slugs are visible to every authenticated caller", () => {
    const none = has([]);
    expect(itemIsVisible({ id: "home", href: "/", label: "Home", segment: "chat", slugs: [] }, none)).toBe(
      true
    );
    expect(visibleDockItems("chat", none).map((item) => item.id)).toEqual(["home", "cases", "appliance"]);
  });

  it("shows Appliance on the Chat dock now that /appliance exists", () => {
    const any = has([]);
    expect(
      itemIsVisible(
        { id: "appliance", href: "/appliance", label: "Appliance", segment: "chat", slugs: [] },
        any
      )
    ).toBe(true);
    expect(visibleDockItems("chat", any).map((item) => item.id)).toEqual(["home", "cases", "appliance"]);
  });

  it("maps paths onto the Chat / Agents / Admin banks", () => {
    expect(segmentForPath("/")).toBe("chat");
    expect(segmentForPath("/prompts/builder")).toBe("chat");
    expect(segmentForPath("/workflows")).toBe("agents");
    expect(segmentForPath("/admin/groups")).toBe("admin");
    expect(segmentForPath("/appliance")).toBe("chat");
    expect(firstDockHref("admin", has(["audit.view"]))).toBe("/admin/audit");
  });
});

describe("OsAppChrome", () => {
  it("renders only permitted segment tabs and dock labels", () => {
    render(
      <OsAppChrome pathname="/chat" hasPerm={has(["query.run"])}>
        <p>stage</p>
      </OsAppChrome>
    );
    expect(screen.getByRole("tab", { name: "Chat" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Admin" })).toBeNull();
    expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Chat" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Users" })).toBeNull();
    expect(screen.getByRole("link", { name: "Appliance" })).toBeTruthy();
  });

  it("swaps the dock bank when the segment control is used", () => {
    render(
      <OsAppChrome
        pathname="/"
        hasPerm={has(["query.run", "users.manage", "groups.manage"])}
        extraDock={{ label: "New chat", onClick: () => {} }}
      >
        <p>stage</p>
      </OsAppChrome>
    );
    expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Admin" }));
    expect(screen.getByRole("link", { name: "Users" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Roles" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Chat" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
  });

  it("fades the stage when Chat / Agents / Admin switches", () => {
    const chrome = readFileSync(
      resolve(__dirname, "../components/chrome/OsAppChrome.tsx"),
      "utf8"
    );
    const css = readFileSync(resolve(__dirname, "../styles/kuloko-os-chrome.css"), "utf8");
    expect(chrome).toContain("key={safeActive}");
    expect(chrome).toContain("k-os-stage");
    expect(css).toContain("animation: k-os-fade");
    expect(css).toContain("@keyframes k-os-fade");
  });

  it("uses the dense records stage on Admin routes", () => {
    const { container } = render(
      <OsAppChrome pathname="/admin/users" hasPerm={has(["users.manage"])}>
        <p>stage</p>
      </OsAppChrome>
    );
    expect(container.querySelector(".k-os-stage--records")).toBeTruthy();
  });

  it("does not use the records stage on Chat", () => {
    const { container } = render(
      <OsAppChrome pathname="/chat" hasPerm={has(["query.run"])}>
        <p>stage</p>
      </OsAppChrome>
    );
    expect(container.querySelector(".k-os-stage--records")).toBeNull();
  });

  it("puts the blurred sky behind Home chrome, not other routes", () => {
    const { container: home } = render(
      <OsAppChrome pathname="/" hasPerm={has(["query.run"])}>
        <p>stage</p>
      </OsAppChrome>
    );
    expect(home.querySelector(".k-os-shell--sky")).toBeTruthy();
    const { container: chat } = render(
      <OsAppChrome pathname="/chat" hasPerm={has(["query.run"])}>
        <p>stage</p>
      </OsAppChrome>
    );
    expect(chat.querySelector(".k-os-shell--sky")).toBeNull();
  });

  it("names the nearest dock app underneath the icon while rolling", () => {
    render(
      <OsAppChrome
        pathname="/chat"
        hasPerm={has(["query.run"])}
        extraDock={{ label: "New chat", onClick: () => {} }}
      >
        <p>stage</p>
      </OsAppChrome>
    );
    const dock = screen.getByRole("navigation", { name: "Apps" });
    const box = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 360,
      right: 56,
      width: 56,
      height: 360,
      toJSON: () => ({})
    };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(box as DOMRect);
    // extra + Home + Chat + Appliance; Chat is index 2 on a FIXED slot strip.
    fireEvent.mouseMove(dock, { clientY: 164 });
    expect(dock.querySelector(".k-os-dock-item.is-named .k-os-dock-label")?.textContent).toBe("Chat");
    fireEvent.mouseLeave(dock);
    expect(dock.querySelector(".k-os-dock-item.is-named")).toBeNull();
    vi.restoreAllMocks();
  });
});

describe("Phase 1 live chrome wiring", () => {
  const src = resolve(__dirname, "..");
  const read = (rel: string) => readFileSync(resolve(src, rel), "utf8");

  it("AppSidebarShell mounts the chrome, the guard, and the admin banner", () => {
    const shell = read("components/layout/AppSidebarShell.tsx");
    expect(shell).toContain("<NavigationGuardProvider>");
    // WP-UX8 (α): the wireframe sidebar replaced the OS dock in the shell.
    expect(shell).toContain("SidebarChrome");
    expect(shell).toContain("OsAccountMenu");
    expect(shell).toContain("AdminFloorBanner");
    expect(shell).toContain("confirmNavigation");
    expect(shell).not.toContain('from "@/components/layout/AppSidebar"');
  });

  it("chat is wrapped in the shared shell and no longer mounts its own sidebar", () => {
    expect(read("app/chat/page.tsx")).toContain("AppSidebarShell");
    const chat = read("components/chat/KulokoChatShell.tsx");
    expect(chat).not.toContain("AppSidebar");
    expect(chat).toContain("ChatHistorySheet");
    expect(chat).not.toContain("ChatHistoryBar");
  });

  it("glass chrome is edged and elevated, not white-on-white", () => {
    const css = read("styles/kuloko-os-chrome.css");
    expect(css).toContain("--k-os-glass-border: rgba(15, 23, 42, 0.16)");
    expect(css).toContain("box-shadow: var(--k-os-elev)");
    expect(css).toContain(".k-os-chat .chatComposer");
    expect(css).toContain(".k-os-shell .k-ui-banner");
    expect(css).not.toContain("--k-os-glass-border: rgba(255, 255, 255, 0.55)");
  });

  it("does not steal position:fixed from the dock when the landing sky is on", () => {
    const css = read("styles/kuloko-os-chrome.css");
    expect(css).toMatch(/\.k-os-dock\s*\{[^}]*position:\s*fixed/);
    expect(css).not.toContain(".k-os-shell--sky > *");
    expect(css).toContain("transform: scale(var(--k-os-dock-scale, 1))");
    expect(css).toContain("flex: 0 0 var(--k-os-dock-size)");
    expect(css).toMatch(/\.k-os-account-btn\s*\{[^}]*padding:\s*0/);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SidebarChrome } from "@/components/chrome/SidebarChrome";
import { itemIsActive, visibleSidebarSections } from "@/lib/chrome/navConfig";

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

const nav = () => screen.getByRole("navigation", { name: "Main" });

beforeEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    // jsdom always has storage; the guard mirrors the component.
  }
});
afterEach(() => vi.restoreAllMocks());

describe("WP-UX8 sidebar sections (the one nav source)", () => {
  it("renders a heading only for a tier the caller holds a slug in", () => {
    // Alba: query + upload only. No Operations, no Admin heading at all.
    const alba = visibleSidebarSections(has(["query.run", "source.upload"]));
    expect(alba.map((s) => s.heading)).toEqual(["Workspace"]);

    const admin = visibleSidebarSections(has(["query.run", "agent.run", "groups.manage"]));
    expect(admin.map((s) => s.heading)).toEqual(["Workspace", "Operations", "Admin"]);
    expect(admin[2].items.map((i) => i.id)).toEqual(["groups", "casetypes"]);
    // WP-AC5b: changed on purpose — Case types is gated on groups.manage.
  });

  it("matches '/' exactly and everything else by prefix", () => {
    const home = { id: "home", href: "/", label: "Home", segment: "chat" as const, slugs: [] };
    const prompts = {
      id: "prompts",
      href: "/prompts",
      label: "Prompts",
      segment: "chat" as const,
      slugs: []
    };
    expect(itemIsActive(home, "/")).toBe(true);
    expect(itemIsActive(home, "/chat")).toBe(false);
    expect(itemIsActive(prompts, "/prompts/builder")).toBe(true);
    expect(itemIsActive(prompts, "/promptsx")).toBe(false);
  });
});

describe("WP-S1 sidebar: search mode", () => {
  it("a search-only user gets New search, their history and My cases, and no Admin", () => {
    render(
      <SidebarChrome
        pathname="/"
        hasPerm={has(["query.run"])}
        extraAction={{ label: "New search", onClick: () => {} }}
        history={<p>history list</p>}
      >
        <p>stage</p>
      </SidebarChrome>
    );
    const sidebar = within(nav());
    expect(sidebar.getByRole("button", { name: "New search" })).toBeTruthy();
    expect(sidebar.getByText("history list")).toBeTruthy();
    // WP-AC5b: changed on purpose — My cases is for every session (anyone may
    // be made a member of a restricted case), so Tools holds that one entry.
    expect(sidebar.getByText("Tools")).toBeTruthy();
    expect(sidebar.getByRole("link", { name: "My cases" }).getAttribute("href")).toBe("/cases");
    expect(sidebar.queryByRole("link", { name: "Documents" })).toBeNull();
    expect(sidebar.queryByRole("link", { name: "Admin" })).toBeNull();
    expect(sidebar.queryByRole("link", { name: "Users" })).toBeNull();
    // Home, Chat and Faces are the search screen itself now, not entries.
    expect(sidebar.queryByRole("link", { name: "Chat" })).toBeNull();
    expect(sidebar.queryByRole("link", { name: "Home" })).toBeNull();
    expect(sidebar.queryByRole("link", { name: "Faces" })).toBeNull();
  });

  it("Tools lists only the apps the caller holds, in order; Admin is one entry", () => {
    render(
      <SidebarChrome
        pathname="/"
        hasPerm={has(["query.run", "source.view", "prompt.use", "agent.run", "groups.manage", "audit.view"])}
      >
        <p>stage</p>
      </SidebarChrome>
    );
    const sidebar = within(nav());
    expect(sidebar.getByText("Tools")).toBeTruthy();
    const tools = sidebar
      .getAllByRole("link")
      .map((a) => a.textContent)
      .filter((t) => ["Documents", "My cases", "Prompts", "Agent Studio", "Workflow Builder"].includes(t ?? ""));
    // Workflow Builder needs agent.create, which this caller lacks.
    // WP-AC5b: changed on purpose — My cases is for every session.
    expect(tools).toEqual(["Documents", "My cases", "Prompts", "Agent Studio"]);
    const admin = sidebar.getByRole("link", { name: "Admin" });
    // The first admin screen this caller may open (navConfig order).
    expect(admin.getAttribute("href")).toBe("/admin/groups");
    // The admin screens themselves are not in the search sidebar.
    expect(sidebar.queryByRole("link", { name: "Roles & permissions" })).toBeNull();
  });

  it("New search is a button (the shell asks the guard) and only for callers who can search", () => {
    const onClick = vi.fn();
    const { unmount } = render(
      <SidebarChrome pathname="/" hasPerm={has(["query.run"])} extraAction={{ label: "New search", onClick }}>
        <p>stage</p>
      </SidebarChrome>
    );
    fireEvent.click(screen.getByRole("button", { name: "New search" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("link", { name: "New search" })).toBeNull();
    unmount();

    render(
      <SidebarChrome pathname="/documents" hasPerm={has(["source.view"])} extraAction={{ label: "New search", onClick }}>
        <p>stage</p>
      </SidebarChrome>
    );
    expect(screen.queryByRole("button", { name: "New search" })).toBeNull();
  });
});

describe("WP-S1 sidebar: admin mode", () => {
  it("on an admin screen the sidebar is the admin menu, with a way back and full names", () => {
    render(
      <SidebarChrome
        pathname="/admin/groups"
        hasPerm={has(["query.run", "groups.manage", "audit.view"])}
        extraAction={{ label: "New search", onClick: () => {} }}
        history={<p>history list</p>}
      >
        <p>stage</p>
      </SidebarChrome>
    );
    const sidebar = within(nav());
    expect(sidebar.getByRole("link", { name: "Back to search" }).getAttribute("href")).toBe("/");
    const groups = sidebar.getByRole("link", { name: "Roles & permissions" });
    expect(groups.getAttribute("href")).toBe("/admin/groups");
    expect(groups.getAttribute("aria-current")).toBe("page");
    expect(sidebar.getByRole("link", { name: "Audit Log" })).toBeTruthy();
    expect(sidebar.getByRole("link", { name: "Appliance" })).toBeTruthy();
    // Admin entries a caller lacks never appear.
    expect(sidebar.queryByRole("link", { name: "Users" })).toBeNull();
    // Search things belong to search mode.
    expect(sidebar.queryByText("history list")).toBeNull();
    expect(sidebar.queryByRole("button", { name: "New search" })).toBeNull();
  });

  it("admin screens keep the dense records stage; the search start has no sky", () => {
    const { container: admin } = render(
      <SidebarChrome pathname="/admin/users" hasPerm={has(["users.manage"])}>
        <p>stage</p>
      </SidebarChrome>
    );
    expect(admin.querySelector(".k-side-stage--records")).toBeTruthy();

    const { container: start } = render(
      <SidebarChrome pathname="/" hasPerm={has(["query.run"])}>
        <p>stage</p>
      </SidebarChrome>
    );
    expect(start.querySelector(".k-side-stage--records")).toBeNull();
    expect(start.querySelector(".k-side-stage--sky")).toBeNull();
  });
});

describe("WP-S1 top bar", () => {
  it("the sidebar can be hidden and the choice is remembered", () => {
    const { unmount } = render(
      <SidebarChrome pathname="/" hasPerm={has(["query.run"])}>
        <p>stage</p>
      </SidebarChrome>
    );
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.getByText("stage")).toBeTruthy();
    unmount();
    render(
      <SidebarChrome pathname="/" hasPerm={has(["query.run"])}>
        <p>stage</p>
      </SidebarChrome>
    );
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
  });

  it("the brand is a link to the search start; the account area renders at the end", () => {
    render(
      <SidebarChrome pathname="/documents" hasPerm={has(["query.run"])} account={<span>account area</span>}>
        <p>stage</p>
      </SidebarChrome>
    );
    expect(screen.getByRole("link", { name: "Kuloko, start a new search" }).getAttribute("href")).toBe("/");
    expect(screen.getByText("account area")).toBeTruthy();
  });

  it("stays self-hosted: no remote URL in the chrome stylesheet", () => {
    const css = readFileSync(resolve(__dirname, "../styles/kuloko-sidebar-chrome.css"), "utf8");
    expect(css).not.toMatch(/https?:\/\//);
    expect(css).toContain('url("/os/landing-sky.jpg")');
  });
});

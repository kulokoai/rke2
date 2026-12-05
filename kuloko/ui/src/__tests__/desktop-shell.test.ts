/**
 * WP-F0D — the Windows client's shell rules that are not Tauri-specific,
 * tested here because the client has no JS test runner of its own (see
 * stylesheet-parity.test.ts for the same arrangement).
 *
 *   - every navigable screen has a route in the desktop app
 *   - a click OR a middle click on an /api/ link is a download, nothing else
 *   - WebView2's native menu only where it edits text, never over media
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { OS_DOCK_ITEMS } from "@/lib/chrome/navConfig";
import { allowsNativeContextMenu } from "../../../windows-client/app/src/shell/contextMenu";
import { apiDownloadPath } from "../../../windows-client/app/src/shell/downloadTarget";

const repo = join(__dirname, "..", "..", "..");
const routesSrc = readFileSync(
  join(repo, "windows-client", "app", "src", "shell", "routes.tsx"),
  "utf8"
);

function desktopRoutes(): string[] {
  const start = routesSrc.indexOf("const STATIC");
  const block = routesSrc.slice(start, routesSrc.indexOf("};", start));
  return Array.from(block.matchAll(/^\s*"(\/[^"]*)":\s*\w+/gm), (m) => m[1]);
}

/** Screens deliberately absent from the desktop app, with the reason. */
const WEB_ONLY: Record<string, string> = {};

describe("desktop route parity", () => {
  it("every nav item the web UI shows has a desktop route", () => {
    const routes = desktopRoutes();
    expect(routes.length).toBeGreaterThan(10); // positive control: the parser found the table
    // The desktop router matches on the pathname (routes.tsx `match`), so a
    // nav item with a query (UI-05's /chat?history=1) needs its path's route.
    const missing = OS_DOCK_ITEMS.filter((item) => item.available !== false)
      .map((item) => item.href.split("?")[0])
      .filter((href) => !routes.includes(href) && !(href in WEB_ONLY));
    // /faces was missing: the nav item silently bounced home in the app.
    expect(missing).toEqual([]);
  });

  it("every desktop route renders a real ui/src/app page", () => {
    const pageFor = (route: string) =>
      join(repo, "ui", "src", "app", ...route.split("/").filter(Boolean), "page.tsx");
    const orphans = desktopRoutes().filter((route) => !existsSync(pageFor(route)));
    expect(orphans).toEqual([]);
  });
});

describe("download interception (shell/downloadTarget.ts)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function pathFor(href: string, type: "click" | "auxclick", button: number): string | null {
    document.body.innerHTML = `<a href="${href}"><span>link</span></a>`;
    let result: string | null = "unset";
    const listener = (event: Event) => {
      result = apiDownloadPath(event as MouseEvent, window.location.href);
      event.preventDefault(); // as the real interceptor does; jsdom can't navigate
    };
    document.addEventListener(type, listener, true);
    document.querySelector("span")!.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, button })
    );
    document.removeEventListener(type, listener, true);
    return result;
  }

  it("positive control: a left click on an /api/ link is a download of that path", () => {
    expect(pathFor("/api/documents/van.jpg", "click", 0)).toBe("/api/documents/van.jpg");
  });

  it("a middle click (auxclick) is the same download, not a new window", () => {
    expect(pathFor("/api/documents/van.jpg?x=1", "auxclick", 1)).toBe("/api/documents/van.jpg?x=1");
  });

  it("a right click is not a download; nor is a non-/api/ or off-origin link", () => {
    expect(pathFor("/api/documents/van.jpg", "auxclick", 2)).toBeNull();
    expect(pathFor("/documents", "click", 0)).toBeNull();
    expect(pathFor("https://example.org/api/documents/x", "click", 0)).toBeNull();
  });
});

describe("WebView2 context-menu policy (shell/contextMenu.ts)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function el(html: string, selector: string): Element {
    document.body.innerHTML = html;
    return document.querySelector(selector)!;
  }

  it("positive control: text fields keep their native menu (cut / copy / paste)", () => {
    expect(allowsNativeContextMenu(el("<textarea></textarea>", "textarea"), "")).toBe(true);
    expect(allowsNativeContextMenu(el('<input type="text">', "input"), "")).toBe(true);
    expect(allowsNativeContextMenu(el('<div contenteditable="true"><b>x</b></div>', "b"), "")).toBe(true);
  });

  it("selected text keeps Copy", () => {
    expect(allowsNativeContextMenu(el("<p>text</p>", "p"), "selected words")).toBe(true);
  });

  it("never over an image or video, even inside a selection", () => {
    expect(allowsNativeContextMenu(el('<img alt="">', "img"), "")).toBe(false);
    expect(allowsNativeContextMenu(el('<img alt="">', "img"), "selected words")).toBe(false);
    expect(allowsNativeContextMenu(el("<video></video>", "video"), "")).toBe(false);
    expect(allowsNativeContextMenu(el('<button><svg><path/></svg></button>', "path"), "")).toBe(false);
  });

  it("nowhere else (no Save as / Inspect over the page)", () => {
    expect(allowsNativeContextMenu(el("<p>text</p>", "p"), "")).toBe(false);
    expect(allowsNativeContextMenu(el('<div contenteditable="false">x</div>', "div"), "")).toBe(false);
    expect(allowsNativeContextMenu(null, "")).toBe(false);
  });
});

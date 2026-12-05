/**
 * The desktop's always-visible connection badge: which appliance, which
 * versions. Rendered only in the Windows build (desktopVersion set).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const versionMock = vi.hoisted(() => ({ desktopVersion: "0.1.0" as string | null }));
vi.mock("@/lib/version", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/version")>()),
  get desktopVersion() {
    return versionMock.desktopVersion;
  }
}));
vi.mock("@/lib/applianceAddress", () => ({
  applianceAddress: async () => "https://query.rag.local"
}));

import { ConnectionBadge, describeConnection, hostOf } from "@/components/chrome/ConnectionBadge";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  versionMock.desktopVersion = "0.1.0";
});

describe("ConnectionBadge", () => {
  it("names the appliance host, its version and API level, and the desktop version", async () => {
    const fetchMock = vi.fn(async () => Response.json({ version: "0.2.0", api_level: 3 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConnectionBadge />);
    const badge = await screen.findByText(
      "query.rag.local · Appliance v0.2.0 (API 3) · Desktop v0.1.0"
    );
    expect(badge.getAttribute("title")).toBe("https://query.rag.local");
    expect(fetchMock).toHaveBeenCalledWith("/api/version");
  });

  it("still names the appliance when it doesn't report a version", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    render(<ConnectionBadge />);
    expect(await screen.findByText("query.rag.local · Desktop v0.1.0")).toBeInTheDocument();
  });

  it("renders nothing, and asks nothing, in the browser build", () => {
    versionMock.desktopVersion = null;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<ConnectionBadge />);
    expect(container.textContent).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("describeConnection / hostOf", () => {
  it("formats what is known and says when nothing is configured", () => {
    expect(describeConnection({ address: null, version: null, apiLevel: null })).toBe(
      "No appliance configured · Desktop v0.1.0"
    );
    expect(hostOf("https://query.rag.local:8443/")).toBe("query.rag.local:8443");
    expect(hostOf("not a url")).toBe("not a url");
  });
});

/**
 * UI gap audit — Audit Log: event explanations, category picker, export,
 * unknown sign-in actors, keyboard rows, request context.
 *
 * AUD-03: Export CSV calls /api/audit/export with the SAME filters the page
 *         sends (and no paging); disabled when nothing matches.
 * AUD-04: rows carry a plain sentence beside the raw action; the Event type
 *         picker sends a category prefix or a full action; "Other" reveals a
 *         debounced free-text prefix.
 * AUD-07: a null actor with detail.username reads as the typed name; any
 *         other null actor reads "System".
 * AUD-08: rows are focusable and Enter expands them.
 * AUD-09: expanded rows show IP and user agent; Result says it in words.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ cp: vi.fn(), cpText: vi.fn(), empty: false }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp,
  cpText: api.cpText
}));

import { AuditScreen } from "@/components/admin/AuditScreen";
import { categoryOf, describeEvent } from "@/components/admin/auditEvents";

const AUDIT = [
  { id: 21, ts: "2026-10-06T12:00:00Z", actor_user_id: "u1", actor_username: "mub", actor_display_name: "Mike Rogers",
    action: "compartment.membership.granted", target_type: "compartment", target_id: "c1", ip: "10.0.0.1",
    user_agent: "Mozilla/5.0 (X11; Linux)", detail: { key: "ia-heron", group_name: "Major Crimes", change: "grant" }, success: true },
  { id: 22, ts: "2026-10-06T12:01:00Z", actor_user_id: null, actor_username: null, actor_display_name: null,
    action: "auth.login.failure", target_type: null, target_id: null, ip: "10.0.0.9",
    user_agent: "curl/8.0", detail: { username: "admin" }, success: false },
  { id: 23, ts: "2026-10-06T12:02:00Z", actor_user_id: null, actor_username: null, actor_display_name: null,
    action: "app.start", target_type: null, target_id: null, ip: null, user_agent: null,
    detail: { version: "1" }, success: true },
  { id: 24, ts: "2026-10-06T12:03:00Z", actor_user_id: "u2", actor_username: "alba", actor_display_name: "Alba",
    action: "document.download", target_type: "document", target_id: "x.pdf", ip: "10.0.0.2", user_agent: null,
    detail: { filename: "x.pdf", reason: "above clearance" }, success: false }
];

const auditCalls = () =>
  api.cp.mock.calls.map(([p]) => p as string).filter((p) => p.startsWith("/api/audit?"));
const lastParams = () => new URLSearchParams(auditCalls().at(-1)!.split("?")[1]);

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset();
  api.cpText.mockReset().mockResolvedValue("id,ts_utc\n");
  api.empty = false;
  api.cp.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/audit?")) return api.empty ? { total: 0, items: [] } : { total: 4, items: AUDIT };
    if (path === "/api/users") throw new Error("forbidden");
    return {};
  });
});

async function ready() {
  render(<AuditScreen />);
  await screen.findByText("compartment.membership.granted");
}

describe("AUD-04 event meaning and picker", () => {
  it("maps actions to sentences and categories, with an Other fallback", () => {
    expect(describeEvent("compartment.membership.granted", { key: "k", group_name: "G" }, true))
      .toBe("Gave G the topic k");
    expect(describeEvent("document.download", { filename: "x.pdf", reason: "above clearance" }, false))
      .toBe("Download refused: x.pdf (above clearance)");
    expect(describeEvent("auth.login.failure", { username: "admin" }, false)).toBe("Sign-in failed: admin");
    expect(describeEvent("brand.new.thing", {}, true)).toBeNull();
    expect(categoryOf("auth.lockout")).toBe("Sign-in");
    expect(categoryOf("agent_brief.legalhold.applied")).toBe("Agent briefs");
    expect(categoryOf("brand.new.thing")).toBe("Other");
  });

  it("shows the sentence beside the raw action", async () => {
    await ready();
    expect(screen.getByText("Gave Major Crimes the topic ia-heron")).toBeTruthy();
    expect(screen.getByText("Download refused: x.pdf (above clearance)")).toBeTruthy();
  });

  it("the picker sends a category prefix or a full action", async () => {
    await ready();
    const pick = screen.getByLabelText("Event type");
    fireEvent.change(pick, { target: { value: "auth." } });
    await waitFor(() => expect(lastParams().get("action")).toBe("auth."));
    fireEvent.change(pick, { target: { value: "auth.login.failure" } });
    await waitFor(() => expect(lastParams().get("action")).toBe("auth.login.failure"));
    fireEvent.change(pick, { target: { value: "" } });
    await waitFor(() => expect(lastParams().get("action")).toBeNull());
    // The free-text box only exists under "Other".
    expect(screen.queryByLabelText("Action prefix")).toBeNull();
  });

  it("Other: typed prefix is debounced, not sent per keystroke", async () => {
    await ready();
    vi.useFakeTimers();
    try {
      fireEvent.change(screen.getByLabelText("Event type"), { target: { value: "__other" } });
      const box = screen.getByLabelText("Action prefix");
      const before = auditCalls().length;
      fireEvent.change(box, { target: { value: "q" } });
      fireEvent.change(box, { target: { value: "qu" } });
      fireEvent.change(box, { target: { value: "query." } });
      expect(auditCalls().length).toBe(before);
      await act(async () => { vi.advanceTimersByTime(350); });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(lastParams().get("action")).toBe("query."));
    expect(auditCalls().filter((p) => new URLSearchParams(p.split("?")[1]).get("action") === "q")).toHaveLength(0);
  });
});

describe("AUD-03 export", () => {
  it("exports with the page's filters and no paging", async () => {
    await ready();
    fireEvent.change(screen.getByLabelText("Event type"), { target: { value: "auth." } });
    fireEvent.change(screen.getByLabelText("Outcome"), { target: { value: "false" } });
    await waitFor(() => expect(lastParams().get("success")).toBe("false"));
    fireEvent.click(screen.getByRole("button", { name: "Export CSV (4 events)" }));
    await waitFor(() => expect(api.cpText).toHaveBeenCalledTimes(1));
    const [path] = api.cpText.mock.calls[0];
    expect(path.startsWith("/api/audit/export?")).toBe(true);
    const p = new URLSearchParams(path.split("?")[1]);
    expect(p.get("action")).toBe("auth.");
    expect(p.get("success")).toBe("false");
    expect(p.get("limit")).toBeNull();
    expect(p.get("offset")).toBeNull();
    expect(await screen.findByText(/The export is itself audited/)).toBeTruthy();
  });

  it("is disabled when nothing matches", async () => {
    api.empty = true;
    render(<AuditScreen />);
    await screen.findByText("No events match the current filter.");
    expect((screen.getByRole("button", { name: "Export CSV (0 events)" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("No events")).toBeTruthy();
  });
});

describe("AUD-07 / AUD-08 / AUD-09 rows", () => {
  it("distinguishes a typed sign-in name from System; a known actor stays a link", async () => {
    await ready();
    expect(screen.getByText("typed “admin”")).toBeTruthy();
    expect(screen.getByText("System")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Mike Rogers/ })).toBeTruthy();
  });

  it("rows are keyboard-operable and expand to IP + user agent", async () => {
    await ready();
    const row = screen.getByText("auth.login.failure").closest("tr")!;
    expect(row.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(row, { key: "Enter" });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("curl/8.0")).toBeTruthy();
    expect(screen.getByText("User agent")).toBeTruthy();
    expect(within(row).getByText("Refused or failed")).toBeTruthy();
    const ok = screen.getByText("compartment.membership.granted").closest("tr")!;
    expect(within(ok).getByText("Succeeded")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText("Result")).toBeTruthy();
  });
});

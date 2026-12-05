/**
 * UI gap audit AUD-01 / AUD-02 — the audit API's since/until/actor filters
 * reach the screen: a From/To range, a Who picker, and a clickable Actor cell.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({ cp: vi.fn(), usersFail: false }));
vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: api.cp
}));

import { AuditScreen } from "@/components/admin/AuditScreen";

const AUDIT = [
  { id: 11, ts: "2026-10-06T12:00:00Z", actor_user_id: "u1", actor_username: "cassie", actor_display_name: "Cassie",
    action: "auth.login", target_type: null, target_id: null, ip: "10.0.0.1", user_agent: null, detail: {}, success: true }
];

const auditCalls = () =>
  api.cp.mock.calls.map(([p]) => p as string).filter((p) => p.startsWith("/api/audit"));
const lastParams = () => new URLSearchParams(auditCalls().at(-1)!.split("?")[1]);

beforeEach(() => {
  vi.restoreAllMocks();
  api.cp.mockReset();
  api.usersFail = false;
  api.cp.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/audit")) return { total: 1, items: AUDIT };
    if (path === "/api/users") {
      if (api.usersFail) throw new Error("forbidden");
      return { users: [{ id: "u1", username: "cassie", display_name: "Cassie" }, { id: "u2", username: "alba", display_name: "Alba" }] };
    }
    return {};
  });
});

describe("Audit filters", () => {
  it("AUD-02: Who picker sends actor; clicking an Actor cell does the same", async () => {
    render(<AuditScreen />);
    const who = (await screen.findByLabelText("Who")) as HTMLSelectElement;
    fireEvent.change(who, { target: { value: "u2" } });
    await waitFor(() => expect(lastParams().get("actor")).toBe("u2"));
    fireEvent.click(await screen.findByRole("button", { name: /^Cassie/ }));
    await waitFor(() => expect(lastParams().get("actor")).toBe("u1"));
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(lastParams().get("actor")).toBeNull());
  });

  it("AUD-02: without users.manage there is no picker, but the Actor cell still filters", async () => {
    api.usersFail = true;
    render(<AuditScreen />);
    fireEvent.click(await screen.findByRole("button", { name: /^Cassie/ }));
    await waitFor(() => expect(lastParams().get("actor")).toBe("u1"));
    expect(screen.queryByLabelText("Who")).toBeNull();
    expect(screen.getByText(/Who: Cassie/)).toBeTruthy();
  });

  it("AUD-01: From/To send since/until as ISO instants", async () => {
    render(<AuditScreen />);
    await screen.findByRole("button", { name: /^Cassie/ });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-03-03T00:00" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-03-03T23:59" } });
    await waitFor(() => expect(lastParams().get("until")).toBeTruthy());
    expect(lastParams().get("since")).toBe(new Date("2026-03-03T00:00").toISOString());
    expect(lastParams().get("until")).toBe(new Date("2026-03-03T23:59").toISOString());
    expect(within(screen.getByRole("table")).getByText("Time (your time zone)")).toBeTruthy();
  });
});

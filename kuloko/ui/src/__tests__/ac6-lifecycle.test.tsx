/**
 * WP-AC6 — case lifecycle and the custodian's actions (screens).
 *
 * 1. The lifecycle section is for the owner and deputy only; Close on an
 *    open case, Reopen on a closed one; the review sends exactly the ticked
 *    members.
 * 2. Emergency members are flagged with their reason and can be confirmed.
 * 3. The custodian's panel: Reactivate first shows who regains access; the
 *    emergency add needs a person and a reason of 10+ characters; nothing
 *    on it can show a case name (the server sends none).
 * 4. Notice wording for the AC6 kinds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  responses: {} as Record<string, unknown>
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...actual,
    cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      state.calls.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : undefined });
      const hit = Object.keys(state.responses)
        .sort((a, b) => b.length - a.length)
        .find((k) => path.startsWith(k));
      return hit ? state.responses[hit] : {};
    })
  };
});

import { CaseLifecycle } from "@/components/cases/CaseLifecycle";
import { CustodianActions } from "@/components/cases/CustodianActions";
import { noticeText, type CaseDetail } from "@/lib/api/casesClient";

const T = "2026-11-05T10:00:00Z";
function kase(over: Partial<CaseDetail> = {}): CaseDetail {
  return {
    handle: "RC-7F3KQ",
    name: "Operation Juniper",
    type: "Internal investigation",
    state: "open",
    created_at: T,
    owner: { id: "o", name: "Hana", active: true },
    deputy: null,
    my_role: "owner",
    members: [
      { id: "o", name: "Hana", active: true, added_at: T, added_by: "Hana", added_reason: null, emergency: false },
      { id: "i", name: "Ines", active: true, added_at: T, added_by: "Hana", added_reason: null, emergency: false },
      { id: "j", name: "Jo", active: true, added_at: T, added_by: "Hana", added_reason: null, emergency: false }
    ],
    subjects: [],
    documents: [],
    review_due: "2027-02-03T10:00:00Z",
    overdue: false,
    ...over
  };
}

beforeEach(() => {
  state.calls = [];
  state.responses = {};
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const act = (fn: () => Promise<unknown>) => fn().then(() => undefined);

describe("1. The lifecycle section", () => {
  it("renders nothing for an ordinary member", () => {
    const { container } = render(<CaseLifecycle kase={kase({ my_role: "member" })} busy={false} act={act} />);
    expect(container.textContent).toBe("");
  });

  it("Close on an open case; Reopen on a closed one", async () => {
    const { unmount } = render(<CaseLifecycle kase={kase()} busy={false} act={act} />);
    fireEvent.click(screen.getByRole("button", { name: "Close case" }));
    await waitFor(() => expect(state.calls.some((c) => c.path === "/api/cases/RC-7F3KQ/close" && c.method === "POST")).toBe(true));
    expect(screen.queryByRole("button", { name: "Reopen case" })).toBeNull();
    unmount();
    render(<CaseLifecycle kase={kase({ state: "closed" })} busy={false} act={act} />);
    expect(screen.getByRole("button", { name: "Reopen case" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close case" })).toBeNull();
  });

  it("the review sends exactly the ticked members", async () => {
    render(<CaseLifecycle kase={kase()} busy={false} act={act} />);
    fireEvent.click(screen.getByRole("button", { name: "Review members" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Jo/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));
    await waitFor(() => expect(state.calls.some((c) => c.path.endsWith("/recertify"))).toBe(true));
    const call = state.calls.find((c) => c.path.endsWith("/recertify"))!;
    expect(call.body).toEqual({ keep_user_ids: ["i"] });
  });

  it("only the owner gets the deputy picker", () => {
    const { unmount } = render(<CaseLifecycle kase={kase()} busy={false} act={act} />);
    expect(screen.getByLabelText("Deputy:")).toBeInTheDocument();
    unmount();
    render(<CaseLifecycle kase={kase({ my_role: "deputy" })} busy={false} act={act} />);
    expect(screen.queryByLabelText("Deputy:")).toBeNull();
  });
});

describe("2. Emergency members", () => {
  it("are flagged with their reason and can be confirmed", async () => {
    const k = kase();
    k.members[2] = { ...k.members[2], emergency: true, added_by: "Carl", added_reason: "Owner and deputy on leave; court date Monday" };
    render(<CaseLifecycle kase={k} busy={false} act={act} />);
    expect(screen.getByText(/Jo was added for emergency access by Carl: Owner and deputy on leave/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Jo" }));
    await waitFor(() => expect(state.calls.some((c) => c.path === "/api/cases/RC-7F3KQ/members/j/confirm")).toBe(true));
  });
});

describe("3. The custodian's panel", () => {
  const detail = (st: string) => ({
    handle: "RC-7F3KQ",
    type: "Internal investigation",
    state: st,
    owner: "Hana",
    deputy: null,
    members: ["Hana", "Ines"],
    member_count: 2,
    members_detail: [
      { id: "o", name: "Hana", active: true, emergency: false },
      { id: "i", name: "Ines", active: true, emergency: false }
    ],
    created_at: T,
    review_due: null,
    overdue: false,
    no_owner: false
  });

  it("Reactivate shows who regains access before doing it", async () => {
    state.responses["/api/custodian/cases/RC-7F3KQ/reactivate-preview"] = { handle: "RC-7F3KQ", regain: ["Hana", "Ines"] };
    state.responses["/api/custodian/cases/RC-7F3KQ"] = detail("archived");
    state.responses["/api/cases/people"] = { people: [] };
    render(<CustodianActions handle="RC-7F3KQ" onChanged={() => {}} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reactivate…" }));
    expect(await screen.findByText("Hana, Ines")).toBeInTheDocument();
    expect(state.calls.some((c) => c.path.endsWith("/reactivate") && c.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Reactivate" }));
    await waitFor(() => expect(state.calls.some((c) => c.path.endsWith("/reactivate") && c.method === "POST")).toBe(true));
  });

  it("emergency add needs a person and a 10+ character reason", async () => {
    state.responses["/api/custodian/cases/RC-7F3KQ"] = detail("open");
    state.responses["/api/cases/people"] = { people: [{ id: "c", name: "Carl", username: "carl" }, { id: "i", name: "Ines", username: "ines" }] };
    const { container } = render(<CustodianActions handle="RC-7F3KQ" onChanged={() => {}} onClose={() => {}} />);
    const btn = await screen.findByRole("button", { name: "Add for emergency access" });
    expect(btn).toBeDisabled();
    // Members are not offered (Ines is one).
    const person = screen.getByLabelText("Person") as HTMLSelectElement;
    await waitFor(() => expect(Array.from(person.options).map((o) => o.textContent)).toEqual(["Choose a person", "Carl"]));
    fireEvent.change(person, { target: { value: "c" } });
    fireEvent.change(screen.getByLabelText("Reason (everyone on the case sees it)"), { target: { value: "too short" } });
    expect(btn).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Reason (everyone on the case sees it)"), { target: { value: "Owner and deputy on leave" } });
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    await waitFor(() => expect(state.calls.some((c) => c.path.endsWith("/emergency-member"))).toBe(true));
    expect(state.calls.find((c) => c.path.endsWith("/emergency-member"))!.body).toEqual({
      user_id: "c",
      reason: "Owner and deputy on leave"
    });
    expect(container.textContent).not.toContain("Operation Juniper");
  });
});

describe("4. Notice wording", () => {
  it("emergency notices carry the reason; a custodian's carries the handle only", () => {
    const member = noticeText({
      kind: "case.emergency_added",
      body: { case: "Operation Juniper", handle: "RC-7F3KQ", member: "Carl", by: "Carl", reason: "Owner on leave" }
    });
    expect(member.title).toBe("Emergency access: Carl was added to Operation Juniper (RC-7F3KQ)");
    expect(member.detail).toContain("Reason: Owner on leave");
    const cust = noticeText({ kind: "case.owner_promoted", body: { handle: "RC-7F3KQ", owner: "Ines" } });
    expect(cust.title).toBe("Ines now owns RC-7F3KQ");
    expect(cust.href).toBe("/custodian");
    const reset = noticeText({ kind: "case.credential_reset", body: { case: "Operation Juniper", handle: "RC-7F3KQ", member: "Jo", what: "password" } });
    expect(reset.detail).toBe("An administrator reset their password.");
  });
});

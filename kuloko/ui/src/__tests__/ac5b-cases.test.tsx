/**
 * WP-AC5b — case screens and notices.
 *
 * 1. My cases lists the caller's cases; "New restricted case…" only with
 *    cases.create; an empty list says only that the caller is on none.
 * 2. The case page shows the appliance's "case not found" verbatim (D4);
 *    with a case, members, subjects and the visible documents.
 * 3. The custodian screen shows handles and never a case name (the server
 *    sends none; the screen must not invent a column for one).
 * 4. "Restrict to…": nothing for a user on no case who may not create one;
 *    "Not restricted" by default; the label-gap warning names the members;
 *    the upload sends case_handle only when a case is chosen.
 * 5. The picker's file obeys the same no-help-text rules as the upload panel
 *    (WP-UX2 §3-δ item 8).
 * 6. Server notices: a member's names the case, a custodian's only the handle.
 * 7. (The dashboard badge is tested in gap-system-dashboard.test.tsx.)
 * 8. Nav: My cases for every session; Custodian and Case types by slug.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  perms: [] as string[],
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  responses: {} as Record<string, unknown>,
  refusals: {} as Record<string, { status: number; detail: string }>
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/cases",
  useSearchParams: () => new URLSearchParams()
}));

vi.mock("@/components/providers/AuthSessionProvider", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({
    me: { id: "u-me", username: "me", display_name: "Me" },
    hasPerm: (p: string) => state.perms.includes(p),
    refresh: vi.fn()
  }),
  useOptionalAuth: () => null
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...actual,
    cp: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      state.calls.push({ path, method, body: init?.body ? JSON.parse(init.body) : undefined });
      const key = Object.keys(state.refusals).find((k) => path.startsWith(k));
      if (key) throw new actual.ApiError(state.refusals[key].status, state.refusals[key].detail);
      const hit = Object.keys(state.responses)
        .sort((a, b) => b.length - a.length)
        .find((k) => path.startsWith(k));
      return hit ? state.responses[hit] : {};
    })
  };
});

import { MyCasesScreen } from "@/components/cases/MyCasesScreen";
import { CasePage } from "@/components/cases/CasePage";
import { CustodianScreen } from "@/components/cases/CustodianScreen";
import { RestrictToPicker, gapSentence } from "@/components/upload/RestrictToPicker";
import { noticeText } from "@/lib/api/casesClient";
import { OS_DOCK_ITEMS, visibleDockItems } from "@/lib/chrome/navConfig";

const CASE = {
  handle: "RC-7F3KQ",
  name: "Operation Juniper",
  type: "Internal investigation",
  state: "open",
  owner: "Hana",
  deputy: null,
  member_count: 2,
  created_at: "2026-11-05T10:00:00Z"
};

beforeEach(() => {
  state.perms = [];
  state.calls = [];
  state.responses = {};
  state.refusals = {};
});
afterEach(cleanup);

describe("1. My cases", () => {
  it("lists the caller's cases by name and code", async () => {
    state.responses["/api/cases/mine"] = { cases: [CASE] };
    render(<MyCasesScreen />);
    expect(await screen.findByText("Operation Juniper")).toBeInTheDocument();
    expect(screen.getByText("RC-7F3KQ")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New restricted case/ })).toBeNull();
  });

  it("offers New restricted case… only with cases.create", async () => {
    state.perms = ["cases.create"];
    state.responses["/api/cases/mine"] = { cases: [] };
    render(<MyCasesScreen />);
    expect(await screen.findByRole("button", { name: "New restricted case…" })).toBeInTheDocument();
    expect(screen.getByText("You are not a member of any restricted case.")).toBeInTheDocument();
  });

  it("shows the custodian refusal verbatim when creating", async () => {
    state.perms = ["cases.create"];
    state.responses["/api/cases/mine"] = { cases: [] };
    state.responses["/api/case-types/creatable"] = { case_types: [{ id: "t1", name: "Internal investigation" }] };
    state.responses["/api/cases/people"] = { people: [{ id: "u2", name: "Ines", username: "ines" }] };
    render(<MyCasesScreen />);
    fireEvent.click(await screen.findByRole("button", { name: "New restricted case…" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Op X" } });
    state.refusals["/api/cases"] = {
      status: 409,
      detail: "Restricted cases need a custodian. Ask your administrator."
    };
    fireEvent.click(screen.getByRole("button", { name: "Create restricted case" }));
    expect(
      await screen.findByText("Restricted cases need a custodian. Ask your administrator.")
    ).toBeInTheDocument();
  });
});

describe("2. The case page", () => {
  it("shows 'case not found' verbatim for a non-member", async () => {
    state.refusals["/api/cases/RC-ZZZZZ"] = { status: 404, detail: "case not found" };
    render(<CasePage handle="RC-ZZZZZ" />);
    expect(await screen.findByText("case not found")).toBeInTheDocument();
  });

  it("shows members, subjects and the visible documents", async () => {
    state.responses["/api/cases/RC-7F3KQ"] = {
      handle: "RC-7F3KQ",
      name: "Operation Juniper",
      type: "Internal investigation",
      state: "open",
      created_at: CASE.created_at,
      owner: { id: "u-me", name: "Me", active: true },
      deputy: null,
      my_role: "owner",
      members: [
        { id: "u-me", name: "Me", active: true, added_at: CASE.created_at, added_by: "Me", added_reason: null, emergency: false },
        { id: "u2", name: "Ines", active: true, added_at: CASE.created_at, added_by: "Me", added_reason: null, emergency: false }
      ],
      subjects: [{ id: "u3", name: "Smith", active: true, added_at: CASE.created_at }],
      documents: [
        { document: "a__0123456789ab.txt", display_name: "a.txt", mode: "native", source_display_name: null, assigned_at: CASE.created_at, assigned_by: "Me" }
      ]
    };
    state.responses["/api/cases/people"] = { people: [] };
    render(<CasePage handle="RC-7F3KQ" />);
    expect(await screen.findByRole("heading", { name: "Operation Juniper" })).toBeInTheDocument();
    expect(screen.getByText("Smith")).toBeInTheDocument();
    expect(screen.getByText("a.txt")).toBeInTheDocument();
    // The owner has no Remove; another member does.
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(1);
  });
});

describe("3. The custodian screen", () => {
  it("shows handles and members, never a case name", async () => {
    state.perms = ["cases.custodian"];
    state.responses["/api/custodian/cases"] = {
      cases: [{ handle: "RC-7F3KQ", type: "Internal investigation", state: "open", owner: "Hana", deputy: null, members: ["Hana", "Ines"], member_count: 2, created_at: CASE.created_at }]
    };
    const { container } = render(<CustodianScreen />);
    expect(await screen.findByText("RC-7F3KQ")).toBeInTheDocument();
    expect(container.textContent).not.toContain("Operation Juniper");
    expect(screen.queryByRole("columnheader", { name: /name/i })).toBeNull();
  });
});

describe("4. Restrict to…", () => {
  it("renders nothing for a user on no case who may not create one", async () => {
    state.responses["/api/cases/mine"] = { cases: [] };
    const { container } = render(
      <RestrictToPicker canCreate={false} value="" onChange={() => {}} gapQuery={{ classification: "PROTECTED_B" }} />
    );
    await waitFor(() => expect(state.calls.some((c) => c.path === "/api/cases/mine")).toBe(true));
    expect(container.textContent).toBe("");
  });

  it("defaults to Not restricted and lists open cases, plus New for creators", async () => {
    state.responses["/api/cases/mine"] = { cases: [CASE, { ...CASE, handle: "RC-CLOSE", name: "Closed one", state: "closed" }] };
    render(<RestrictToPicker canCreate value="" onChange={() => {}} gapQuery={{ classification: "PROTECTED_B" }} />);
    const select = (await screen.findByLabelText("Restrict to:")) as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => o.textContent);
    expect(options).toEqual(["Not restricted", "Operation Juniper (RC-7F3KQ)", "New restricted case…"]);
    expect(select.value).toBe("");
  });

  it("names the members who will not see the document", async () => {
    state.responses["/api/cases/mine"] = { cases: [CASE] };
    state.responses["/api/cases/RC-7F3KQ/gap"] = {
      missing: [{ user: "Ines", lacks: ["Protected B"] }, { user: "Jo", lacks: ["HR"] }],
      member_count: 5
    };
    render(<RestrictToPicker canCreate={false} value="RC-7F3KQ" onChange={() => {}} gapQuery={{ classification: "PROTECTED_B", labels: ["hr"] }} />);
    expect(await screen.findByTestId("case-gap-warning")).toHaveTextContent(
      "2 of 5 members will not see this document: Ines (Protected B), Jo (HR)."
    );
    const gapCall = state.calls.find((c) => c.path.includes("/gap?"));
    expect(gapCall?.path).toContain("classification=PROTECTED_B");
    expect(gapCall?.path).toContain("labels=hr");
  });

  it("the desktop form sends rank and label keys", async () => {
    state.responses["/api/cases/mine"] = { cases: [CASE] };
    state.responses["/api/cases/RC-7F3KQ/gap"] = { missing: [], member_count: 2 };
    render(<RestrictToPicker canCreate={false} value="RC-7F3KQ" onChange={() => {}} gapQuery={{ rank: 2, labelKeys: ["hr"] }} />);
    await waitFor(() => expect(state.calls.some((c) => c.path.includes("/gap?"))).toBe(true));
    const gapCall = state.calls.find((c) => c.path.includes("/gap?"))!;
    expect(gapCall.path).toContain("rank=2");
    expect(gapCall.path).toContain("label_keys=hr");
    expect(screen.queryByTestId("case-gap-warning")).toBeNull();
  });

  it("gapSentence is singular-aware", () => {
    expect(gapSentence([{ user: "A", lacks: ["HR"] }], 1)).toBe("1 of 1 member will not see this document: A (HR).");
  });
});

describe("5. No help text near Restrict to… (δ-8)", () => {
  it("the picker's code carries no explanation of the access model", () => {
    const src = readFileSync(resolve(__dirname, "..", "components/upload/RestrictToPicker.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1")
      .toLowerCase();
    for (const leak of ["need-to-know", "who can see", "a case is a", "learn more", "only members", "hidden from you"]) {
      expect(src).not.toContain(leak);
    }
    expect(src).toContain("not restricted");
  });

  it("the upload panel sends case_handle only when a case is chosen", () => {
    const src = readFileSync(resolve(__dirname, "..", "components/upload/IngestPanel.tsx"), "utf8");
    expect(src).toContain('if (uploadCase) form.append("case_handle", uploadCase);');
  });
});

describe("6. Notices", () => {
  it("a member's notice names the case and links to it", () => {
    const t = noticeText({ kind: "case.added", body: { case: "Operation Juniper", handle: "RC-7F3KQ", by: "Hana" } });
    expect(t.title).toBe("You were added to Operation Juniper (RC-7F3KQ)");
    expect(t.href).toBe("/cases/RC-7F3KQ");
  });

  it("a custodian's notice carries the handle only", () => {
    const t = noticeText({ kind: "case.no_owner", body: { handle: "RC-7F3KQ" } });
    expect(t.title).toBe("RC-7F3KQ has no active owner");
    expect(t.href).toBe("/custodian");
  });
});

describe("8. Nav", () => {
  it("My cases for every session; Custodian and Case types by slug", () => {
    const none = visibleDockItems("chat", () => false).map((i) => i.id);
    expect(none).toContain("cases");
    expect(visibleDockItems("admin", () => false).map((i) => i.id)).not.toContain("custodian");
    const cust = visibleDockItems("admin", (s) => s === "cases.custodian").map((i) => i.id);
    expect(cust).toEqual(["custodian"]);
    const groups = visibleDockItems("admin", (s) => s === "groups.manage").map((i) => i.id);
    expect(groups).toContain("casetypes");
    expect(OS_DOCK_ITEMS.find((i) => i.id === "custodian")?.href).toBe("/custodian");
  });
});

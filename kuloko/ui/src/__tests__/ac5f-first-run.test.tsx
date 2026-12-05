/**
 * WP-AC5F-1 — first run, organisation profile, restricted-cases switch.
 *
 * 1. applyFirstRun goes through the ordinary admin endpoints, creates only
 *    what is chosen, never touches an existing role/label/case type, puts the
 *    custodian only into a role it created, and saves the profile last.
 * 2. "No confidential matters" drops case types, the custodian and cases.*
 *    permissions from the pack.
 * 3. The switch: with restricted cases off, My cases / Case types / Restricted
 *    cases leave the nav, and "Restrict to…" renders nothing. Positive
 *    control: with it on (or the profile not yet loaded) they are there.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...actual,
    cp: vi.fn(async (path: string) => {
      if (path === "/api/cases/mine") return { cases: [{ handle: "RC-7F3KQ", name: "Op X", type: "T", state: "open", owner: "A", deputy: null, member_count: 1, created_at: "" }] };
      return {};
    })
  };
});

import { applyFirstRun, choicesFromPack, type StarterPack } from "@/lib/firstRun";
import { resetApplianceProfileForTest } from "@/lib/applianceProfile";
import { visibleDockItems } from "@/lib/chrome/navConfig";
import { RestrictToPicker } from "@/components/upload/RestrictToPicker";

const PACK: StarterPack = {
  id: "police",
  name: "Police service",
  description: "",
  restricted_cases: true,
  levels: [
    { code: "UNCLASSIFIED", display_label: "Unclassified", hidden: false },
    { code: "PROTECTED_A", display_label: "Protected A", hidden: false }
  ],
  labels: [
    { key: "patrol", label: "Patrol", visibility: "open" },
    { key: "major-crime", label: "Major Crime", visibility: "need_to_know" }
  ],
  roles: [
    { name: "Constable", description: "", levels: ["UNCLASSIFIED"], labels: ["patrol"], permissions: ["query.run"] },
    { name: "Records Officer", description: "", levels: ["UNCLASSIFIED"], labels: [], permissions: ["cases.custodian", "source.view"] },
    { name: "Investigators", description: "", levels: ["UNCLASSIFIED"], labels: ["major-crime"], permissions: ["cases.create"] }
  ],
  case_types: [{ name: "Internal investigation", review_interval_days: 90, roles: ["Investigators"] }],
  custodian_role: "Records Officer"
};

function fakeApi(existing: { groups?: string[]; labels?: string[]; types?: string[] } = {}) {
  const calls: Array<[string, string, unknown]> = [];
  let n = 0;
  const api = async (method: string, path: string, body?: unknown) => {
    calls.push([method, path, body]);
    if (method === "GET" && path === "/api/classifications")
      return { classifications: [{ code: "UNCLASSIFIED", display_label: "Unclassified", hidden: false }, { code: "PROTECTED_A", display_label: "Protected A", hidden: false }] };
    if (method === "GET" && path === "/api/compartments/manage")
      return { compartments: (existing.labels ?? []).map((k) => ({ id: `lab-${k}`, key: k })) };
    if (method === "GET" && path === "/api/groups")
      return { groups: (existing.groups ?? []).map((g) => ({ id: `grp-${g}`, name: g })) };
    if (method === "GET" && path === "/api/case-types")
      return { case_types: (existing.types ?? []).map((t) => ({ name: t })) };
    if (method === "POST") return { id: `new-${++n}` };
    return {};
  };
  return { api, calls };
}

afterEach(() => {
  cleanup();
  resetApplianceProfileForTest(null);
});

describe("1. applyFirstRun", () => {
  it("creates labels, roles (permissions, levels, labels), case types, custodian, then the profile", async () => {
    const { api, calls } = fakeApi();
    const c = { ...choicesFromPack(PACK, true, "Northfield PS"), custodianUserId: "u-cust" };
    const out = await applyFirstRun(c, api);
    expect(out.every((o) => o.ok)).toBe(true);
    const writes = calls.filter(([m]) => m !== "GET").map(([m, p]) => `${m} ${p}`);
    expect(writes.filter((w) => w === "POST /api/compartments")).toHaveLength(2);
    expect(writes.filter((w) => w === "POST /api/groups")).toHaveLength(3);
    expect(writes).toContain("POST /api/case-types");
    // The custodian goes into the Records Officer role this run created.
    const members = calls.find(([m, p]) => m === "PUT" && p.endsWith("/members"));
    expect(members?.[2]).toEqual({ user_ids: ["u-cust"] });
    // The profile is saved last, first run done.
    const last = calls[calls.length - 1];
    expect(last[0]).toBe("PUT");
    expect(last[1]).toBe("/api/appliance/profile");
    expect(last[2]).toMatchObject({ organisation_name: "Northfield PS", industry: "police", first_run: "done", features: { restricted_cases: true } });
  });

  it("never touches a role, label or case type that already exists, nor its members", async () => {
    const { api, calls } = fakeApi({ groups: ["Records Officer", "Constable"], labels: ["patrol"], types: ["Internal investigation"] });
    const out = await applyFirstRun({ ...choicesFromPack(PACK, true), custodianUserId: "u-cust" }, api);
    const touched = calls.filter(([m, p]) => m !== "GET" && (p.includes("grp-Records") || p.includes("grp-Constable") || p.includes("lab-patrol/")));
    expect(touched).toEqual([]);
    expect(calls.some(([m, p]) => m === "POST" && p === "/api/case-types")).toBe(false);
    expect(out.find((o) => o.what === "Custodian")?.ok).toBe(false);
  });

  it("one refusal does not stop the rest", async () => {
    const { api } = fakeApi();
    const failing = async (m: string, p: string, b?: unknown) => {
      if (m === "POST" && p === "/api/compartments") throw Object.assign(new Error("x"), { detail: "label refused" });
      return api(m, p, b);
    };
    const out = await applyFirstRun(choicesFromPack(PACK, true), failing);
    expect(out.filter((o) => !o.ok).map((o) => o.note)).toContain("label refused");
    expect(out.some((o) => o.what === "Organisation settings saved" && o.ok)).toBe(true);
  });
});

describe("2. No confidential matters", () => {
  it("drops case types, the custodian and cases.* permissions", () => {
    const c = choicesFromPack(PACK, false);
    expect(c.caseTypes).toEqual([]);
    expect(c.custodianRole).toBeNull();
    expect(c.roles.flatMap((r) => r.permissions).some((s) => s.startsWith("cases."))).toBe(false);
  });
});

describe("3. The restricted-cases switch", () => {
  const all = () => true;
  const ids = () => [...visibleDockItems("chat", all), ...visibleDockItems("admin", all)].map((i) => i.id);

  it("positive control: with the profile unloaded or cases on, the case screens are there", () => {
    expect(ids()).toEqual(expect.arrayContaining(["cases", "casetypes", "custodian", "organisation"]));
    resetApplianceProfileForTest({ organisation_name: null, industry: "police", features: { restricted_cases: true }, first_run: "done" });
    expect(ids()).toEqual(expect.arrayContaining(["cases", "casetypes", "custodian"]));
  });

  it("with cases off, My cases, Case types and Restricted cases leave the nav; Organisation stays", () => {
    resetApplianceProfileForTest({ organisation_name: null, industry: "general", features: { restricted_cases: false }, first_run: "done" });
    expect(ids()).not.toContain("cases");
    expect(ids()).not.toContain("casetypes");
    expect(ids()).not.toContain("custodian");
    expect(ids()).toContain("organisation");
  });

  it("Restrict to… renders nothing with cases off, and renders with them on", async () => {
    resetApplianceProfileForTest({ organisation_name: null, industry: "police", features: { restricted_cases: true }, first_run: "done" });
    const on = render(<RestrictToPicker canCreate value="" onChange={() => {}} gapQuery={{ classification: "X" }} />);
    await waitFor(() => expect(on.container.textContent).toContain("Restrict to:"));
    on.unmount();
    resetApplianceProfileForTest({ organisation_name: null, industry: "general", features: { restricted_cases: false }, first_run: "done" });
    const off = render(<RestrictToPicker canCreate value="" onChange={() => {}} gapQuery={{ classification: "X" }} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(off.container.textContent).toBe("");
  });
});

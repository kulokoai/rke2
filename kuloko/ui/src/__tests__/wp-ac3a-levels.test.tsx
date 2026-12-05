/**
 * WP-AC3a (ε, Q-25) — the upload picker reads the held SET, not a ceiling.
 *
 * A level is offered only if the caller holds it; a held level below the
 * most sensitive held one (`default_code`) also needs the downgrade slug. The
 * server enforces the same rule; this is honesty in the UI.
 *
 * Today every account's set is nested, so the nested case (the positive
 * control) must look exactly as it did under the ceiling. The non-nested case
 * (holds Unclassified and Protected B, NOT Protected A) is what the engine
 * newly allows: B is offered, A is not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { IngestPanel } from "@/components/upload/IngestPanel";
import { resetNotificationsForTest } from "@/lib/notifications/store";
import { levelPick } from "@/lib/levels";
import type { ClassificationsResponse } from "@/lib/api/controlPlane";

const LADDER = [
  { rank: 0, code: "UNCLASSIFIED", display_label: "Unclassified", description: null },
  { rank: 1, code: "PROTECTED_A", display_label: "Protected A", description: null },
  { rank: 2, code: "PROTECTED_B", display_label: "Protected B", description: null },
  { rank: 3, code: "PROTECTED_C", display_label: "Protected C", description: null }
];

const mocks = vi.hoisted(() => ({
  cp: vi.fn(),
  hasPerm: (permission: string) => ["source.view", "source.upload"].includes(permission),
  ladder: null as unknown
}));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: mocks.hasPerm, me: null, refresh: vi.fn() })
}));
vi.mock("@/lib/api/controlPlane", () => ({
  cp: mocks.cp,
  ApiError: class ApiError extends Error {},
  getClassifications: async () => mocks.ladder,
  getCompartments: vi.fn(async () => ({ compartments: [] })),
  applyDocumentHold: vi.fn(),
  releaseDocumentHold: vi.fn(),
  holdPageOn401: vi.fn()
}));

beforeEach(() => {
  resetNotificationsForTest();
  mocks.cp.mockReset();
  mocks.cp.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/documents?")) return { documents: [], total: 0 };
    if (url.startsWith("/api/ingestion/events?")) return { events: [] };
    if (url.startsWith("/api/faces/queue")) return { pending: 0, failed: 0, recent_failures: [] };
    return {};
  });
});
afterEach(() => cleanup());

async function uploadSelect(ladder: ClassificationsResponse) {
  mocks.ladder = ladder;
  const { container } = render(<IngestPanel />);
  await act(async () => {});
  const select = container.querySelector("#ingest-classification") as HTMLSelectElement;
  expect(select).toBeTruthy();
  const opt = (code: string) =>
    Array.from(select.options).find((o) => o.value === code) as HTMLOptionElement;
  return { select, opt };
}

describe("WP-AC3a — upload picker offers held levels only", () => {
  it("positive control: a nested set reads exactly as the old ceiling did", async () => {
    const { select, opt } = await uploadSelect({
      classifications: LADDER,
      levels: ["UNCLASSIFIED", "PROTECTED_A", "PROTECTED_B"],
      default_code: "PROTECTED_B",
      can_downgrade: true
    });
    expect(select.value).toBe("PROTECTED_B");
    expect(opt("UNCLASSIFIED").disabled).toBe(false);
    expect(opt("PROTECTED_A").disabled).toBe(false);
    expect(opt("PROTECTED_B").disabled).toBe(false);
    expect(opt("PROTECTED_C").disabled).toBe(true);
    expect(opt("PROTECTED_C").textContent).toContain("(above your clearance)");
  });

  it("a non-nested set (U + B, not A) offers B but NOT A", async () => {
    const { select, opt } = await uploadSelect({
      classifications: LADDER,
      levels: ["UNCLASSIFIED", "PROTECTED_B"],
      default_code: "PROTECTED_B",
      can_downgrade: true
    });
    expect(select.value).toBe("PROTECTED_B");
    expect(opt("PROTECTED_B").disabled).toBe(false);
    expect(opt("UNCLASSIFIED").disabled).toBe(false);
    expect(opt("PROTECTED_A").disabled).toBe(true);
    expect(opt("PROTECTED_A").textContent).toContain("(above your clearance)");
    expect(opt("PROTECTED_C").disabled).toBe(true);
  });

  it("the downgrade rule still applies to held levels below the default", async () => {
    const { opt } = await uploadSelect({
      classifications: LADDER,
      levels: ["UNCLASSIFIED", "PROTECTED_B"],
      default_code: "PROTECTED_B",
      can_downgrade: false
    });
    expect(opt("PROTECTED_B").disabled).toBe(false);
    expect(opt("UNCLASSIFIED").disabled).toBe(true);
    expect(opt("UNCLASSIFIED").textContent).toContain("(requires down-classification permission)");
    // Not held outranks the downgrade wording.
    expect(opt("PROTECTED_A").textContent).toContain("(above your clearance)");
  });
});

describe("WP-AC3a — pure rules", () => {
  it("levelPick: held, default, downgrade", () => {
    const l: ClassificationsResponse = {
      classifications: LADDER, levels: ["UNCLASSIFIED", "PROTECTED_B"],
      default_code: "PROTECTED_B", can_downgrade: false
    };
    expect(levelPick(l, { code: "PROTECTED_B" })).toEqual({ notHeld: false, needsDowngrade: false });
    expect(levelPick(l, { code: "UNCLASSIFIED" })).toEqual({ notHeld: false, needsDowngrade: true });
    expect(levelPick(l, { code: "PROTECTED_A" })).toEqual({ notHeld: true, needsDowngrade: false });
    expect(levelPick(null, { code: "UNCLASSIFIED" }).notHeld).toBe(true);
  });

});

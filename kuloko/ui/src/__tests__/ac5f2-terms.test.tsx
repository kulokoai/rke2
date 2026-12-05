/**
 * WP-AC5F-2 — industry words (docs/WP-AC5F_FirstRun_Kickoff.md §3.4, §6).
 *
 * 1. Police words are today's words, exactly (positive control: nothing
 *    changes for the police demo).
 * 2. The case screens, the menu, the notices and the upload picker show the
 *    pack's words.
 * 3. The server's fixed sentences are shown in the customer's words, and a
 *    missing and a forbidden case (the same server sentence) show the same
 *    displayed sentence: still no oracle.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...actual,
    cp: vi.fn(async (path: string) => {
      if (path === "/api/cases/mine") return { cases: [] };
      return {};
    })
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: () => true, me: { id: "u1" } })
}));

import { TERMS, localiseRefusal, termsFor } from "@/lib/terms";
import { resetApplianceProfileForTest, type ApplianceProfile } from "@/lib/applianceProfile";
import { termedLabel } from "@/lib/chrome/navConfig";
import { noticeText } from "@/lib/api/casesClient";
import { gapSentence } from "@/components/upload/RestrictToPicker";
import { MyCasesScreen } from "@/components/cases/MyCasesScreen";

const profile = (industry: string): ApplianceProfile => ({
  organisation_name: null,
  industry,
  features: { restricted_cases: true },
  first_run: "done"
});

afterEach(() => {
  cleanup();
  resetApplianceProfileForTest(null);
});

describe("industry words", () => {
  it("police (and an unknown or unloaded profile) keeps today's words and sentences exactly", () => {
    expect(termsFor(undefined)).toBe(TERMS.police);
    expect(termsFor("nonsense")).toBe(TERMS.police);
    expect(localiseRefusal("case not found", TERMS.police)).toBe("case not found");
    expect(localiseRefusal("Restricted cases need a custodian. Ask your administrator.", TERMS.police)).toBe(
      "Restricted cases need a custodian. Ask your administrator."
    );
    expect(termedLabel({ id: "cases", label: "My cases" }, TERMS.police)).toBe("My cases");
    expect(termedLabel({ id: "custodian", label: "Custodian", sidebarLabel: "Restricted cases" }, TERMS.police, true)).toBe(
      "Restricted cases"
    );
    expect(noticeText({ kind: "case.owner_appointed", body: { case: "Op X", handle: "RC-7F3KQ", owner: "Ines" } }, TERMS.police).title).toBe(
      "Ines now owns Op X (RC-7F3KQ)"
    );
  });

  it("a missing and a forbidden case show the same sentence, in the customer's word", () => {
    // Both arrive from the server as the same fixed sentence.
    const missing = localiseRefusal("case not found", TERMS.education);
    const forbidden = localiseRefusal("case not found", TERMS.education);
    expect(missing).toBe("confidential file not found");
    expect(forbidden).toBe(missing);
    expect(localiseRefusal("Restricted cases need a custodian. Ask your administrator.", TERMS.education)).toBe(
      "Confidential files need a privacy officer. Ask your administrator."
    );
    // a sentence not in the table is shown as the server sent it
    expect(localiseRefusal("something else", TERMS.legal)).toBe("something else");
  });

  it("menu, notices and the upload warning use the pack's words", () => {
    expect(termedLabel({ id: "cases", label: "My cases" }, TERMS.shipping)).toBe("My claims");
    expect(termedLabel({ id: "casetypes", label: "Case types" }, TERMS.legal)).toBe("Matter types");
    expect(termedLabel({ id: "custodian", label: "Custodian", sidebarLabel: "Restricted cases" }, TERMS.legal, true)).toBe(
      "Walled matters"
    );
    expect(noticeText({ kind: "case.owner_appointed", body: { case: "Smith v Jones", handle: "RC-7F3KQ", owner: "Ines" } }, TERMS.legal).title).toBe(
      "Ines is now the responsible lawyer of Smith v Jones (RC-7F3KQ)"
    );
    expect(noticeText({ kind: "case.no_owner", body: { handle: "RC-7F3KQ" } }, TERMS.hr).title).toBe(
      "RC-7F3KQ has no active file owner"
    );
    expect(gapSentence([{ user: "Ana", lacks: ["Sensitive"] } as never], 3, TERMS.education)).toBe(
      "1 of 3 people on the confidential file will not see this document: Ana (Sensitive)."
    );
    expect(gapSentence([{ user: "Ana", lacks: ["Protected B"] } as never], 3)).toBe(
      "1 of 3 members will not see this document: Ana (Protected B)."
    );
  });

  it("My cases reads as 'My confidential files' on a school division", async () => {
    resetApplianceProfileForTest(profile("education"));
    render(<MyCasesScreen />);
    expect(await screen.findByRole("heading", { name: "My confidential files" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New confidential file…" })).toBeTruthy();
    expect(await screen.findByText("You are not a member of any confidential file.")).toBeTruthy();
  });

  it("positive control: the same screen on a police appliance says My cases", async () => {
    resetApplianceProfileForTest(profile("police"));
    render(<MyCasesScreen />);
    expect(await screen.findByRole("heading", { name: "My cases" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New restricted case…" })).toBeTruthy();
  });
});

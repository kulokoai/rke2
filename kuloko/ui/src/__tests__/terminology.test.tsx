/**
 * Terminology ruling (docs/Terminology_Audit.md, Tery 2026-11-06).
 *
 * 1. One word per idea: Sensitivity (police keeps Classification /
 *    Clearance), Topic (Listed / Unlisted), Role.
 * 2. The help names the appliance's OWN level names: rename a level and the
 *    help follows. Each kind of organisation has its own examples.
 * 3. The prompt audience never says "or higher": levels are a held set and
 *    the server checks the exact level (routers/prompts.py prompt_visible).
 * 4. The old words don't drift back into the screens. The locked upload
 *    wording "No compartment change" (UX2 §3-δ item 7) is the one exception.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return { ...actual, cp: vi.fn(async () => ({})) };
});

import { HelpBody } from "@/components/help/PageHelp";
import { termsFor } from "@/lib/terms";
import { promptAudience } from "@/lib/prompts/scope";

afterEach(cleanup);

describe("terminology: one word per idea", () => {
  it("police keeps Classification / Clearance; every other kind reads Sensitivity / Can see", () => {
    expect(termsFor("police").sens).toBe("Classification");
    expect(termsFor("police").canSee).toBe("Clearance");
    for (const k of ["education", "shipping", "legal", "hr", "general"]) {
      expect(termsFor(k).sens).toBe("Sensitivity");
      expect(termsFor(k).canSee).toBe("Can see");
      expect(termsFor(k).sensAll).toBe("All sensitivity levels");
    }
  });

  it("the prompt audience names the exact level, never 'or higher'", () => {
    expect(promptAudience("org", { display_label: "Protected B" }, termsFor("police"))).toBe(
      "Visible to: everyone cleared for Protected B"
    );
    expect(promptAudience("org", { display_label: "Confidential" }, termsFor("legal"))).toBe(
      "Visible to: everyone who can see Confidential"
    );
    expect(promptAudience("personal", { display_label: "Confidential" })).toBe("Visible to: only you");
  });
});

describe("terminology: the help uses the appliance's own names", () => {
  const live = [
    { code: "UNCLASSIFIED", rank: 0, display_label: "Unclassified" },
    { code: "PROTECTED_A", rank: 1, display_label: "Sensitive", description: "patrol and front-desk material" },
    { code: "PROTECTED_B", rank: 2, display_label: "Protected B" },
    { code: "PROTECTED_C", rank: 3, display_label: "Protected C", hidden: true }
  ];

  it("a renamed level shows its new name and description; the old name is gone", () => {
    const { container } = render(<HelpBody topic="levels" industry="police" levels={live} />);
    const text = container.textContent ?? "";
    expect(text).toMatch(/Sensitive: patrol and front-desk material/);
    expect(text).not.toMatch(/Protected A/);
    // A hidden level is named as not in use, and gets no example line.
    expect(text).toMatch(/Not in use: Protected C/);
    expect(text).not.toMatch(/professional standards reviews/);
    // Where to change them is said plainly.
    expect(text).toMatch(/Roles & permissions → Classification levels/);
  });

  it("roles and users examples name the live levels too", () => {
    const { container } = render(<HelpBody topic="roles" industry="police" levels={live} />);
    expect(container.textContent).toMatch(/sees Unclassified and Sensitive; topic Patrol/);
  });

  it("each kind of organisation gets its own examples and its own level names", () => {
    const cases: Array<[string, RegExp, RegExp]> = [
      ["education", /In a school division/, /General \(base\).*Sensitive/],
      ["shipping", /In a shipping company/, /Internal \(base\).*Confidential.*Restricted/],
      ["legal", /In a law firm/, /Public \(base\).*Confidential.*Privileged/],
      ["hr", /In an HR bureau/, /Internal \(base\).*Confidential/]
    ];
    for (const [kind, title, names] of cases) {
      const { container, unmount } = render(<HelpBody topic="levels" industry={kind} />);
      const text = container.textContent ?? "";
      expect(text, kind).toMatch(title);
      expect(text, kind).toMatch(names);
      expect(text, kind).toMatch(/Sensitivity levels/);
      expect(text, kind).not.toMatch(/Classification|Protected [ABC]/);
      unmount();
    }
  });

  it("levels and topics are told apart in both panels", () => {
    for (const topic of ["levels", "labels"] as const) {
      const { container, unmount } = render(<HelpBody topic={topic} industry="general" />);
      expect(container.textContent).toMatch(/how sensitive.*what it is about/);
      expect(container.textContent).toMatch(/Think of a building/);
      unmount();
    }
  });
});

describe("terminology: the old words don't drift back", () => {
  const root = join(__dirname, "..");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === "__tests__" || name === "node_modules") continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx|ts)$/.test(name)) files.push(p);
    }
  };
  walk(join(root, "components"));
  walk(join(root, "lib"));
  walk(join(root, "app"));

  // Phrases a screen must no longer show. Comments are stripped first.
  const FORBIDDEN: RegExp[] = [
    /Groups (&amp;|&) Permissions/,
    /Security Groups/,
    /clearance ceiling/i,
    /cleared [^"`]* or higher/,
    /at or below your clearance/,
    />\s*Labels:?\s*</,
    /"Labels:?"/,
    /Need-to-know"/,
    /"Open: anyone/,
    /membership of (a )?compartment/,
    /\(shown here as a/
  ];

  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

  it("no screen shows a retired phrase", () => {
    const hits: string[] = [];
    for (const f of files) {
      const s = strip(readFileSync(f, "utf8"));
      for (const re of FORBIDDEN) if (re.test(s)) hits.push(`${f.slice(root.length)}: ${re}`);
    }
    expect(hits).toEqual([]);
  });

  it("the locked upload wording is untouched (UX2 §3-δ item 7)", () => {
    const s = readFileSync(join(root, "components/upload/IngestPanel.tsx"), "utf8");
    expect(s).toContain('<option value="">No compartment change</option>');
  });
});

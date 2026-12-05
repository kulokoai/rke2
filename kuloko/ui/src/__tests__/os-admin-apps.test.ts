import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const read = (rel: string) => readFileSync(resolve(SRC, rel), "utf8");

const ADMIN_SCREENS = [
  "components/admin/UsersScreen.tsx",
  "components/admin/GroupsScreen.tsx",
  "components/admin/CompartmentsScreen.tsx",
  "components/admin/ModelsScreen.tsx",
  "components/admin/AuditScreen.tsx"
] as const;

describe("Phase 6 Admin apps stay dense records", () => {
  it("all five Admin screens use k-os-admin and not workspace glass", () => {
    for (const rel of ADMIN_SCREENS) {
      const src = read(rel);
      expect(src).toContain("k-os-admin");
      expect(src).not.toContain("k-os-app");
    }
    expect(read("app/admin/users/page.tsx")).toContain("AppSidebarShell");
    expect(read("app/admin/groups/page.tsx")).toContain("AppSidebarShell");
    expect(read("app/admin/compartments/page.tsx")).toContain("AppSidebarShell");
    expect(read("app/admin/models/page.tsx")).toContain("AppSidebarShell");
    expect(read("app/admin/audit/page.tsx")).toContain("AppSidebarShell");
  });

  it("Users, Models, and Audit keep k-table — tables stay tables", () => {
    // A real <table class="k-table …">. It may also carry k-table-stack, which
    // only re-flows its rows when the window is too narrow for the columns
    // (kuloko-responsive.css); at full width it is the same dense table.
    const keepsTable = /<table[^>]*className="k-table(?: [^"]*)?"/;
    expect(read("components/admin/UsersScreen.tsx")).toMatch(keepsTable);
    expect(read("components/admin/ModelsScreen.tsx")).toMatch(keepsTable);
    expect(read("components/admin/AuditScreen.tsx")).toMatch(keepsTable);
  });

  it("Groups still surfaces the F1 capability count from admin_count", () => {
    const src = read("components/admin/GroupsScreen.tsx");
    expect(src).toContain("admin_count");
    expect(src).toContain("can administer this appliance");
    expect(src).toContain("Save changes");
    expect(src).toContain(
      "Fixed by seed — a system role's permissions and levels can't be changed."
    );
  });

  it("Compartments keep master-detail and do not explain omitted compartments", () => {
    const src = read("components/admin/CompartmentsScreen.tsx");
    // WP-AC4b: changed on purpose — the screen says Labels, and a label
    // manager now chooses each label's kind, so "Need-to-know" is a control
    // label on THIS admin screen (decision §2.2). The upload screen still
    // never says it (deliberate-by-design.test.ts, register item 8).
    expect(src).toContain("Select a topic.");
    expect(src.toLowerCase()).not.toContain("a compartment is a");
    expect(src.toLowerCase()).not.toContain("a label is a");
    expect(src.toLowerCase()).not.toContain("who can see");
  });

  it("does not invent a second card primitive for admin", () => {
    for (const rel of ADMIN_SCREENS) {
      expect(read(rel)).not.toContain("KOsCard");
      expect(read(rel)).toContain('className="k-card"');
    }
  });
});

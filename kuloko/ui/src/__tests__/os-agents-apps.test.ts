import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const read = (rel: string) => readFileSync(resolve(SRC, rel), "utf8");

describe("Phase 5 Agents apps sit in OS chrome", () => {
  it("Agent Studio and Workflows use k-os-app", () => {
    expect(read("components/agents/AgentStudioScreen.tsx")).toContain("k-os-app");
    expect(read("components/workflows/WorkflowBuilderScreen.tsx")).toContain("k-os-app");
    expect(read("app/agents/page.tsx")).toContain("AppSidebarShell");
    expect(read("app/workflows/page.tsx")).toContain("AppSidebarShell");
  });

  it("keeps the honest Deploy stub — visible, disabled, same wording", () => {
    const src = read("components/workflows/WorkflowBuilderScreen.tsx");
    expect(src).toContain("execution not yet available");
    expect(src).toContain(
      "Workflow execution is not yet available — definitions can be authored and saved, but nothing runs yet."
    );
    expect(src).toMatch(
      /type="button"\s+disabled\s+title="Workflow execution is not yet available/
    );
    expect(src).toContain("🚀 Deploy");
  });

  it("does not invent a second card primitive for agents", () => {
    const studio = read("components/agents/AgentStudioScreen.tsx");
    const workflows = read("components/workflows/WorkflowBuilderScreen.tsx");
    expect(studio).not.toContain("KOsCard");
    expect(workflows).not.toContain("KOsCard");
    expect(studio).toContain('className="k-card"');
    expect(workflows).toContain('className="k-card"');
  });

  it("keeps per-surface refusal copy on Agent Studio", () => {
    expect(read("components/agents/AgentStudioScreen.tsx")).toContain(
      "You do not have access to research agents."
    );
  });
});

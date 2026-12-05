import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const read = (rel: string) => readFileSync(resolve(SRC, rel), "utf8");

describe("Phase 4 workspace apps sit in OS chrome", () => {
  it("prompts, builder, documents, and appliance use k-os-app", () => {
    expect(read("components/prompts/PromptLibraryScreen.tsx")).toContain("k-os-app");
    expect(read("components/prompts/PromptBuilderScreen.tsx")).toContain("k-os-app");
    expect(read("components/upload/IngestPanel.tsx")).toContain("k-os-app");
    expect(read("components/upload/IngestPanel.tsx")).toContain("k-os-dropzone");
    expect(read("components/dashboard/ApplianceDashboard.tsx")).toContain("k-os-app");
  });

  it("documents heading matches the dock name without changing locked upload copy", () => {
    const ingest = read("components/upload/IngestPanel.tsx");
    expect(ingest).toContain(">Documents</h1>");
    expect(ingest).toContain("No compartment change");
  });

  it("prompt rows are not nested k-cards", () => {
    const library = read("components/prompts/PromptLibraryScreen.tsx");
    expect(library).toContain("k-os-app-item");
    expect(library).not.toMatch(/key=\{prompt\.id\} className="k-card"/);
  });

  it("appliance tiles stay KCard — no new card primitive", () => {
    const dash = read("components/dashboard/ApplianceDashboard.tsx");
    expect(dash).toContain("from \"@/components/ui/primitives\"");
    expect(dash).toContain("<KCard");
    expect(dash).not.toContain("overlayBackdrop");
  });
});

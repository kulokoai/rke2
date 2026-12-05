import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../..");
const UI = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(p), "utf8");

describe("prompt JSON import wiring", () => {
  it("kuloko-api exposes POST /api/prompts/import", () => {
    const src = read(resolve(ROOT, "backend/kuloko_api/routers/prompts.py"));
    expect(src).toContain('@router.post("/import")');
    expect(src).toContain("ownerUsername");
    expect(src).toContain("prompt_import");
  });

  it("library Upload posts through promptClient", () => {
    const screen = read(resolve(UI, "components/prompts/PromptLibraryScreen.tsx"));
    const client = read(resolve(UI, "lib/api/promptClient.ts"));
    expect(screen).toContain("importPromptTemplates");
    expect(screen).toContain("/prompt-library.sample.json");
    expect(client).toContain("/api/prompts/import");
  });

  it("contract is kuloko-api, not a Next BFF", () => {
    const contract = read(resolve(ROOT, "knowledge-repo/contracts/prompt-library-import-schema.md"));
    expect(contract).toContain("kuloko-api");
    expect(contract).toContain("ownerUsername");
    expect(contract).toContain("ignored");
    expect(contract).not.toContain("admin or superuser");
  });
});

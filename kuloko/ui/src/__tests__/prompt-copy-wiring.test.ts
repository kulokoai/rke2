import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(SRC, p), "utf8");

describe("prompt copy-as-new wiring", () => {
  it("builder loads a copy draft as a new personal prompt", () => {
    const src = read("components/prompts/PromptBuilderScreen.tsx");
    expect(src).toContain("consumePromptCopyDraft");
    expect(src).toContain('params.get("copy") === "1"');
    expect(src).toContain('setScope("personal")');
  });
});

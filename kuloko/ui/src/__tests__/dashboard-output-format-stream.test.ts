import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const read = (p: string) => readFileSync(resolve(SRC, p), "utf8");

describe("stream output_format lands on chat messages", () => {
  it("queryStreamClient copies output_format onto QueryResponse", () => {
    const src = read("lib/api/queryStreamClient.ts");
    expect(src).toContain("output_format: event.output_format");
  });

  it("KulokoChatShell treats stream dashboard format as a dashboard answer", () => {
    const src = read("components/chat/KulokoChatShell.tsx");
    expect(src).toContain("response.output_format === \"dashboard\"");
    expect(src).toContain("isDashboardAnswer");
  });
});

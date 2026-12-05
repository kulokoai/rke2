import { describe, expect, it } from "vitest";
import {
  chunkPromptTemplate,
  extractPromptTokens,
  renderPromptTemplate
} from "@/lib/prompts/template";

// {curly} tokens since WP2b (template.ts TOKEN_REGEX) — these tests carried
// the next-auth-era [square] syntax until WP2c.

describe("prompt template utilities", () => {
  it("extracts unique token keys from curly placeholders", () => {
    const tokens = extractPromptTokens(
      "Hello {Division}, produce report for {date} and {Division} status."
    );
    expect(tokens.map((token) => token.key)).toEqual(["division", "date"]);
  });

  it("renders template values while preserving unresolved placeholders", () => {
    const rendered = renderPromptTemplate("Case {case_number} assigned to {officer}", {
      case_number: "23-9941"
    });
    expect(rendered).toContain("23-9941");
    expect(rendered).toContain("{officer}");
  });

  it("chunks a template with the same tokenizer render uses", () => {
    const chunks = chunkPromptTemplate("Summarise {case_number} for review.");
    expect(chunks).toEqual([
      { type: "text", value: "Summarise " },
      { type: "token", raw: "case_number", key: "case_number" },
      { type: "text", value: " for review." }
    ]);
  });
});

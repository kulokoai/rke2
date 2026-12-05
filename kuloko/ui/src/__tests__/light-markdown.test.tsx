import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MessageContent } from "@/components/chat/MessageContent";

const html = (text: string) => render(<MessageContent text={text} />).container.innerHTML;

describe("answer formatting (light Markdown, never HTML)", () => {
  it("renders **bold**, *italic* and `code`", () => {
    const out = html("The van was at **34 Rowanwood Ave.**, *probably* idling — see `case-114`.");
    expect(out).toContain("<strong>34 Rowanwood Ave.</strong>");
    expect(out).toContain("<em>probably</em>");
    expect(out).toContain("<code>case-114</code>");
    expect(out).not.toContain("**");
  });

  it("renders bullet and numbered lists", () => {
    expect(html("- one\n- two")).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(html("1. first\n2. second")).toContain("<ol><li>first</li><li>second</li></ol>");
  });

  it("keeps single line breaks and paragraph breaks", () => {
    const out = html("line a\nline b\n\nnext para");
    expect(out).toContain("line a<br>line b");
    expect((out.match(/<p>/g) ?? []).length).toBe(2);
  });

  it("never renders model output as HTML", () => {
    const { container } = render(
      <MessageContent text={'<img src=x onerror="alert(1)"> **<b>bold</b>**'} />
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("leaves underscores in filenames alone", () => {
    const out = html("See quarterly_threat_assessment_v2.pdf");
    expect(out).toContain("quarterly_threat_assessment_v2.pdf");
    expect(out).not.toContain("<em>");
  });
});

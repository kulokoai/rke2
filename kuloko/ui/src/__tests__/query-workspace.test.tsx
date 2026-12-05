import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryWorkspace } from "@/components/query/QueryWorkspace";

describe("QueryWorkspace", () => {
  it("submits query and renders response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ answer: "Test answer", model: "qwen2.5:3b", sources: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );

    render(<QueryWorkspace />);

    fireEvent.change(screen.getByLabelText("Query"), {
      target: { value: "What is total billed amount?" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Run query" }));

    await waitFor(() => {
      expect(screen.getByText("Test answer")).toBeInTheDocument();
    });
  });
});

/**
 * The workstation runtime card names what failed and why.
 *
 * It used to say only "The upload failed." for anything that wasn't an API
 * error. A 707 MB piece failed inside the desktop app before a byte was sent
 * (one base64 string cannot hold it), no log recorded it, and that sentence
 * was the only evidence. Now the file and the error's own words are shown.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string }>,
  failWith: null as Error | null,
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/controlPlane")>();
  return {
    ...actual,
    cp: vi.fn(async (path: string, init?: { method?: string }) => {
      const method = init?.method ?? "GET";
      state.calls.push({ path, method });
      if (method === "GET") return { available: false, reason: "Not published yet." };
      if (state.failWith) throw state.failWith;
      return { available: true, runtime_id: "2.127.0-x", docling_version: "2.127.0", pieces: [] };
    }),
  };
});

import { ApiError } from "@/lib/api/controlPlane";
import { PrepRuntimeCard } from "@/components/admin/PrepRuntimeCard";

const PIECE = "python-4ddea991d03de2d2.zip";

function pick() {
  const input = screen.getByTestId("prep-runtime-upload").querySelector("input[type=file]")!;
  const files = [
    new File(["zip"], PIECE, { type: "application/zip" }),
    // jsdom's File has no text(); the browser's does.
    Object.assign(new File(["{}"], "manifest.json", { type: "application/json" }), {
      text: async () => "{}",
    }),
  ];
  fireEvent.change(input, { target: { files } });
  fireEvent.click(screen.getByRole("button", { name: "Publish runtime" }));
}

afterEach(() => {
  cleanup();
  state.calls = [];
  state.failWith = null;
});

describe("PrepRuntimeCard", () => {
  it("publishes the piece, then the manifest (positive control)", async () => {
    render(<PrepRuntimeCard />);
    pick();
    await waitFor(() => expect(screen.getByText(/Current: Docling 2\.127\.0/)).toBeTruthy());
    const puts = state.calls.filter((c) => c.method === "PUT").map((c) => c.path);
    expect(puts).toEqual([`/api/prep/runtime/files/${PIECE}`, "/api/prep/runtime/manifest"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("accepts the optional vision piece and still refuses a stray file", async () => {
    render(<PrepRuntimeCard />);
    const input = screen.getByTestId("prep-runtime-upload").querySelector("input[type=file]")!;
    const manifest = new File(["{}"], "manifest.json", { type: "application/json" });
    const vision = new File(["zip"], "vision-416b259ece276c73.zip", { type: "application/zip" });
    fireEvent.change(input, { target: { files: [vision, manifest] } });
    expect(screen.getByText("1 piece + manifest.json selected.")).toBeTruthy();
    const stray = new File(["zip"], "ollama-416b259ece276c73.zip", { type: "application/zip" });
    fireEvent.change(input, { target: { files: [vision, stray, manifest] } });
    expect(screen.getByText("Not a runtime file: ollama-416b259ece276c73.zip")).toBeTruthy();
  });

  it("a failure that is not the API's names the file and the error's words", async () => {
    state.failWith = new RangeError("Invalid string length");
    render(<PrepRuntimeCard />);
    pick();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(PIECE);
    expect(alert.textContent).toContain("Invalid string length");
    expect(alert.textContent).toContain("Nothing was published");
    expect(alert.textContent).not.toBe("The upload failed.");
  });

  it("an API refusal is shown with the file it was about", async () => {
    state.failWith = new ApiError(400, "That file's contents do not match its name.");
    render(<PrepRuntimeCard />);
    pick();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`${PIECE}: That file's contents do not match its name.`);
  });
});

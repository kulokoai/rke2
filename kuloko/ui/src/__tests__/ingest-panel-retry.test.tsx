import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IngestPanel } from "@/components/upload/IngestPanel";
import { getNotifications, resetNotificationsForTest } from "@/lib/notifications/store";

const mocks = vi.hoisted(() => ({
  cp: vi.fn(),
  hasPerm: (permission: string) => ["source.view", "source.upload"].includes(permission),
}));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: mocks.hasPerm }),
}));
vi.mock("@/lib/api/controlPlane", () => ({
  cp: mocks.cp,
  ApiError: class ApiError extends Error {},
  getClassifications: async () => {
    const level = { code: "PUBLIC", rank: 0, display_label: "Public" };
    return { classifications: [level], levels: [level.code], default_code: level.code, can_downgrade: false }; // WP-AC3a: held set replaces ceiling
  },
  getCompartments: vi.fn(),
  applyDocumentHold: vi.fn(),
  releaseDocumentHold: vi.fn(),
}));

let events: { seq: number; stage: string; chunk_count: number | null }[];
beforeEach(() => {
  vi.useFakeTimers();
  resetNotificationsForTest();
  events = [];
  mocks.cp.mockReset();
  mocks.cp.mockImplementation(async (url: string) => {
    if (url === "/api/ingest/upload") return {};
    if (url.startsWith("/api/documents?")) return { documents: [], total: 0 };
    if (url.includes("display_name=99.jpg")) {
      return { events: url.endsWith("&limit=1") ? [] : events };
    }
    if (url.startsWith("/api/ingestion/events?")) return { events: [] };
    throw new Error(`Unexpected request: ${url}`);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps polling a failed upload and corrects its row and notification after retry", async () => {
  const { container } = render(<IngestPanel />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["image"], "99.jpg", { type: "image/jpeg" })] },
    });
  });
  // UI-04: choosing stages the file; Upload sends it.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Upload 1 file" }));
  });
  events = [{ seq: 2030, stage: "failed", chunk_count: null }];
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByText(/Ingestion failed/)).toBeInTheDocument();
  expect(getNotifications()[0].tone).toBe("error");

  events = [{ seq: 2040, stage: "extracting", chunk_count: null }, ...events];
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.queryByText(/Ingestion failed/)).not.toBeInTheDocument();
  expect(screen.getByText(/Processing — extracting/)).toBeInTheDocument();
  expect(getNotifications()[0].tone).toBe("progress");

  events = [{ seq: 2248, stage: "indexed", chunk_count: 2 }, ...events];
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByText("Indexed — 2 chunks, searchable")).toBeInTheDocument();
  expect(getNotifications()[0]).toMatchObject({
    tone: "success", detail: "Indexed — 2 chunks, searchable",
  });
  expect(getNotifications()).toHaveLength(1);
});

it("renders no-content as the existing warning, never an ingestion failure", async () => {
  const { container } = render(<IngestPanel />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["image"], "99.jpg", { type: "image/jpeg" })] },
    });
  });
  // UI-04: choosing stages the file; Upload sends it.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Upload 1 file" }));
  });
  events = [{ seq: 1, stage: "no_content", chunk_count: 0 }];
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  // The status legend ("What do these mean?") also states this wording, so
  // assert on the upload row's own chip rather than the only match.
  const chips = screen.getAllByText("No extractable text — this document won't be searchable.")
    .filter((el) => el.classList.contains("k-chip"));
  expect(chips).toHaveLength(1);
  expect(chips[0]).toHaveClass("k-chip-amber");
  expect(screen.queryByText(/Ingestion failed/)).not.toBeInTheDocument();
  expect(getNotifications()[0].tone).toBe("warning");
});

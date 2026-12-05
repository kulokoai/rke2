/**
 * Face import is followed per photo, start to end: Copying → Waiting →
 * Finding faces → Indexed · N faces / No face found / Couldn't be indexed.
 * Before this, every row stopped at "Queued on the appliance" for ever.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IngestPanel } from "@/components/upload/IngestPanel";
import { faceBatchSummary, faceRowFromJob } from "@/components/upload/faceJobStatus";
import { getNotifications, resetNotificationsForTest } from "@/lib/notifications/store";

const mocks = vi.hoisted(() => ({
  cp: vi.fn(),
  hasPerm: (permission: string) => ["source.view", "source.upload"].includes(permission),
}));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: mocks.hasPerm, me: null, refresh: vi.fn() }),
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
  holdPageOn401: vi.fn(),
}));

describe("faceRowFromJob", () => {
  it("maps every appliance state, and leaves unknown alone", () => {
    expect(faceRowFromJob({ state: "waiting" })?.status).toBe("queued");
    expect(faceRowFromJob({ state: "retrying" })?.message).toMatch(/retry/);
    expect(faceRowFromJob({ state: "processing" })?.status).toBe("processing");
    expect(faceRowFromJob({ state: "indexed", faces: 1 })?.message).toBe("Indexed · 1 face · searchable in Faces");
    expect(faceRowFromJob({ state: "no-face", message: "no face found in this image" })?.status).toBe("no-content");
    expect(faceRowFromJob({ state: "failed", message: "faces collection is not ready" })?.message)
      .toBe("Couldn't be indexed — faces collection is not ready");
    expect(faceRowFromJob({ state: "unknown" })).toBeNull();
    expect(faceRowFromJob(undefined)).toBeNull();
  });

  it("summarises a batch from the rows shown", () => {
    expect(faceBatchSummary(["indexed", "no-content", "queued", "processing"]))
      .toBe("4 photos: 1 indexed · 1 no face · 1 finding faces · 1 waiting");
  });
});

describe("IngestPanel face import", () => {
  let jobs: Record<string, unknown>;
  beforeEach(() => {
    vi.useFakeTimers();
    resetNotificationsForTest();
    jobs = {};
    let n = 0;
    mocks.cp.mockReset();
    mocks.cp.mockImplementation(async (url: string) => {
      if (url === "/api/faces/ingest") return { ok: true, queued: true, job_id: `J${++n}` };
      if (url.startsWith("/api/faces/jobs?ids=")) return { jobs };
      if (url.startsWith("/api/faces/queue")) return { pending: 0, processing: null, failed: 0, recent_failures: [] };
      if (url.startsWith("/api/documents?")) return { documents: [], total: 0 };
      if (url.startsWith("/api/ingestion/events?")) return { events: [] };
      return {};
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("follows each photo from copying to its outcome, and finishes the notification last", async () => {
    const { container } = render(<IngestPanel />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("checkbox", { name: /official mugshot/i }));
    await act(async () => {
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [new File(["a"], "van.jpg", { type: "image/jpeg" }), new File(["b"], "trs80.jpg", { type: "image/jpeg" })] },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Upload 2 files/ }));
    });

    // Copied: both waiting, shown as in progress (never ✓ yet).
    expect(screen.getAllByText("Waiting on the appliance")).toHaveLength(2);
    expect(screen.getByText(/2 photos: 2 waiting/)).toBeTruthy();
    expect(getNotifications()[0].tone).toBe("progress");

    jobs = { J1: { state: "processing" }, J2: { state: "waiting" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText("Finding faces and describing them…")).toBeTruthy();
    expect(getNotifications()[0].tone).toBe("progress");

    jobs = { J1: { state: "indexed", faces: 2 }, J2: { state: "no-face", message: "no face found in this image" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText("Indexed · 2 faces · searchable in Faces")).toBeTruthy();
    expect(screen.getByText("No face found — not added to face search")).toBeTruthy();
    expect(screen.getByText(/2 photos: 1 indexed · 1 no face/)).toBeTruthy();
    const done = getNotifications()[0];
    expect(done.title).toBe("Mugshot upload finished: 2 photos");
    expect(done.tone).toBe("warning");
  });

  it("positive control: an unknown answer leaves the row where it was", async () => {
    const { container } = render(<IngestPanel />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("checkbox", { name: /official mugshot/i }));
    await act(async () => {
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [new File(["a"], "van.jpg", { type: "image/jpeg" })] },
      });
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Upload 1 file/ })); });
    jobs = { J1: { state: "unknown" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText("Waiting on the appliance")).toBeTruthy();
    expect(mocks.cp.mock.calls.some(([u]) => String(u).startsWith("/api/faces/jobs?ids=J1"))).toBe(true);
  });
});

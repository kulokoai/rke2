/**
 * "Choose files" must stage what was chosen. In Chromium/WebView2 the file
 * input's FileList is LIVE: setting `input.value = ""` empties it. stageFiles
 * once cleared the input before copying the list, so every picked file
 * vanished and nothing happened (drag-drop was unaffected). jsdom's FileList
 * is not live, so this test makes it so.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IngestPanel } from "@/components/upload/IngestPanel";
import { resetNotificationsForTest } from "@/lib/notifications/store";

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

beforeEach(() => {
  resetNotificationsForTest();
  mocks.cp.mockReset();
  mocks.cp.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/documents?")) return { documents: [], total: 0 };
    if (url.startsWith("/api/ingestion/events?")) return { events: [] };
    if (url.startsWith("/api/faces/queue")) return { pending: 0, failed: 0, recent_failures: [] };
    return {};
  });
});
afterEach(() => cleanup());

/** A FileList-like array that empties when the input is cleared, as in Chromium. */
function liveFiles(input: HTMLInputElement, files: File[]): File[] {
  const list = [...files];
  Object.defineProperty(input, "value", {
    configurable: true,
    get: () => (list.length ? `C:\\fakepath\\${list[0].name}` : ""),
    set: (v: string) => { if (v === "") list.length = 0; },
  });
  return list;
}

it("stages chosen files even though clearing the input empties its live FileList", async () => {
  const { container } = render(<IngestPanel />);
  await act(async () => {});
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const files = liveFiles(input, [
    new File(["a"], "van.jpg", { type: "image/jpeg" }),
    new File(["b"], "bus.png", { type: "image/png" }),
  ]);
  await act(async () => {
    fireEvent.change(input, { target: { files } });
  });
  expect(screen.getByRole("region", { name: "Review before uploading" }).textContent)
    .toContain("2 files");
  expect(screen.getByText("van.jpg")).toBeTruthy();
  expect(screen.getByText("bus.png")).toBeTruthy();
});

it("positive control: choosing nothing stages nothing", async () => {
  const { container } = render(<IngestPanel />);
  await act(async () => {});
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: liveFiles(input, []) } });
  });
  expect(screen.queryByRole("region", { name: "Review before uploading" })).toBeNull();
});

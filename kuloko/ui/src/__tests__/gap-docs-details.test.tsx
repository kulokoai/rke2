/**
 * UI gap audit — the document detail panel (DOC area).
 *
 * DOC-08 the document name opens one panel with summary, governance and
 *        pipeline history.
 * DOC-26 "Added" and "Last uploaded by".
 * DOC-31 who did the text extraction (workstation verified / appliance).
 * DOC-23 the panel's history uses plain stage labels and gives a reason
 *        on a failed event.
 * DOC-09 hold history with names — only for documents.legalhold holders
 *        (negative: without the slug the hold route is never called).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const h = vi.hoisted(() => ({
  cp: vi.fn(),
  hold: vi.fn(),
  perms: new Set<string>(),
  details: null as unknown
}));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: (s: string) => h.perms.has(s) })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: h.cp,
  getDocumentHold: h.hold,
  getClassifications: () =>
    Promise.resolve({
      classifications: [{ code: "PA", rank: 1, display_label: "Protected A" }],
      levels: ["PA"], default_code: "PA", // WP-AC3a: held set replaces ceiling
      can_downgrade: true
    }),
  getCompartments: () => Promise.resolve({ compartments: [] })
}));

import { IngestPanel } from "@/components/upload/IngestPanel";

const doc = {
  name: "statement.pdf",
  classification: { code: "PA", rank: 1, display_label: "Protected A" },
  vector_count: 9, page_count: 0, status: "indexed",
  first_seen: "2026-09-01T10:00:00Z", last_activity: "2026-09-03T10:00:00Z",
  governance: {
    owner: { id: "u1", username: "lee", display_name: "Sgt Lee" },
    review_date: null, review_interval_days: null, expiry_date: "2027-01-01",
    department: "Traffic", source_system: "RMS", tags: ["case-1"], updated_at: null
  },
  freshness: { colour: "amber", reason: "Amber: unreviewed (review schedule not set)" },
  legal_hold: { reason: "Preservation order", applied_at: "2026-09-02T00:00:00Z" }
};

const details = (extraction: unknown) => ({
  name: "statement.pdf",
  added_at: "2026-09-01T10:00:00Z",
  last_uploaded_at: "2026-09-03T10:00:00Z",
  last_uploaded_by: { id: "u9", username: "clerk", display_name: "Records Clerk" },
  extraction,
  events: [
    { seq: 3, ts: "2026-09-03T10:05:00Z", display_name: "statement.pdf", stage: "failed", attempt_number: 2, chunk_count: null, failure_kind: "upsert_failed" },
    { seq: 2, ts: "2026-09-03T10:01:00Z", display_name: "statement.pdf", stage: "extracting", attempt_number: 1, chunk_count: null }
  ]
});

beforeEach(() => {
  vi.restoreAllMocks();
  h.cp.mockReset();
  h.hold.mockReset();
  h.hold.mockResolvedValue({
    held: true,
    hold: { reason: "Preservation order", applied_by: "u7", applied_at: "2026-09-02T00:00:00Z", applied_by_name: "Insp Shah (shah)" },
    history: [{ event: "applied", reason: "Preservation order", actor: "u7", occurred_at: "2026-09-02T00:00:00Z", actor_name: "Insp Shah (shah)" }]
  });
  h.perms = new Set(["source.view"]);
  h.details = details({ by: "workstation", verified: true, reason: null });
  h.cp.mockImplementation((path: string) => {
    if (path.startsWith("/api/documents?"))
      return Promise.resolve({ documents: [doc], total: 1, facets: { owners: [], departments: [], tags: [] }, clearance: { code: "PA", rank: 1 } });
    if (path === "/api/documents/statement.pdf/details") return Promise.resolve(h.details);
    if (path.startsWith("/api/ingestion/events")) return Promise.resolve({ events: [] });
    return Promise.resolve({});
  });
});

async function openDetails() {
  render(<IngestPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "statement.pdf" }));
  return screen.findByTestId("document-details");
}

describe("DOC-08 — the detail panel", () => {
  it("shows summary, governance, extraction and pipeline history in one place", async () => {
    const panel = await openDetails();
    await waitFor(() => expect(within(panel).getByText("Records Clerk (clerk), Sep 3, 2026", { exact: false })).toBeInTheDocument());
    expect(within(panel).getByText("Kuloko Prep on a workstation (verified)")).toBeInTheDocument();
    expect(within(panel).getByText("Traffic")).toBeInTheDocument();
    expect(within(panel).getByText("case-1")).toBeInTheDocument();
    expect(within(panel).getByText("RMS")).toBeInTheDocument();
    expect(within(panel).getByText("Extracting text")).toBeInTheDocument();
    expect(within(panel).getByText(/could not be saved to the search index/)).toBeInTheDocument();
    expect(h.cp).toHaveBeenCalledWith("/api/documents/statement.pdf/details");
  });

  it("an appliance fallback from Prep says why the workstation text was not used", async () => {
    h.details = details({ by: "appliance", verified: false, via_prep: true, reason: "No pre-extraction was supplied." });
    const panel = await openDetails();
    expect(await within(panel).findByText(/whose extraction was not used: No pre-extraction was supplied\./)).toBeInTheDocument();
  });

  it("a video waiting for the video worker says so, without counting anyone else's", async () => {
    h.details = { ...details({ by: "appliance", verified: false, reason: null }), video_state: "queued" };
    const panel = await openDetails();
    const line = await within(panel).findByTestId("document-video-state");
    expect(line.textContent).toMatch(/Waiting its turn — the appliance prepares one video at a time/);
    expect(line.textContent).not.toMatch(/\d/);
  });

  it("a video being prepared says so", async () => {
    h.details = { ...details({ by: "appliance", verified: false, reason: null }), video_state: "preparing" };
    const panel = await openDetails();
    expect((await within(panel).findByTestId("document-video-state")).textContent).toMatch(/Being prepared on the appliance now/);
  });

  it("a video a workstation prepared is being finished, not prepared, on the appliance", async () => {
    h.details = { ...details({ by: "workstation", verified: true, reason: null }), video_state: "preparing" };
    const panel = await openDetails();
    const line = await within(panel).findByTestId("document-video-state");
    expect(line.textContent).toMatch(/^Prepared on a workstation\. The appliance is describing any frames/);
    expect(line.textContent).not.toMatch(/Being prepared on the appliance/);
  });

  it("a workstation-prepared video waiting for the appliance says so, without counting", async () => {
    h.details = { ...details({ by: "workstation", verified: true, reason: null }), video_state: "queued" };
    const panel = await openDetails();
    const line = await within(panel).findByTestId("document-video-state");
    expect(line.textContent).toMatch(/^Prepared on a workstation\. Waiting its turn/);
    expect(line.textContent).not.toMatch(/\d/);
  });

  it("no video state, no video line (positive control: the panel itself rendered)", async () => {
    const panel = await openDetails();
    await waitFor(() => expect(within(panel).getByText("Kuloko Prep on a workstation (verified)")).toBeInTheDocument());
    expect(within(panel).queryByTestId("document-video-state")).toBeNull();
  });
});

describe("DOC-09 — hold history in the panel", () => {
  it("names who placed the hold, for documents.legalhold holders", async () => {
    h.perms.add("documents.legalhold");
    const panel = await openDetails();
    expect(await within(panel).findByText(/placed by Insp Shah \(shah\)/)).toBeInTheDocument();
    const history = within(panel).getByRole("list", { name: "Hold history" });
    expect(within(history).getByText(/Placed by Insp Shah \(shah\): Preservation order/)).toBeInTheDocument();
  });

  it("without the slug the hold route is never asked (the badge facts still show)", async () => {
    const panel = await openDetails();
    // positive control: the panel rendered the row-level hold facts
    expect(within(panel).getByText(/Under hold since/)).toBeInTheDocument();
    expect(h.hold).not.toHaveBeenCalled();
    expect(within(panel).queryByRole("list", { name: "Hold history" })).toBeNull();
  });
});

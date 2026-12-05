/**
 * WP-AC4a — labels, many per document (UI half).
 *
 * 1. Upload: two labels chosen -> two `labels` form fields, no `compartment`
 *    field. Positive control: nothing chosen ("No compartment change", the
 *    selected default) sends no `labels` field at all (D8).
 * 2. Register: a row with two held labels shows two chips.
 * 3. Register editor: GET /labels pre-ticks the current set; Save PUTs the
 *    WHOLE set as `label_ids`; unticking everything PUTs [].
 * 4. Query stream: the classification frame's `labels` (source -> list) is
 *    stamped onto the answer's sources.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const HR = { id: "id-hr", key: "hr", label: "Human Resources" };
const PAY = { id: "id-pay", key: "payroll", label: "Payroll" };
const OPS = { id: "id-ops", key: "ops", label: "Operations" };

const h = vi.hoisted(() => ({
  cp: vi.fn(),
  perms: new Set<string>(),
  page: null as unknown
}));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: (s: string) => h.perms.has(s) })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: h.cp,
  getClassifications: () =>
    Promise.resolve({
      classifications: [{ code: "PA", rank: 1, display_label: "Protected A" }],
      levels: ["PA"], default_code: "PA",
      can_downgrade: true
    }),
  getCompartments: () =>
    Promise.resolve({
      compartments: [
        { ...HR, visibility: "open" },
        { ...PAY, visibility: "need_to_know" },
        { ...OPS, visibility: "need_to_know" }
      ]
    }),
  getDocumentHold: () => Promise.resolve({ held: false, hold: null, history: [] })
}));

import { IngestPanel } from "@/components/upload/IngestPanel";
import { submitQueryStream } from "@/lib/api/queryStreamClient";

const PA = { code: "PA", rank: 1, display_label: "Protected A" };
function row(name: string, extra: Record<string, unknown> = {}) {
  return {
    name, classification: PA, vector_count: 3, page_count: 0, status: "indexed",
    first_seen: null, last_activity: null, governance: null,
    freshness: { colour: "amber", reason: "Amber: unreviewed (no governance metadata)" },
    ...extra
  };
}
const page = (documents: unknown[]) => ({
  documents, total: documents.length, facets: { owners: [], departments: [], tags: [] },
  clearance: { code: "PA", rank: 1 }
});

beforeEach(() => {
  h.cp.mockReset();
  h.perms = new Set(["source.view", "source.upload", "documents.compartment"]);
  h.page = page([]);
  h.cp.mockImplementation((path: string, init?: { method?: string }) => {
    if (path.startsWith("/api/documents?")) return Promise.resolve(h.page);
    if (path.startsWith("/api/prep/register-lookup?")) return Promise.resolve({ matches: [] });
    if (path.startsWith("/api/ingestion/events")) return Promise.resolve({ events: [] });
    if (path === "/api/ingest/upload") return Promise.resolve({ ok: true });
    if (path === "/api/documents/a.pdf/labels" && (!init?.method || init.method === "GET"))
      return Promise.resolve({ name: "a.pdf", labels: [HR] });
    if (path === "/api/documents/a.pdf/labels" && init?.method === "PUT")
      return Promise.resolve({ name: "a.pdf", labels: [] });
    return Promise.resolve({});
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const uploadCalls = () => h.cp.mock.calls.filter((c) => c[0] === "/api/ingest/upload");
const sentForm = (i = 0) => uploadCalls()[i][1].rawBody as FormData;

function stageFile(name: string) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(["hello"], name, { type: "text/plain" })] } });
}

async function readyToUpload() {
  render(<IngestPanel />);
  await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
  // The picker renders once GET /api/compartments has answered.
  return (await screen.findByLabelText("Topics:")) as HTMLSelectElement;
}

function choose(select: HTMLSelectElement, values: string[]) {
  for (const o of Array.from(select.options)) o.selected = values.includes(o.value);
  fireEvent.change(select);
}

describe("WP-AC4a — the upload label picker", () => {
  it("positive control: the default is \"No compartment change\" and sends no labels field", async () => {
    const select = await readyToUpload();
    expect(select.multiple).toBe(true);
    expect(Array.from(select.selectedOptions, (o) => o.textContent)).toEqual(["No compartment change"]);
    stageFile("a.txt");
    const review = screen.getByRole("region", { name: "Review before uploading" });
    expect(within(review).getByText("No compartment change")).toBeInTheDocument();
    fireEvent.click(within(review).getByRole("button", { name: "Upload 1 file" }));
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(sentForm().getAll("labels")).toEqual([]);
    expect(sentForm().has("compartment")).toBe(false);
  });

  it("two labels chosen send two `labels` fields, and the review names both", async () => {
    const select = await readyToUpload();
    choose(select, [HR.id, PAY.id]);
    expect(Array.from(select.selectedOptions, (o) => o.value)).toEqual([HR.id, PAY.id]);
    stageFile("a.txt");
    const review = screen.getByRole("region", { name: "Review before uploading" });
    expect(within(review).getByText("Human Resources, Payroll")).toBeInTheDocument();
    fireEvent.click(within(review).getByRole("button", { name: "Upload 1 file" }));
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(sentForm().getAll("labels")).toEqual([HR.id, PAY.id]);
    expect(sentForm().has("compartment")).toBe(false);
  });

  it("choosing \"No compartment change\" again clears the labels", async () => {
    const select = await readyToUpload();
    choose(select, [HR.id]);
    choose(select, ["", HR.id]);
    expect(Array.from(select.selectedOptions, (o) => o.value)).toEqual([""]);
  });

  it("never shows a label's visibility on the upload screen (δ-8)", async () => {
    const select = await readyToUpload();
    expect(screen.queryByText(/need.to.know|need_to_know/i)).not.toBeInTheDocument();
    // Positive control: the picker lists the labels by name only.
    const picker = select.closest("p")!.textContent ?? "";
    expect(picker).toContain("Payroll");
    expect(picker).not.toMatch(/\bopen\b|need|visib/i);
  });
});

describe("WP-AC4a — the register", () => {
  it("a row with two held labels shows two chips", async () => {
    h.page = page([row("a.pdf", { labels: [{ key: "hr", label: "Human Resources" }, { key: "payroll", label: "Payroll" }] })]);
    render(<IngestPanel />);
    expect(await screen.findByLabelText("Label: Human Resources")).toBeInTheDocument();
    expect(screen.getByLabelText("Label: Payroll")).toBeInTheDocument();
  });

  it("the editor pre-ticks the current set and PUTs the WHOLE set", async () => {
    h.page = page([row("a.pdf", { labels: [{ key: "hr", label: "Human Resources" }] })]);
    render(<IngestPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Manage a.pdf" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Topics" }));
    const hr = (await screen.findByRole("checkbox", { name: "Human Resources" })) as HTMLInputElement;
    await waitFor(() => expect(hr.checked).toBe(true));
    const save = screen.getByRole("button", { name: "Save topics" });
    expect(save).toBeDisabled(); // nothing changed yet
    fireEvent.click(screen.getByRole("checkbox", { name: "Payroll" }));
    fireEvent.click(screen.getByRole("button", { name: "Save topics" }));
    await waitFor(() =>
      expect(h.cp).toHaveBeenCalledWith("/api/documents/a.pdf/labels", expect.objectContaining({ method: "PUT" })));
    const put = h.cp.mock.calls.find((c) => c[0] === "/api/documents/a.pdf/labels" && c[1]?.method === "PUT")!;
    expect(JSON.parse(put[1].body)).toEqual({ label_ids: [HR.id, PAY.id] });
    expect(h.cp.mock.calls.some((c) => String(c[0]).endsWith("/compartment"))).toBe(false);
  });

  it("unticking every label PUTs an empty set (clear)", async () => {
    h.page = page([row("a.pdf", { labels: [{ key: "hr", label: "Human Resources" }] })]);
    render(<IngestPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Manage a.pdf" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Topics" }));
    const hr = (await screen.findByRole("checkbox", { name: "Human Resources" })) as HTMLInputElement;
    await waitFor(() => expect(hr.checked).toBe(true));
    fireEvent.click(hr);
    fireEvent.click(screen.getByRole("button", { name: "Clear topics" }));
    await waitFor(() => {
      const put = h.cp.mock.calls.find((c) => c[0] === "/api/documents/a.pdf/labels" && c[1]?.method === "PUT");
      expect(put && JSON.parse(put[1].body)).toEqual({ label_ids: [] });
    });
  });
});

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("WP-AC4a — the query stream", () => {
  it("stamps the frame's `labels` list onto the answer's sources", async () => {
    const frames = [
      `data: {"type":"classification","sources":{"a.pdf":{"code":"PA","rank":1,"display_label":"Protected A"},"b.pdf":{"code":"PA","rank":1,"display_label":"Protected A"}},"labels":{"a.pdf":[{"key":"hr","label":"Human Resources"},{"key":"payroll","label":"Payroll"}]}}\n\n`,
      `data: {"type":"answer","answer":"x","model":"m","sources":[{"source":"a.pdf"},{"source":"b.pdf"}]}\n\n`,
      `data: {"type":"done","ts":3}\n\n`
    ];
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(frames)));
    const response = await submitQueryStream({ query: "q" });
    expect(response.sources?.[0].labels).toEqual([
      { key: "hr", label: "Human Resources" },
      { key: "payroll", label: "Payroll" }
    ]);
    // A source the frame names no labels for carries none (absent, D4).
    expect(response.sources?.[1] && "labels" in response.sources[1]).toBe(false);
  });
});

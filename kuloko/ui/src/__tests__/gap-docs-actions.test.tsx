/**
 * UI gap audit — Documents actions (DOC area).
 *
 * DOC-18 422 validation arrays read as "field: message"; a string refusal
 *        stays verbatim.
 * DOC-11 "Mark reviewed now" is disabled without a saved review interval
 *        (positive control: enabled once one is set).
 * DOC-22 "Last reviewed on" is sent only when changed.
 * DOC-09 hold apply/release use an in-app dialog: apply refuses an empty
 *        reason without calling the API; release carries its reason.
 * DOC-16 the "I affirm reviewed" box clears after a drop.
 * DOC-17 owner is a picker for documents.govern holders, typed otherwise.
 * DOC-24 without source.view an upload ends at "Received", and the events
 *        feed is never asked.
 * WP-AC2 UI-03 (δ): a same-named visible document offers Replace it / Keep
 *        both, Keep both the default; Replace sends `replace=<identity>` at
 *        the target's level (ε); progress follows the response's identity
 *        (A-16); the register and events show display names.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const h = vi.hoisted(() => ({
  cp: vi.fn(),
  apply: vi.fn(),
  release: vi.fn(),
  perms: new Set<string>(),
  page: null as unknown,
  // WP-AC2: GET /api/prep/register-lookup answers, by display name.
  lookup: {} as Record<string, unknown[]>,
  ladder: null as unknown,
  upload: null as null | ((form: FormData) => Promise<unknown>),
  events: [] as unknown[]
}));

vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useAuth: () => ({ hasPerm: (s: string) => h.perms.has(s) })
}));

vi.mock("@/lib/api/controlPlane", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cp: h.cp,
  applyDocumentHold: h.apply,
  releaseDocumentHold: h.release,
  getClassifications: () =>
    Promise.resolve(h.ladder ?? {
      classifications: [{ code: "PA", rank: 1, display_label: "Protected A" }],
      levels: ["PA"], default_code: "PA", // WP-AC3a: held set replaces ceiling
      can_downgrade: true
    }),
  getCompartments: () => Promise.resolve({ compartments: [] }),
  getDocumentHold: () => Promise.resolve({ held: false, hold: null, history: [] })
}));

import { IngestPanel } from "@/components/upload/IngestPanel";
import { ApiError } from "@/lib/api/controlPlane";
import { formatApiDetail } from "@/components/upload/documentCopy";

const PA = { code: "PA", rank: 1, display_label: "Protected A" };
const gov = (extra: Record<string, unknown> = {}) => ({
  owner: null, review_date: null, review_interval_days: null, expiry_date: null,
  department: null, source_system: null, tags: [], updated_at: null, ...extra
});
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
  vi.restoreAllMocks();
  h.cp.mockReset();
  h.apply.mockReset();
  h.release.mockReset();
  h.apply.mockResolvedValue({});
  h.release.mockResolvedValue({});
  h.perms = new Set(["source.view", "source.upload"]);
  h.page = page([]);
  h.lookup = {};
  h.ladder = null;
  h.upload = null;
  h.events = [];
  h.cp.mockImplementation((path: string, init?: { rawBody?: FormData }) => {
    if (path.startsWith("/api/documents?")) return Promise.resolve(h.page);
    if (path.startsWith("/api/prep/register-lookup?")) {
      const name = new URLSearchParams(path.split("?")[1]).get("filename") ?? "";
      return Promise.resolve({ matches: h.lookup[name] ?? [] });
    }
    if (path.startsWith("/api/ingestion/events")) {
      const want = new URLSearchParams(path.split("?")[1]).get("display_name");
      return Promise.resolve({
        events: want
          ? h.events.filter((e) => (e as { display_name: string }).display_name === want)
          : h.events
      });
    }
    if (path === "/api/ingest/upload" && h.upload) return h.upload(init!.rawBody!);
    if (path === "/api/documents/governance/owner-candidates")
      return Promise.resolve({ users: [{ id: "u1", username: "j.smith", display_name: "J Smith" }] });
    if (path === "/api/ingest/upload") return Promise.resolve({ ok: true });
    return Promise.resolve({});
  });
});

const openMenuItem = async (doc: string, item: string) => {
  fireEvent.click(await screen.findByRole("button", { name: `Manage ${doc}` }));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
};

describe("DOC-18 — validation errors are readable", () => {
  it("formats a FastAPI 422 array as field: message", () => {
    const detail = [
      { loc: ["body", "review_interval_days"], msg: "Input should be less than or equal to 3650", type: "x" },
      { loc: ["body", "tags"], msg: "Value error, at most 32 tags", type: "x" }
    ];
    expect(formatApiDetail(detail)).toBe(
      "Review interval (days): Input should be less than or equal to 3650; Tags: at most 32 tags"
    );
    expect(formatApiDetail(detail)).not.toContain("[object Object]");
  });

  it("positive control: a string refusal is returned verbatim", () => {
    expect(formatApiDetail("document not found")).toBe("document not found");
  });

  it("the Govern save shows the formatted 422", async () => {
    h.perms.add("documents.govern");
    h.page = page([row("a.pdf")]);
    const base = h.cp.getMockImplementation()!;
    h.cp.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === "/api/documents/a.pdf/governance" && init?.method === "PATCH") {
        return Promise.reject(new ApiError(422, [{ loc: ["body", "department"], msg: "String should have at most 128 characters" }]));
      }
      return base(path, init);
    });
    render(<IngestPanel />);
    await openMenuItem("a.pdf", "Govern");
    fireEvent.click(screen.getByRole("button", { name: "Save governance" }));
    expect(await screen.findByText("Save refused: Department: String should have at most 128 characters")).toBeInTheDocument();
  });
});

describe("DOC-11 / DOC-22 — reviews", () => {
  it("Mark reviewed now is disabled without a review interval", async () => {
    h.perms.add("documents.govern");
    h.page = page([row("a.pdf", { governance: gov() })]);
    render(<IngestPanel />);
    await openMenuItem("a.pdf", "Govern");
    const btn = screen.getByRole("button", { name: "Mark reviewed now" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toMatch(/Set a review interval/);
  });

  it("positive control: enabled once an interval is saved, and posts", async () => {
    h.perms.add("documents.govern");
    h.page = page([row("a.pdf", { governance: gov({ review_interval_days: 365 }) })]);
    render(<IngestPanel />);
    await openMenuItem("a.pdf", "Govern");
    const btn = screen.getByRole("button", { name: "Mark reviewed now" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() => expect(h.cp).toHaveBeenCalledWith("/api/documents/a.pdf/reviewed", { method: "POST" }));
  });

  it("an earlier review date is sent; an untouched form does not send one", async () => {
    h.perms.add("documents.govern");
    h.page = page([row("a.pdf", { governance: gov({ review_date: "2026-01-05" }) })]);
    render(<IngestPanel />);
    await openMenuItem("a.pdf", "Govern");
    fireEvent.click(screen.getByRole("button", { name: "Save governance" }));
    await waitFor(() => expect(h.cp).toHaveBeenCalledWith("/api/documents/a.pdf/governance", expect.anything()));
    const first = h.cp.mock.calls.find((c) => c[0] === "/api/documents/a.pdf/governance")!;
    expect(JSON.parse(first[1].body)).not.toHaveProperty("review_date");

    h.cp.mockClear();
    await openMenuItem("a.pdf", "Govern");
    fireEvent.change(screen.getByLabelText(/Last reviewed on/), { target: { value: "2026-03-14" } });
    fireEvent.click(screen.getByRole("button", { name: "Save governance" }));
    await waitFor(() => expect(h.cp).toHaveBeenCalledWith("/api/documents/a.pdf/governance", expect.anything()));
    const second = h.cp.mock.calls.find((c) => c[0] === "/api/documents/a.pdf/governance")!;
    expect(JSON.parse(second[1].body).review_date).toBe("2026-03-14");
  });
});

describe("DOC-09 — hold dialog", () => {
  it("apply refuses an empty reason without calling the API, then applies with one", async () => {
    h.perms.add("documents.legalhold");
    h.page = page([row("a.pdf")]);
    render(<IngestPanel />);
    await openMenuItem("a.pdf", "Hold");
    const dialog = await screen.findByTestId("confirm-dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Place hold" }));
    expect(await within(dialog).findByText("Enter a reason to place the hold.")).toBeInTheDocument();
    expect(h.apply).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/Reason \(required\)/), { target: { value: "Preservation order 24-1182" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Place hold" }));
    await waitFor(() => expect(h.apply).toHaveBeenCalledWith("a.pdf", "Preservation order 24-1182"));
  });

  it("release carries the optional reason", async () => {
    h.perms.add("documents.legalhold");
    h.page = page([row("a.pdf", { legal_hold: { reason: "order", applied_at: "2026-09-01T00:00:00Z" } })]);
    render(<IngestPanel />);
    await openMenuItem("a.pdf", "Release hold");
    const dialog = await screen.findByTestId("confirm-dialog");
    fireEvent.change(within(dialog).getByLabelText(/Reason for release/), { target: { value: "Order lifted" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Release hold" }));
    await waitFor(() => expect(h.release).toHaveBeenCalledWith("a.pdf", "Order lifted"));
  });

  it("no native prompt or confirm remains for holds", () => {
    // code only: comments may record what was replaced
    const src = readFileSync(resolve(__dirname, "../components/upload/IngestPanel.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(src).not.toContain("window.prompt");
    expect(src).not.toContain("Release the legal hold on \"${name}\"? This");
    // positive control: the file read is the right one (purge keeps its confirm, DOC-20 is Mub's)
    expect(src).toContain("Purge \"${shownName(name)}\"?");
  });
});

function stageFile(name: string) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["hello"], name, { type: "text/plain" });
  fireEvent.change(input, { target: { files: [file] } });
}

// UI-04: choosing a file only stages it; Upload (after the review) sends it.
function dropFile(name: string) {
  stageFile(name);
  fireEvent.click(screen.getByRole("button", { name: "Upload 1 file" }));
}

const uploadCalls = () => h.cp.mock.calls.filter((c) => c[0] === "/api/ingest/upload");

describe("UI-04 — a review step before anything is sent", () => {
  it("choosing a file sends nothing; the review shows file, size, classification and governance", async () => {
    render(<IngestPanel />);
    await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
    stageFile("brief.txt");
    const review = screen.getByRole("region", { name: "Review before uploading" });
    expect(within(review).getByText("brief.txt")).toBeInTheDocument();
    expect(within(review).getByText("5 B")).toBeInTheDocument();
    expect(within(review).getByText(/can't be changed after upload/)).toBeInTheDocument();
    expect(within(review).getByText(/None — the document starts unreviewed/)).toBeInTheDocument();
    // Nothing went to the pipeline on choosing.
    await new Promise((r) => setTimeout(r, 20));
    expect(uploadCalls()).toHaveLength(0);
    // Positive control: Upload sends exactly the staged file.
    fireEvent.click(within(review).getByRole("button", { name: "Upload 1 file" }));
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect((uploadCalls()[0][1].rawBody as FormData).get("file")).toBeInstanceOf(File);
    expect(screen.queryByRole("region", { name: "Review before uploading" })).toBeNull();
  });

  it("Remove takes one file out; Clear empties the review", async () => {
    render(<IngestPanel />);
    await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
    stageFile("a.txt");
    stageFile("b.txt");
    expect(screen.getByRole("button", { name: "Upload 2 files" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove a.txt" }));
    expect(screen.getByRole("button", { name: "Upload 1 file" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Review before uploading" })).toBeNull();
    expect(uploadCalls()).toHaveLength(0);
  });
});

// WP-AC2: a visible document the lookup returns (identity + display name).
function match(identity: string, extra: Record<string, unknown> = {}) {
  return {
    document: identity,
    display_name: "memo.txt",
    level: { rank: 1, code: "PA", label: "Protected A" },
    added_at: "2026-10-01T09:00:00Z",
    added_by: "J Smith",
    ...extra
  };
}
const lookupCalls = () =>
  h.cp.mock.calls.filter((c) => String(c[0]).startsWith("/api/prep/register-lookup"));
const sentForm = (i = 0) => uploadCalls()[i][1].rawBody as FormData;

async function readyToUpload() {
  render(<IngestPanel />);
  await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
}

describe("UI-03 / WP-AC2 δ — Replace it or Keep both", () => {
  it("a same-named visible document asks first: Replace it / Keep both, Keep both the default", async () => {
    h.lookup = { "memo.txt": [match("memo__a1b2c3d4e5f6.txt")] };
    await readyToUpload();
    dropFile("memo.txt");
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText('A document named "memo.txt" already exists')).toBeInTheDocument();
    // What is there: level, date, uploader.
    expect(within(dialog).getByText(/Protected A · added .* · by J Smith/)).toBeInTheDocument();
    const keep = within(dialog).getByRole("button", { name: "Keep both" });
    const replace = within(dialog).getByRole("button", { name: "Replace it" });
    // Keep both is the default: focused (so Enter keeps both) and primary.
    expect(keep).toHaveFocus();
    expect(keep.className).toContain("k-ui-btn--primary");
    expect(replace).not.toHaveFocus();
    expect(replace.className).toContain("k-ui-btn--danger");
    expect(uploadCalls()).toHaveLength(0);
    // Asked by display name, of the guarded lookup (never the identity).
    expect(lookupCalls().map((c) => c[0])).toEqual([
      "/api/prep/register-lookup?filename=memo.txt"
    ]);
  });

  it("Keep both uploads a new document: no replace field, not marked replaced", async () => {
    h.lookup = { "memo.txt": [match("memo__a1b2c3d4e5f6.txt")] };
    await readyToUpload();
    dropFile("memo.txt");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep both" }));
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(sentForm().get("replace")).toBeNull();
    expect(sentForm().get("classification")).toBe("PA");
    expect(await screen.findByText(/received; processing/)).toBeInTheDocument();
    expect(screen.queryByText("replaced the earlier version")).toBeNull();
  });

  it("Replace it sends replace=<identity> at the target's current level (ε), and says so", async () => {
    // The review defaults to the uploader's ceiling (PB); the target is PA.
    h.ladder = {
      classifications: [
        { code: "PA", rank: 1, display_label: "Protected A" },
        { code: "PB", rank: 2, display_label: "Protected B" }
      ],
      levels: ["PA", "PB"], default_code: "PB", // WP-AC3a: held set replaces ceiling
      can_downgrade: true
    };
    h.lookup = { "memo.txt": [match("memo__a1b2c3d4e5f6.txt")] };
    await readyToUpload();
    dropFile("memo.txt");
    const dialog = await screen.findByRole("alertdialog");
    expect((within(dialog).getByLabelText(/Level if replaced/) as HTMLSelectElement).value).toBe("PA");
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace it" }));
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(sentForm().get("replace")).toBe("memo__a1b2c3d4e5f6.txt");
    expect(sentForm().get("classification")).toBe("PA");
    expect(await screen.findByText("replaced the earlier version")).toBeInTheDocument();
  });

  it("several visible matches: pick which one; Replace waits for the pick", async () => {
    h.lookup = {
      "memo.txt": [
        match("memo__aaaaaaaaaaaa.txt", { added_by: "J Smith" }),
        match("memo__bbbbbbbbbbbb.txt", {
          added_by: "R Roe",
          level: { rank: 1, code: "PA", label: "Protected A" }
        })
      ]
    };
    await readyToUpload();
    dropFile("memo.txt");
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/2 documents you can see have this name/)).toBeInTheDocument();
    const radios = within(dialog).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    // Nothing preselected: a mistaken replace destroys.
    expect(radios.every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    const replace = within(dialog).getByRole("button", { name: "Replace it" });
    expect(replace).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Keep both" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("radio", { name: /by R Roe/ }));
    expect(replace).not.toBeDisabled();
    fireEvent.click(replace);
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(sentForm().get("replace")).toBe("memo__bbbbbbbbbbbb.txt");
  });

  it("Back to review sends nothing and keeps the file staged", async () => {
    h.lookup = { "memo.txt": [match("memo__a1b2c3d4e5f6.txt")] };
    await readyToUpload();
    dropFile("memo.txt");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to review" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Upload 1 file" })).toBeInTheDocument();
    expect(uploadCalls()).toHaveLength(0);
  });

  it("positive control: no visible match uploads without asking, as a new document", async () => {
    h.lookup = { "memo.txt": [match("memo__a1b2c3d4e5f6.txt")] };
    await readyToUpload();
    dropFile("memo-2.txt");
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(lookupCalls()).toHaveLength(1); // it was asked, and said none
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sentForm().get("replace")).toBeNull();
    expect(screen.queryByText("replaced the earlier version")).toBeNull();
  });

  it("no-oracle: without source.view nothing is asked, and nothing can be replaced", async () => {
    // The lookup is clearance- and compartment-filtered server-side, so a
    // document the uploader cannot see is "not found" — the same answer as a
    // name that does not exist. Without source.view nothing is asked at all;
    // the upload goes up as a new document and touches nothing existing.
    h.perms = new Set(["source.upload"]);
    h.lookup = { "memo.txt": [match("memo__a1b2c3d4e5f6.txt")] };
    await readyToUpload();
    dropFile("memo.txt");
    await waitFor(() => expect(uploadCalls()).toHaveLength(1));
    expect(lookupCalls()).toHaveLength(0);
    expect(h.cp.mock.calls.some((c) => String(c[0]).startsWith("/api/documents"))).toBe(false);
    expect(sentForm().get("replace")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([
    [404, "document not found", "The document to replace wasn't found, so nothing was replaced."],
    [409, "under legal hold", "That document is under legal hold, so it can't be replaced."],
    [
      422,
      "A replacement must be the same file type as the document it replaces.",
      "A replacement must be the same file type as the document it replaces."
    ]
  ])("a refused replace (%i) reads as a plain sentence", async (status, detail, sentence) => {
    h.lookup = { "memo.txt": [match("memo__a1b2c3d4e5f6.txt")] };
    h.upload = () => Promise.reject(new ApiError(status, detail));
    await readyToUpload();
    dropFile("memo.txt");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace it" }));
    expect(await screen.findByText(sentence, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText("replaced the earlier version")).toBeNull();
  });
});

describe("WP-AC2 A-16 — progress follows the identity the upload returns", () => {
  it("polls the events feed by the response's filename, not the local name", async () => {
    // A local name no other test uses: earlier tests' upload timers can still
    // poll their own names after they unmount.
    const identity = "followme__a1b2c3d4e5f6.txt";
    h.upload = () => Promise.resolve({ ok: true, filename: identity, size: 5 });
    h.events = [
      { seq: 1, ts: "2026-11-04T10:00:00Z", display_name: identity,
        document_display_name: "followme.txt", stage: "indexed",
        attempt_number: 1, chunk_count: 4 }
    ];
    await readyToUpload();
    dropFile("followme.txt");
    // The row (shown by the name people know) resolves from the identity's events.
    expect(
      await screen.findByText(/Indexed — 4 chunks, searchable/, undefined, { timeout: 5000 })
    ).toBeInTheDocument();
    const polled = h.cp.mock.calls
      .map((c) => String(c[0]))
      .filter((p) => p.startsWith("/api/ingestion/events?display_name="));
    expect(polled).toContain(`/api/ingestion/events?display_name=${identity}&limit=50`);
    expect(polled.some((p) => p.includes("display_name=followme.txt"))).toBe(false);
  }, 10000);
});

describe("WP-AC2 — documents are named by their display name", () => {
  it("the register shows display_name; links and actions keep the identity", async () => {
    h.page = page([row("report__a1b2c3d4e5f6.pdf", { display_name: "report.pdf" })]);
    render(<IngestPanel />);
    const name = await screen.findByRole("button", { name: "report.pdf" });
    expect(name).toBeInTheDocument();
    expect(screen.queryByText("report__a1b2c3d4e5f6.pdf")).toBeNull();
    const download = screen.getByRole("link", { name: "Download report.pdf" });
    expect(download.getAttribute("href")).toBe("/api/documents/report__a1b2c3d4e5f6.pdf");
    expect(screen.getByRole("button", { name: "Manage report.pdf" })).toBeInTheDocument();
  });

  it("positive control: a legacy row (no display_name) shows its own name", async () => {
    h.page = page([row("legacy.pdf")]);
    render(<IngestPanel />);
    expect(await screen.findByRole("button", { name: "legacy.pdf" })).toBeInTheDocument();
  });

  it("the events table shows the document's display name", async () => {
    h.events = [
      { seq: 3, ts: "2026-11-04T10:00:00Z", display_name: "report__a1b2c3d4e5f6.pdf",
        document_display_name: "report.pdf", stage: "indexed", attempt_number: 1, chunk_count: 2 },
      { seq: 1, ts: "2026-11-04T09:00:00Z", display_name: "legacy.pdf",
        stage: "indexed", attempt_number: 1, chunk_count: 1 }
    ];
    render(<IngestPanel />);
    const table = (await screen.findByText("report.pdf")).closest("table")!;
    expect(within(table).queryByText("report__a1b2c3d4e5f6.pdf")).toBeNull();
    // Positive control: an event without a document display name keeps its name.
    expect(within(table).getByText("legacy.pdf")).toBeInTheDocument();
  });
});

describe("DOC-16 / DOC-17 — upload governance", () => {
  it("the reviewed box clears after a drop; owner is a picker for govern holders", async () => {
    h.perms.add("documents.govern");
    render(<IngestPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Governance \(optional\)/ }));
    expect(screen.getByText("These settings apply to every file in this drop.")).toBeInTheDocument();
    const owner = await screen.findByLabelText("Owner");
    expect(owner.tagName).toBe("SELECT");
    await waitFor(() => expect(within(owner).getByText("J Smith (j.smith)")).toBeInTheDocument());
    const box = screen.getByRole("checkbox", { name: /Mark as reviewed now/ }) as HTMLInputElement;
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
    dropFile("a.txt");
    await waitFor(() => expect(h.cp).toHaveBeenCalledWith("/api/ingest/upload", expect.anything()));
    const form = h.cp.mock.calls.find((c) => c[0] === "/api/ingest/upload")![1].rawBody as FormData;
    expect(form.get("gov_reviewed")).toBe("true"); // applied to THIS drop
    await waitFor(() => expect(box.checked).toBe(false)); // and not the next
  });

  it("without documents.govern the owner is typed", async () => {
    render(<IngestPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Governance \(optional\)/ }));
    expect(screen.getByLabelText("Owner (username)").tagName).toBe("INPUT");
    expect(screen.getByText(/A username that is not recognised leaves the document without an owner/)).toBeInTheDocument();
  });
});

describe("DOC-24 — upload-only users", () => {
  it("ends at Received and never polls the events feed", async () => {
    h.perms = new Set(["source.upload"]);
    render(<IngestPanel />);
    await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
    dropFile("a.txt");
    expect(await screen.findByText(/Received\. Your permissions don't include following its processing/)).toBeInTheDocument();
    expect(h.cp.mock.calls.some((c) => String(c[0]).startsWith("/api/ingestion/events"))).toBe(false);
  });

  it("positive control: with source.view the row is processing and the feed is asked", async () => {
    render(<IngestPanel />);
    await waitFor(() => expect(screen.getByLabelText("Classification:")).not.toBeDisabled());
    dropFile("a.txt");
    expect(await screen.findByText(/received; processing/)).toBeInTheDocument();
    expect(h.cp.mock.calls.some((c) => String(c[0]).startsWith("/api/ingestion/events"))).toBe(true);
  });
});

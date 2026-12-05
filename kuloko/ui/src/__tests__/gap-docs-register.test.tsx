/**
 * UI gap audit — Documents register (DOC area).
 *
 * DOC-19 a failed load says so; an empty, unfiltered register gives
 *        first-run guidance (positive control: a filtered empty list still
 *        says "No documents match").
 * DOC-29 the viewer's clearance is named in the intro.
 * DOC-14 "Searchable chunks", no "Vectors" / "Pages" columns.
 * DOC-13 the legend explains every status, reusing the locked wording.
 * DOC-15 Load more and sortable headers reach the API as offset/limit/sort.
 * DOC-25 owner filter lists every visible owner (facets), not the page's.
 * DOC-30 typing in the search box does not fetch per keystroke.
 * DOC-03 an attention row shows why, and Retry exists only with
 *        source.upload.reindex (paired with the slug-less negative).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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
      classifications: [
        { code: "U", rank: 0, display_label: "Unclassified" },
        { code: "PA", rank: 1, display_label: "Protected A" },
        { code: "PB", rank: 2, display_label: "Protected B" }
      ],
      levels: ["U", "PA"], default_code: "PA", // WP-AC3a: held set replaces ceiling
      can_downgrade: true
    }),
  getCompartments: () => Promise.resolve({ compartments: [] }),
  getDocumentHold: () => Promise.resolve({ held: false, hold: null, history: [] })
}));

import { IngestPanel } from "@/components/upload/IngestPanel";

const PA = { code: "PA", rank: 1, display_label: "Protected A" };

function row(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    classification: PA,
    vector_count: 12,
    page_count: 0,
    status: "indexed",
    first_seen: "2026-09-01T10:00:00Z",
    last_activity: "2026-09-02T10:00:00Z",
    governance: null,
    freshness: { colour: "amber", reason: "Amber: unreviewed (no governance metadata)" },
    ...extra
  };
}

function registerPage(documents: unknown[], extra: Record<string, unknown> = {}) {
  return {
    documents,
    total: documents.length,
    freshness_counts: { red: 0, amber: documents.length, green: 0 },
    facets: { owners: [], departments: [], tags: [] },
    clearance: { code: "PA", rank: 1 },
    ...extra
  };
}

const registerCalls = () =>
  h.cp.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith("/api/documents?"));

beforeEach(() => {
  vi.restoreAllMocks();
  h.cp.mockReset();
  h.perms = new Set(["source.view", "source.upload"]);
  h.page = registerPage([]);
  h.cp.mockImplementation((path: string) => {
    if (path.startsWith("/api/documents?")) {
      return h.page instanceof Error ? Promise.reject(h.page) : Promise.resolve(h.page);
    }
    if (path.startsWith("/api/ingestion/events")) return Promise.resolve({ events: [] });
    return Promise.resolve({});
  });
});

describe("DOC-19 — couldn't load vs no documents", () => {
  it("a failed load says so and never claims the register is empty", async () => {
    h.page = new Error("qdrant down");
    render(<IngestPanel />);
    expect(await screen.findByText("Could not load the register — retrying.")).toBeInTheDocument();
    expect(screen.queryByText("No documents match.")).toBeNull();
    expect(screen.queryByText(/No documents yet/)).toBeNull();
  });

  it("positive control: an empty unfiltered register gives first-run guidance", async () => {
    render(<IngestPanel />);
    expect(
      await screen.findByText("No documents yet — drop files above to add the first one.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Could not load the register — retrying.")).toBeNull();
  });

  it("with a filter set, an empty result still reads 'No documents match.'", async () => {
    render(<IngestPanel />);
    await screen.findByText(/No documents yet/);
    fireEvent.change(screen.getByLabelText("Filter by freshness"), { target: { value: "red" } });
    expect(await screen.findByText("No documents match.")).toBeInTheDocument();
  });
});

describe("DOC-29 / DOC-14 / DOC-13 — the register explains itself", () => {
  it("names the clearance, renames Vectors, and drops the Pages column", async () => {
    h.page = registerPage([row("a.pdf"), row("b.pdf", { page_count: 40 })]);
    render(<IngestPanel />);
    await screen.findByText("a.pdf");
    expect(screen.getByText(/Every document visible at your clearance \(Protected A\)/)).toBeInTheDocument();
    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent ?? "");
    expect(headers.some((t) => t.includes("Searchable chunks"))).toBe(true);
    expect(headers.some((t) => /^Vectors/.test(t))).toBe(false);
    expect(headers.some((t) => /^Pages/.test(t))).toBe(false);
    // split parts shown only where there are any
    expect(screen.getAllByText("40 split parts")).toHaveLength(1);
    // the freshness reason is visible, not only on hover
    expect(screen.getAllByText("Amber: unreviewed (no governance metadata)").length).toBeGreaterThan(0);
  });

  it("the legend covers every status, with the locked no-content wording verbatim", async () => {
    render(<IngestPanel />);
    await screen.findByText(/No documents yet/);
    const legend = screen.getByText("What do these mean?").closest("details") as HTMLElement;
    for (const term of ["indexed", "processing", "attention", "no content", "no-vectors", "green", "amber", "red"]) {
      expect(within(legend).getByText(term)).toBeInTheDocument();
    }
    expect(within(legend).getByText("No extractable text — this document won't be searchable.")).toBeInTheDocument();
  });
});

describe("DOC-15 — paging and sorting reach the API", () => {
  it("Load more widens the request; a header click sorts", async () => {
    h.page = registerPage([row("a.pdf")], { total: 450 });
    render(<IngestPanel />);
    await screen.findByText("a.pdf");
    // UI-01: 50 rows a page by default (was a fixed 300).
    expect(registerCalls().at(-1)).toContain("limit=50");
    expect(registerCalls().at(-1)).toContain("offset=0");
    fireEvent.click(screen.getByRole("button", { name: "Load 50 more" }));
    await waitFor(() => expect(registerCalls().at(-1)).toContain("limit=100"));

    fireEvent.click(screen.getByRole("button", { name: /Classification/ }));
    await waitFor(() => expect(registerCalls().at(-1)).toContain("sort=classification"));
    expect(registerCalls().at(-1)).toContain("dir=asc");
    fireEvent.click(screen.getByRole("button", { name: /Classification/ }));
    await waitFor(() => expect(registerCalls().at(-1)).toContain("dir=desc"));
  });

  it("positive control: no Load more when every row is shown", async () => {
    h.page = registerPage([row("a.pdf")]);
    render(<IngestPanel />);
    await screen.findByText("a.pdf");
    expect(screen.queryByRole("button", { name: /^Load \d+ more$/ })).toBeNull();
  });
});

describe("DOC-25 — owner filter choices", () => {
  it("lists owners from the facets, including ones not on this page", async () => {
    const lee = { id: "u1", username: "lee", display_name: "Sgt Lee" };
    const shah = { id: "u2", username: "shah", display_name: "Insp Shah" };
    h.page = registerPage(
      [row("a.pdf", { governance: { owner: lee, review_date: null, review_interval_days: null, expiry_date: null, department: "Traffic", source_system: null, tags: [], updated_at: null } })],
      { facets: { owners: [lee, shah], departments: ["Traffic"], tags: ["case-1"] } }
    );
    render(<IngestPanel />);
    await screen.findByText("a.pdf");
    const opts = within(screen.getByLabelText("Filter by owner")).getAllByRole("option").map((o) => o.textContent);
    expect(opts).toEqual(["Any owner", "Sgt Lee (lee)", "Insp Shah (shah)"]);
    // DOC-12: department and tag filters appear with facet values
    expect(within(screen.getByLabelText("Filter by department")).getByText("Traffic")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter by tag"), { target: { value: "case-1" } });
    await waitFor(() => expect(registerCalls().at(-1)).toContain("tag=case-1"));
  });
});

describe("DOC-30 — the search box is debounced", () => {
  it("three quick keystrokes make one request, for the final text", async () => {
    render(<IngestPanel />);
    await screen.findByText(/No documents yet/);
    const before = registerCalls().length;
    const box = screen.getByLabelText("Search by name");
    fireEvent.change(box, { target: { value: "i" } });
    fireEvent.change(box, { target: { value: "in" } });
    fireEvent.change(box, { target: { value: "inc" } });
    // positive control: the final text IS requested, after the pause
    await waitFor(() => expect(registerCalls().some((u) => u.includes("q=inc"))).toBe(true));
    const after = registerCalls().slice(before);
    expect(after.some((u) => /q=i(&|$)/.test(u) || /q=in(&|$)/.test(u))).toBe(false);
  });
});

describe("DOC-03 — why it failed, and Retry", () => {
  const failed = () =>
    registerPage([row("locked.pdf", { status: "attention", vector_count: 0, failure: { kind: "extract_failed" } })]);

  it("shows the reason on the row and offers Retry to source.upload.reindex", async () => {
    h.perms.add("source.upload.reindex");
    h.page = failed();
    render(<IngestPanel />);
    await screen.findByText("locked.pdf");
    expect(screen.getAllByText(/may be password-protected or damaged/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Manage locked.pdf" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Retry ingestion" }));
    await waitFor(() =>
      expect(h.cp).toHaveBeenCalledWith("/api/documents/locked.pdf/reingest", { method: "POST" })
    );
  });

  it("without the slug there is no Retry (the reason still shows)", async () => {
    h.page = failed();
    render(<IngestPanel />);
    await screen.findByText("locked.pdf");
    expect(screen.getAllByText(/may be password-protected or damaged/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Manage locked.pdf" }));
    // positive control: the menu opened (Details is always there)
    expect(await screen.findByRole("menuitem", { name: "Details" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Retry|Re-index/ })).toBeNull();
  });
});

describe("UI-01 — pipeline events are reachable without scrolling the register", () => {
  it("rows per page is a choice that reaches the API and is remembered", async () => {
    window.localStorage.removeItem("kuloko.documents.pageSize");
    h.page = registerPage([row("a.pdf")], { total: 450 });
    render(<IngestPanel />);
    await screen.findByText("a.pdf");
    expect(registerCalls().at(-1)).toContain("limit=50");
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "300" } });
    await waitFor(() => expect(registerCalls().at(-1)).toContain("limit=300"));
    expect(window.localStorage.getItem("kuloko.documents.pageSize")).toBe("300");
    window.localStorage.removeItem("kuloko.documents.pageSize");
  });

  it("a button at the top jumps to the pipeline events, and one there jumps back", async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute("aria-label") ?? this.tagName);
    };
    try {
      render(<IngestPanel />);
      fireEvent.click(await screen.findByRole("button", { name: "Pipeline activity ↓" }));
      expect(scrolled).toEqual(["Pipeline activity"]);
      fireEvent.click(screen.getByRole("button", { name: "↑ Back to top" }));
      expect(scrolled).toEqual(["Pipeline activity", "HEADER"]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

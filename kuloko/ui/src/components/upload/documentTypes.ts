// Register and detail shapes for the Documents screen. The server is
// authoritative; these only mirror GET /api/documents and its detail route.

// Phase A — governance metadata shapes. governance is null for ungoverned
// documents (the honest state), and freshness is computed server-side at
// read time — the reason sentence IS the explanation, shown verbatim.
export type GovernanceOwner = { id: string; username: string | null; display_name: string | null };
export type Governance = {
  owner: GovernanceOwner | null;
  review_date: string | null;
  review_interval_days: number | null;
  expiry_date: string | null;
  department: string | null;
  source_system: string | null;
  tags: string[];
  updated_at: string | null;
};
export type Freshness = { colour: "red" | "amber" | "green"; reason: string };

// UB-3: the register is fetched from durable state via GET /api/documents
// (clearance-filtered server-side) — NOT derived from the event feed.
export type RegisterRow = {
  // WP-AC2: `name` is the document's identity (every URL and API call uses
  // it); `display_name` is the name people know. Legacy rows: the same.
  name: string;
  display_name?: string;
  classification: { code: string; rank: number; display_label: string };
  vector_count: number;
  page_count: number;
  status: string;
  first_seen: string | null;
  last_activity: string | null;
  governance: Governance | null;
  freshness: Freshness;
  // WP-C5: present ONLY when the viewer covers the doc's compartment
  // (server-gated chip field); absent = untagged OR not covered (D4).
  // WP-AC4a: a LIST — only the labels the viewer holds; absent when none.
  labels?: { key: string; label: string }[];
  // WP-C6 (C6-delta): present whenever the document is currently under a
  // legal hold — NOT coverage-gated.
  legal_hold?: { reason: string; applied_at: string };
  // DOC-03: on "attention" rows only — a fixed vocabulary, never raw text.
  failure?: { kind: string };
};

/** WP-AC2: the name to show for a register row. */
export function rowDisplayName(row: Pick<RegisterRow, "name" | "display_name">): string {
  return row.display_name || row.name;
}

/** WP-AC2: the name to show for a pipeline event. */
export function eventDisplayName(e: IngestionEvent): string | null {
  return e.document_display_name || e.display_name || e.document_id || null;
}

export type RegisterFacets = {
  owners: GovernanceOwner[];
  departments: string[];
  tags: string[];
};

export type IngestionEvent = {
  // WP-AC1 (AC1-η): this event's number among its own document's events,
  // in order. The appliance no longer sends the table's global id: its gaps
  // showed how much was happening in documents the user cannot see.
  seq: number;
  ts: string;
  document_id?: string | null;
  // The flow's file name: since WP-AC2 the document's IDENTITY (also the
  // feed's ?display_name= filter). document_display_name is the human name.
  display_name: string | null;
  document_display_name?: string | null;
  stage: string;
  attempt_number: number | null;
  chunk_count: number | null;
  // Raw pipeline detail; the upload row reads only status/outcome from it.
  detail?: { status?: string; outcome?: string } | null;
  // DOC-03: on failed events from the detail route.
  failure_kind?: string;
};

export type DocumentDetails = {
  name: string;
  display_name?: string;
  added_at: string | null;
  last_uploaded_at: string | null;
  last_uploaded_by: GovernanceOwner | null;
  extraction: { by: "workstation" | "appliance"; verified: boolean; via_prep?: boolean; reason: string | null } | null;
  /** A video still with the appliance's video worker; absent/null otherwise
   *  (and from an appliance that predates it). A state, never a count. */
  video_state?: "queued" | "preparing" | null;
  events: IngestionEvent[];
};

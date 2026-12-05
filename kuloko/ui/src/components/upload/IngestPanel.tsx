"use client";

/**
 * WP6 — Data Ingestion screen: upload through the authenticated gateway
 * (POST /api/ingest/upload, requires source.upload) + recent pipeline events
 * from /api/ingestion/events (requires source.view). The rich per-document
 * state board (IngestionSource management etc.) is Phase 1.
 */

import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/providers/AuthSessionProvider";
import { useStackedTable } from "@/lib/useStackedTable";
import { clearanceChipClass } from "@/lib/chips";
import { levelPick, visibleLevels } from "@/lib/levels";
import { CompartmentChip } from "@/components/ui/CompartmentChip";
import { RowActionsMenu } from "@/components/ui/RowActionsMenu";
import { KConfirmDialog } from "@/components/ui/primitives/KConfirmDialog";
import { RestrictToPicker } from "./RestrictToPicker";
import { UploadCue, type UploadCueData } from "@/components/upload/UploadCue";
import { PathListIngest } from "@/components/upload/PathListIngest";
import { workstationPrep } from "@/components/upload/workstationPrep";
import { desktopOriginals, type LocationKind } from "@/lib/originals/desktopOriginals";
import { DocumentDetailsPanel } from "@/components/upload/DocumentDetails";
import {
  FRESHNESS_LEGEND,
  GOV_LIMITS,
  failureReason,
  formatApiDetail,
  shortDate,
  stageLabel,
  statusLegend,
  todayIso
} from "@/components/upload/documentCopy";
import {
  eventDisplayName,
  rowDisplayName,
  type Freshness,
  type GovernanceOwner,
  type IngestionEvent,
  type RegisterFacets,
  type RegisterRow
} from "@/components/upload/documentTypes";
import { resolveUploadStatus } from "@/components/upload/uploadStatus";
import { notify, updateNotification } from "@/lib/notifications/store";
import { formatIdentity } from "@/lib/identity";
import {
  FACE_COPYING,
  FACE_WAITING,
  faceBatchSummary,
  faceRowFromJob,
  isFaceInFlight,
  type FaceJob,
} from "@/components/upload/faceJobStatus";
import { initialQueryParam } from "@/lib/queryParam";
import {
  ApiError,
  ClassificationsResponse,
  Compartment,
  applyDocumentHold,
  cp,
  getClassifications,
  getCompartments,
  holdPageOn401,
  registerLookupPath,
  releaseDocumentHold,
  type RegisterLookupMatch,
  type UploadProfile,
} from "@/lib/api/controlPlane";
import { lc, useTerms } from "@/lib/terms";

// Phase A governance / register shapes live in documentTypes.ts (shared
// with the DOC-08 detail panel).

function freshnessChipClass(colour: Freshness["colour"]): string {
  return colour === "green" ? "k-chip k-chip-green"
    : colour === "amber" ? "k-chip k-chip-amber"
    : "k-chip k-chip-red";
}

// DOC-03: the failure kind of a terminal "failed" event, from the detail the
// finalizer writes ({status: "stalled"} or {outcome: "..._failed"}).
function eventFailureKind(e: IngestionEvent): string | undefined {
  if (e.detail?.status === "stalled") return "stalled";
  return e.detail?.outcome;
}

// DOC-15: sortable register columns (the API's sort keys).
type SortKey = "name" | "classification" | "freshness" | "owner" | "chunks" | "status" | "added" | "last_activity";
// UI-01: rows per page is the reader's choice (remembered on this device).
// 300 at a time pushed the pipeline events below hundreds of rows.
const PAGE_SIZES = [50, 100, 300] as const;
const DEFAULT_PAGE_SIZE = 50;
const PAGE_SIZE_KEY = "kuloko.documents.pageSize";
// WP-AC4b: the last "Upload as…" profile chosen on this browser.
const UPLOAD_AS_KEY = "kuloko.upload.uploadAs";
// UI-04: how many staged files the review lists by name before summarising.
const REVIEW_LIST_MAX = 20;
// The API serves at most this many rows per request.
const API_MAX = 1000;

// WP-UX1 (UX1-α/β): the upload row resolves to the TERMINAL pipeline state,
// not the acceptance receipt. "processing" is the receipt ("received, not
// yet an outcome"); the row then advances from the events feed the panel
// already polls; failed attempts may advance again when automatically retried:
//   indexed     -> success ("Indexed — N chunks, searchable")
//   no-content  -> WARNING, not error: the upload succeeded, the extraction
//                  found nothing ("No extractable text — this document
//                  won't be searchable."). Never the word "failed".
//   failed      -> an honest attempt error; keep following automatic retries
// "error" remains the receipt itself failing (the POST was refused).
type UploadState = {
  // The name shown: the local file name, which is the display name.
  name: string;
  // WP-AC2 (A-16): the identity this row follows in the events feed — the
  // upload response's `filename` once it returns (a new upload is stored
  // under a fresh identity, never the local name).
  docName?: string;
  // DOC-24: "received" — accepted, but this user cannot follow processing
  // (no source.view), so the row ends honestly at the receipt.
  // Faces: "queued" — the photo is on the appliance's face-import queue.
  status: "uploading" | "processing" | "received" | "indexed" | "queued" | "no-content" | "failed" | "error";
  message?: string;
  // WP-C5.1 (C5.1-α) + WP-UX1 (UX1-γ): set when the upload response carried
  // a compartment_cue — assigned (C5.1) or inherited (UX1-γ, entitled
  // branch). No resulting tag, OR a tag this actor isn't entitled to see
  // (UX1-γ non-entitled branch — deliberately UNDECORATED, not a separate
  // "restricted" signal: that would itself be a filename-probe oracle) ->
  // no key -> no cue rendered, byte-identical either way (D4/D8).
  cue?: UploadCueData;
  // Events-feed watermark captured at upload time: only events newer than
  // this resolve THIS attempt, so a re-upload never reads a previous run's
  // terminal event (the determinism half of finding #7).
  sinceId?: number;
  lastEventId?: number;
  // UI-03: this upload replaced a document of the same name that the
  // uploader could already see and chose to replace (never inferred).
  replaced?: boolean;
  // Face import: followed per photo via GET /api/faces/jobs (faceJobStatus.ts),
  // never via the document events feed.
  face?: boolean;
  jobId?: string;
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// WP-AC4a: the register's label editor saves only when the set changed.
function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

// The locked UX1-β wording (standing finding #1's prescription, verbatim).
// Register table columns: eight data columns + one Actions column. The
// Govern / Compartment editors open as a full-width row beneath a document.
const REGISTER_COLUMNS = 9;

const NO_CONTENT_WORDING =
  "No extractable text — this document won't be searchable.";

// DOC-24: the honest end of an upload row for a user without source.view.
const RECEIVED_NO_TRACKING =
  "Received. Your permissions don't include following its processing; ask a colleague with Documents access if you need to know it finished.";

// WP-AC2 (δ): the replace refusals, as plain sentences. The 404 is the
// server's uniform "not found" — hidden and missing read the same (D4).
const REPLACE_NOT_FOUND =
  "The document to replace wasn't found, so nothing was replaced.";
const REPLACE_HELD =
  "That document is under legal hold, so it can't be replaced.";
const REPLACE_WRONG_TYPE =
  "A replacement must be the same file type as the document it replaces.";

// WP-AC2 (δ): one staged file whose display name matches documents the
// uploader can see. `target` is the identity chosen to replace ("" = not
// chosen yet), `level` the classification a replacement is sent at (ε:
// defaults to the target's current level).
type ReplaceTarget = { identity: string; level: string };

type ReplaceChoice = {
  file: string;
  matches: RegisterLookupMatch[];
  target: string;
  level: string;
};

export function IngestPanel() {
  const w = useTerms();
  // Narrow windows: register rows stack with their column labels (kuloko-responsive.css).
  const registerRef = useStackedTable();
  const { hasPerm, me, refresh } = useAuth();
  const [events, setEvents] = useState<IngestionEvent[]>([]);
  const [showAllEvents, setShowAllEvents] = useState(false);
  const [uploads, setUploads] = useState<UploadState[]>([]);
  // Windows app only (see workstationPrep.ts): preparing on this workstation
  // is the default there, because that is what the app is for. In the
  // browser `workstationPrep` is null and this stays "direct" — unchanged.
  const [uploadMode, setUploadMode] = useState<"prep" | "direct">(
    workstationPrep ? "prep" : "direct"
  );
  const [importFaces, setImportFaces] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [faceQueue, setFaceQueue] = useState<{
    pending: number;
    processing: string | null;
    failed: number;
    recent_failures: { filename: string; detail: string }[];
  } | null>(null);
  const [signIn, setSignIn] = useState<{
    username: string;
    password: string;
    code: string;
    challenge: string;
    error: string;
    busy: boolean;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // WP-OR1: where each file chosen in the Windows app lives (its dialog
  // records the path); in a browser, a location the uploader may type.
  const pickedLocations = useRef(new WeakMap<File, { location: string; kind: LocationKind }>());
  const [typedLocation, setTypedLocation] = useState("");
  const faceCancelRef = useRef(false);
  const signInResolve = useRef<(() => void) | null>(null);
  const usernameRef = useRef("");
  usernameRef.current = me?.username ?? "";

  const canUpload = hasPerm("source.upload");
  const canView = hasPerm("source.view");
  // DOC-03 / DOC-07: Retry re-sends the stored original (server re-checks
  // the slug, the document's visibility, and every upload rule).
  const canReindex = hasPerm("source.upload.reindex");

  // UB-3: the register is fetched from durable state via GET /api/documents
  // (clearance-filtered server-side) — NOT derived from the event feed,
  // whose 50-row window made older documents unfindable.
  const [registerRows, setRegisterRows] = useState<RegisterRow[]>([]);
  // WP-AC2: the name people know for an identity in the register (notices
  // and dialogs name documents this way; URLs keep the identity).
  const shownName = (identity: string): string => {
    const row = registerRows.find((r) => r.name === identity);
    return row ? rowDisplayName(row) : identity;
  };
  const [registerTotal, setRegisterTotal] = useState(0);
  // DOC-19: a failed load is said, not shown as an empty register.
  const [registerError, setRegisterError] = useState(false);
  const [registerLoaded, setRegisterLoaded] = useState(false);
  const [registerQ, setRegisterQ] = useState("");
  // DOC-30: the search box is debounced — each request scrolls every
  // allowed Qdrant collection, so it must not run per keystroke.
  const [debouncedQ, setDebouncedQ] = useState("");
  const [registerCls, setRegisterCls] = useState("");
  // Phase A / D5: the review queue is THIS register filtered server-side —
  // no separate mechanism, no scheduler; scores are computed on read.
  const [registerFresh, setRegisterFresh] = useState("");
  // WP-UX1 (UX1-ζ): status filter — a parameter on the SAME endpoint (never
  // a second query path), so it inherits clearance + compartment filtering
  // for free. Its point is making no-content documents discoverable.
  const [registerStatus, setRegisterStatus] = useState("");
  const [registerOwner, setRegisterOwner] = useState("");
  // DOC-12: department and tag filters (choices from the API's facets).
  const [registerDept, setRegisterDept] = useState("");
  const [registerTag, setRegisterTag] = useState("");
  const [facets, setFacets] = useState<RegisterFacets>({ owners: [], departments: [], tags: [] });
  // DOC-15: column sort and "Load more". UI-01: the page size is chosen.
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" } | null>(null);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [shown, setShown] = useState<number>(DEFAULT_PAGE_SIZE);
  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(PAGE_SIZE_KEY));
      if ((PAGE_SIZES as readonly number[]).includes(saved)) setPageSize(saved);
    } catch {
      // No storage: the default applies.
    }
  }, []);
  function choosePageSize(size: number) {
    setPageSize(size);
    try {
      window.localStorage.setItem(PAGE_SIZE_KEY, String(size));
    } catch {
      // Not remembered; still applied now.
    }
  }
  // UI-01: the pipeline events sit below the register; a jump there and back.
  const pageTopRef = useRef<HTMLElement | null>(null);
  const eventsRef = useRef<HTMLElement | null>(null);
  // DOC-29: the viewer's own clearance, from the register response.
  const [clearanceCode, setClearanceCode] = useState<string | null>(null);
  const [freshCounts, setFreshCounts] =
    useState<{ red: number; amber: number; green: number } | null>(null);
  // SYS-05: the dashboard's Freshness tile deep-links here (?freshness=red).
  useEffect(() => {
    const fromUrl = initialQueryParam("freshness", ["needs-review", "red", "amber", "green"]);
    if (fromUrl) setRegisterFresh(fromUrl);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(registerQ.trim()), 300);
    return () => window.clearTimeout(t);
  }, [registerQ]);

  // A filter, sort or page-size change starts from the first page again.
  useEffect(() => {
    setShown(pageSize);
  }, [debouncedQ, registerCls, registerFresh, registerStatus, registerOwner, registerDept, registerTag, sort, pageSize]);

  const loadRegister = useCallback(async () => {
    if (!canView) return;
    try {
      const params = new URLSearchParams();
      if (debouncedQ) params.set("q", debouncedQ);
      if (registerCls) params.set("classification", registerCls);
      if (registerFresh) params.set("freshness", registerFresh);
      // DOC-09: "held" is offered in the status filter but is its own
      // parameter on the same endpoint.
      if (registerStatus === "held") params.set("held", "true");
      else if (registerStatus) params.set("status", registerStatus);
      if (registerOwner) params.set("owner", registerOwner);
      if (registerDept) params.set("department", registerDept);
      if (registerTag) params.set("tag", registerTag);
      if (sort) {
        params.set("sort", sort.key);
        params.set("dir", sort.dir);
      }
      type Page = {
        documents: RegisterRow[];
        total: number;
        freshness_counts?: { red: number; amber: number; green: number };
        facets?: RegisterFacets;
        clearance?: { code: string; rank: number };
      };
      // DOC-15: the API serves up to API_MAX rows per request; past that,
      // the next request starts where the last one ended.
      let rows: RegisterRow[] = [];
      let data: Page | null = null;
      for (let offset = 0; offset < shown; offset += API_MAX) {
        params.set("offset", String(offset));
        params.set("limit", String(Math.min(API_MAX, shown - offset)));
        const page: Page = await cp<Page>(`/api/documents?${params.toString()}`);
        data = data ?? page;
        rows = rows.concat(page.documents);
        if (offset + page.documents.length >= page.total) break;
      }
      if (!data) return;
      setRegisterRows(rows);
      setRegisterTotal(data.total);
      setFreshCounts(data.freshness_counts ?? null);
      if (data.facets) setFacets(data.facets);
      if (data.clearance) setClearanceCode(data.clearance.code);
      setRegisterError(false);
      setRegisterLoaded(true);
    } catch {
      setRegisterError(true);
    }
  }, [canView, debouncedQ, registerCls, registerFresh, registerStatus, registerOwner, registerDept, registerTag, sort, shown]);

  // DOC-30: the background poll skips while the tab is hidden or an editor
  // or dialog is open (a re-render under an open editor helps no one).
  const pollPausedRef = useRef(false);
  const pollRegister = useCallback(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (pollPausedRef.current) return;
    loadRegister();
  }, [loadRegister]);

  useEffect(() => {
    loadRegister();
    const timer = window.setInterval(pollRegister, 15_000);
    return () => window.clearInterval(timer);
  }, [loadRegister, pollRegister]);
  // WP1a-5: purge is convenience here — the server re-checks the slug AND
  // the caller's clearance (no-oracle) and audits every attempt.
  const canPurge = hasPerm("documents.purge");
  const [purging, setPurging] = useState<string | null>(null);
  const [purgeNotice, setPurgeNotice] = useState<string | null>(null);

  // WP-C6 (C6-delta/epsilon): legal hold apply/release. documents.legalhold
  // is a records-officer function, orthogonal to documents.purge — the
  // server enforces this convenience button too (a purge-only holder gets
  // 403 on release, so release-then-purge can never be one action).
  const canLegalHold = hasPerm("documents.legalhold");
  const [holdBusy, setHoldBusy] = useState<string | null>(null);
  const [holdNotice, setHoldNotice] = useState<string | null>(null);
  // DOC-09: apply and release go through an in-app dialog (was
  // window.prompt / window.confirm). Apply needs a reason; release asks
  // for one (optional — the API accepts it and records it in history).
  const [holdDialog, setHoldDialog] = useState<{ name: string; mode: "apply" | "release" } | null>(null);
  const [holdReason, setHoldReason] = useState("");
  const [holdReasonError, setHoldReasonError] = useState(false);
  // Bumped after an action so an open detail panel re-reads.
  const [detailsReload, setDetailsReload] = useState(0);

  function openHoldDialog(name: string, mode: "apply" | "release") {
    setHoldReason("");
    setHoldReasonError(false);
    setHoldDialog({ name, mode });
  }

  async function confirmHoldDialog() {
    if (!holdDialog) return;
    const { name, mode } = holdDialog;
    const reason = holdReason.trim();
    if (mode === "apply" && !reason) {
      setHoldReasonError(true);
      return;
    }
    setHoldBusy(name);
    setHoldNotice(null);
    try {
      if (mode === "apply") {
        await applyDocumentHold(name, reason);
        setHoldNotice(`"${shownName(name)}" is now under legal hold. Audited.`);
      } else {
        await releaseDocumentHold(name, reason || undefined);
        setHoldNotice(`Hold released for "${shownName(name)}". Audited.`);
      }
      setHoldDialog(null);
      setDetailsReload((n) => n + 1);
      loadRegister();
    } catch (err) {
      setHoldDialog(null);
      setHoldNotice(
        err instanceof ApiError
          ? `${mode === "apply" ? "Hold" : "Release"} refused: ${formatApiDetail(err.detail, err.message)}`
          : mode === "apply"
            ? `Could not apply hold to "${shownName(name)}".`
            : `Could not release the hold on "${shownName(name)}".`
      );
    } finally {
      setHoldBusy(null);
    }
  }

  // DOC-03: Retry — re-send the stored original through the upload path.
  // The row then follows the same events feed an upload row does.
  const [reindexBusy, setReindexBusy] = useState<string | null>(null);
  const [reindexNotice, setReindexNotice] = useState<string | null>(null);

  async function reindexDocument(name: string) {
    setReindexBusy(name);
    setReindexNotice(null);
    try {
      const sinceId = canView ? await latestEventId(name) : 0;
      await cp(`/api/documents/${encodeURIComponent(name)}/reingest`, { method: "POST" });
      setReindexNotice(`"${shownName(name)}" was sent for processing again. Audited.`);
      setUploads((prev) => [
        { name: shownName(name), docName: name,
          status: canView ? "processing" : "received", sinceId,
          message: canView ? undefined : RECEIVED_NO_TRACKING },
        ...prev
      ]);
      window.setTimeout(loadEvents, 2000);
      window.setTimeout(resolvePendingUploads, 2500);
      setDetailsReload((n) => n + 1);
      loadRegister();
    } catch (err) {
      setReindexNotice(
        err instanceof ApiError
          ? `Retry refused: ${formatApiDetail(err.detail, err.message)}`
          : `Could not retry "${shownName(name)}".`
      );
    } finally {
      setReindexBusy(null);
    }
  }

  async function purgeDocument(name: string) {
    if (!window.confirm(
      `Purge "${shownName(name)}"?\n\nThis removes its search vectors from every collection and retires the document. The action is audited. Files are retained in the operator purge area.`
    )) return;
    setPurging(name);
    setPurgeNotice(null);
    try {
      const res = await cp<{ vectors_removed: number; names_covered: number }>(
        `/api/documents/${encodeURIComponent(name)}/purge`,
        { method: "POST", body: JSON.stringify({ confirm: true }) }
      );
      setPurgeNotice(
        `Purged "${shownName(name)}" — ${res.vectors_removed} vectors across ${res.names_covered} file(s). Audited.`
      );
      loadEvents();
      loadRegister();
    } catch (err) {
      setPurgeNotice(
        err instanceof ApiError
          ? `Purge refused: ${String(err.detail ?? err.message)}`
          : `Purge failed for "${shownName(name)}".`
      );
    } finally {
      setPurging(null);
    }
  }

  // Phase A / WPA-2 — governance editor. Server enforces documents.govern +
  // clearance (no-oracle 404); this panel is convenience only. Owner picker
  // uses the minimal owner-candidates endpoint (documents.govern-gated) and
  // renders identities via the UB-1 formatIdentity convention.
  const canGovern = hasPerm("documents.govern");
  const [ownerCandidates, setOwnerCandidates] = useState<GovernanceOwner[]>([]);
  const [govOpen, setGovOpen] = useState<string | null>(null);
  const [govBusy, setGovBusy] = useState(false);
  const [govNotice, setGovNotice] = useState<string | null>(null);
  // DOC-22: review_date records a review that happened on an earlier day.
  type GovForm = {
    owner_user_id: string; department: string; source_system: string;
    tags: string; review_interval_days: string; expiry_date: string;
    review_date: string;
  };
  const [govForm, setGovForm] = useState<GovForm>({
    owner_user_id: "", department: "", source_system: "",
    tags: "", review_interval_days: "", expiry_date: "", review_date: "",
  });
  const [govSavedReviewDate, setGovSavedReviewDate] = useState("");

  // DOC-21: the expiry hint says what the appliance will actually do. The
  // policy is readable only with policies.manage; everyone else gets the
  // conditional sentence.
  const [excludeExpired, setExcludeExpired] = useState<boolean | null>(null);
  const canReadPolicies = hasPerm("policies.manage");
  useEffect(() => {
    if (!canReadPolicies) return;
    cp<{ policies: Array<{ key: string; value: unknown }> }>("/api/admin/policies")
      .then((d) => {
        const p = d.policies.find((x) => x.key === "retrieval.exclude_expired");
        setExcludeExpired(p ? p.value === true : null);
      })
      .catch(() => setExcludeExpired(null));
  }, [canReadPolicies]);
  const expiryHint =
    excludeExpired === true
      ? "After this date the document shows Red, and (the appliance excludes expired documents) it stops being used in answers."
      : excludeExpired === false
        ? "After this date the document shows Red. It is still used in answers (the appliance does not exclude expired documents)."
        : "After this date the document shows Red. If the appliance policy to exclude expired documents is on, it also stops being used in answers.";

  useEffect(() => {
    if (!canGovern) return;
    cp<{ users: GovernanceOwner[] }>("/api/documents/governance/owner-candidates")
      .then((data) => setOwnerCandidates(data.users))
      .catch(() => setOwnerCandidates([]));
  }, [canGovern]);

  function openGovernance(doc: RegisterRow) {
    const g = doc.governance;
    setGovForm({
      owner_user_id: g?.owner?.id ?? "",
      department: g?.department ?? "",
      source_system: g?.source_system ?? "",
      tags: (g?.tags ?? []).join(", "),
      review_interval_days: g?.review_interval_days != null ? String(g.review_interval_days) : "",
      expiry_date: g?.expiry_date ?? "",
      review_date: g?.review_date ?? "",
    });
    setGovSavedReviewDate(g?.review_date ?? "");
    setGovNotice(null);
    setGovOpen(doc.name);
  }

  async function saveGovernance(name: string) {
    setGovBusy(true);
    setGovNotice(null);
    // Explicit nulls clear a field; the server audits old->new per field.
    const body: Record<string, unknown> = {
      owner_user_id: govForm.owner_user_id || null,
      department: govForm.department.trim() || null,
      source_system: govForm.source_system.trim() || null,
      tags: govForm.tags.split(",").map((t) => t.trim()).filter(Boolean),
      review_interval_days: govForm.review_interval_days.trim()
        ? Number(govForm.review_interval_days) : null,
      expiry_date: govForm.expiry_date || null,
    };
    // DOC-22: only sent when changed, so an untouched form never re-stamps
    // (or clears) the review date.
    if (govForm.review_date !== govSavedReviewDate) {
      body.review_date = govForm.review_date || null;
    }
    try {
      await cp(`/api/documents/${encodeURIComponent(name)}/governance`, {
        method: "PATCH", body: JSON.stringify(body),
      });
      setGovNotice(`Governance saved for "${shownName(name)}". Audited.`);
      setGovOpen(null);
      loadRegister();
    } catch (err) {
      setGovNotice(
        err instanceof ApiError
          ? `Save refused: ${formatApiDetail(err.detail, err.message)}`
          : `Save failed for "${shownName(name)}".`
      );
    } finally {
      setGovBusy(false);
    }
  }

  async function markReviewed(name: string) {
    setGovBusy(true);
    setGovNotice(null);
    try {
      await cp(`/api/documents/${encodeURIComponent(name)}/reviewed`, { method: "POST" });
      setGovNotice(`Marked "${shownName(name)}" reviewed today. Audited.`);
      setGovForm((f) => ({ ...f, review_date: todayIso() }));
      setGovSavedReviewDate(todayIso());
      loadRegister();
    } catch (err) {
      setGovNotice(
        err instanceof ApiError
          ? `Refused: ${formatApiDetail(err.detail, err.message)}`
          : `Mark-reviewed failed for "${shownName(name)}".`
      );
    } finally {
      setGovBusy(false);
    }
  }

  // WP-C2 — compartment tagging. The server is authoritative for BOTH rules:
  // C2-alpha (documents.compartment required to assign, 403 otherwise) and
  // C2-beta (the list contains ONLY compartments this actor may assign —
  // their memberships, or all active for compartments.manage holders). This
  // panel renders exactly what /api/compartments returns and nothing else,
  // so no compartment name the actor isn't entitled to can ever appear.
  const canCompartment = hasPerm("documents.compartment");
  const [compartments, setCompartments] = useState<Compartment[]>([]);
  // WP-AC4a: a document carries zero or more labels. The upload picker and
  // the register editor both hold a SET of label ids; [] on upload is "No
  // compartment change" (D8), [] in the editor clears.
  const [uploadLabels, setUploadLabels] = useState<string[]>([]);
  // WP-AC5b: the restricted case this batch goes into ("" = Not restricted).
  const [uploadCase, setUploadCase] = useState<string>("");
  const [compOpen, setCompOpen] = useState<string | null>(null);
  const [compCurrent, setCompCurrent] = useState<Compartment[]>([]);
  const [compSelect, setCompSelect] = useState<string[]>([]);
  const [compBusy, setCompBusy] = useState(false);
  const [compNotice, setCompNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!canCompartment) return;
    getCompartments()
      .then((data) => setCompartments(data.compartments))
      .catch(() => setCompartments([]));
  }, [canCompartment]);

  // WP-AC4b (§4 step 13): "Upload as…". Each of the uploader's roles may
  // carry default labels, which pre-select the picker. The server lists only
  // defaults this uploader may assign, and the picker still offers only
  // GET /api/compartments' list, so a default never adds an option. With
  // two or more profiles the uploader picks one; the last one used is
  // remembered on this browser.
  const [uploadProfiles, setUploadProfiles] = useState<UploadProfile[]>([]);
  const [uploadAs, setUploadAs] = useState<string>("");
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const profileAppliedRef = useRef(false);

  useEffect(() => {
    if (!canUpload || !canCompartment) return;
    let live = true;
    Promise.resolve()
      .then(() => cp<{ profiles?: UploadProfile[] }>("/api/upload-profiles"))
      .then((data) => {
        if (!live) return;
        setUploadProfiles(Array.isArray(data?.profiles) ? data.profiles : []);
        setProfilesLoaded(true);
      })
      .catch(() => {
        if (live) setProfilesLoaded(true);
      });
    return () => { live = false; };
  }, [canUpload, canCompartment]);

  const applyUploadProfile = useCallback(
    (groupId: string) => {
      const profile = uploadProfiles.find((p) => p.group_id === groupId);
      const offered = new Set(compartments.map((c) => c.id));
      setUploadLabels(
        (profile?.default_labels ?? []).map((l) => l.id).filter((id) => offered.has(id))
      );
    },
    [uploadProfiles, compartments]
  );

  // Once both lists are in: choose the remembered profile (or the first) and
  // pre-select its labels. Runs once, so it never overwrites a choice.
  useEffect(() => {
    if (profileAppliedRef.current || !profilesLoaded || compartments.length === 0) return;
    if (uploadProfiles.length === 0) return;
    profileAppliedRef.current = true;
    let remembered = "";
    try {
      remembered = window.localStorage.getItem(UPLOAD_AS_KEY) ?? "";
    } catch {
      // No storage: the first profile applies.
    }
    const start = uploadProfiles.some((p) => p.group_id === remembered)
      ? remembered
      : uploadProfiles[0].group_id;
    setUploadAs(start);
    applyUploadProfile(start);
  }, [profilesLoaded, uploadProfiles, compartments, applyUploadProfile]);

  function chooseUploadAs(groupId: string) {
    setUploadAs(groupId);
    applyUploadProfile(groupId);
    try {
      window.localStorage.setItem(UPLOAD_AS_KEY, groupId);
    } catch {
      // Not remembered; still applied now.
    }
  }

  async function openCompartment(name: string) {
    setCompNotice(null);
    setCompCurrent([]);
    setCompSelect([]);
    setCompOpen(name);
    try {
      const data = await cp<{ labels?: Compartment[] }>(
        `/api/documents/${encodeURIComponent(name)}/labels`);
      const current = Array.isArray(data.labels) ? data.labels : [];
      setCompCurrent(current);
      setCompSelect(current.map((c) => c.id));
    } catch (err) {
      // No-oracle 404s (hidden tag, above clearance) close the editor with
      // the server's refusal verbatim — indistinguishable from not-exists.
      setCompOpen(null);
      setCompNotice(
        err instanceof ApiError
          ? `Refused: ${String(err.detail ?? err.message)}`
          : `Could not load topics for "${shownName(name)}".`
      );
    }
  }

  async function saveCompartment(name: string) {
    setCompBusy(true);
    setCompNotice(null);
    try {
      // WP-AC4a: PUT the WHOLE set; [] clears every label.
      await cp(`/api/documents/${encodeURIComponent(name)}/labels`, {
        method: "PUT",
        body: JSON.stringify({ label_ids: compSelect }),
      });
      setCompNotice(
        compSelect.length > 0
          ? `Labels saved for "${shownName(name)}". Audited.`
          : `Labels cleared for "${shownName(name)}". Audited.`
      );
      setCompOpen(null);
      loadRegister();
    } catch (err) {
      setCompNotice(
        err instanceof ApiError
          ? `Refused: ${String(err.detail ?? err.message)}`
          : `Save failed for "${shownName(name)}".`
      );
    } finally {
      setCompBusy(false);
    }
  }

  // WP1a-1: mandatory classification on every upload. Defaults to the
  // uploader's own clearance ceiling (decisions brief D3); levels above the
  // ceiling — and below it without classification.downgrade — are disabled
  // here for clarity and REFUSED server-side regardless.
  // WP-AC3a (Q-25): "above the ceiling" is now "not in the held set", and
  // the default is the most sensitive held level (`default_code`).
  const [ladder, setLadder] = useState<ClassificationsResponse | null>(null);
  const [classification, setClassification] = useState<string>("");

  useEffect(() => {
    // the upload select needs the ceiling; the register's classification
    // filter needs the rung list even for view-only users
    if (!canUpload && !canView) return;
    getClassifications()
      .then((data) => {
        setLadder(data);
        // WP-AC3a (Q-25): default = the most sensitive HELD level.
        if (canUpload) setClassification(data.default_code);
      })
      .catch(() => {
        if (canUpload) setError(`could not load ${w.sensLevels}`);
      });
  }, [canUpload, canView]);

  const loadEvents = useCallback(async () => {
    if (!canView) return;
    try {
      const data = await cp<{ events: IngestionEvent[] }>("/api/ingestion/events?limit=50");
      setEvents(data.events);
    } catch {
      // Non-fatal; the table just stays empty.
    }
  }, [canView]);

  useEffect(() => {
    loadEvents();
    const timer = window.setInterval(loadEvents, 10_000);
    return () => window.clearInterval(timer);
  }, [loadEvents]);

  // WP-UX1 (UX1-α): terminal-state resolution for pending upload rows,
  // consuming the SAME compartment-filtered events feed the panel already
  // polls (per-name via its existing display_name parameter — never a new
  // surface). Follow retries after failed attempts, rejecting events older
  // than the upload watermark or an already-applied response.
  const uploadsRef = useRef<UploadState[]>([]);
  useEffect(() => {
    uploadsRef.current = uploads;
  }, [uploads]);

  // Latest event seq for a document IDENTITY (0 when none) — the watermark.
  // seq is per document (AC1-η), so it is only ever compared within one.
  const latestEventId = useCallback(async (name: string): Promise<number> => {
    // DOC-24: without source.view the feed answers 403; don't ask.
    if (!canView) return 0;
    try {
      const data = await cp<{ events: IngestionEvent[] }>(
        `/api/ingestion/events?display_name=${encodeURIComponent(name)}&limit=1`);
      return data.events[0]?.seq ?? 0;
    } catch {
      return 0;
    }
  }, [canView]);

  const resolvePendingUploads = useCallback(async () => {
    if (!canView) return;
    const pending = uploadsRef.current.filter(
      (u) => !u.face && (u.status === "processing" || u.status === "failed")
    );
    for (const u of pending) {
      try {
        // WP-AC2 (A-16): follow the identity, never the local file name.
        const data = await cp<{ events: IngestionEvent[] }>(
          `/api/ingestion/events?display_name=${encodeURIComponent(u.docName ?? u.name)}&limit=50`);
        const resolved = resolveUploadStatus(
          data.events, u.sinceId ?? 0, u.lastEventId
        );
        if (!resolved) continue;
        // DOC-03: a failed attempt says why, from the event's own detail.
        const failedEvent = resolved.status === "failed"
          ? data.events.find((e) => e.seq === resolved.lastEventId)
          : undefined;
        const message = resolved.status === "no-content"
          ? NO_CONTENT_WORDING
          : failedEvent
            ? `Ingestion failed — ${failureReason(eventFailureKind(failedEvent))}`
            : resolved.message;
        setUploads((prev) =>
          prev.map((p) =>
            p.name === u.name && p.docName === u.docName && p.sinceId === u.sinceId &&
            (p.status === "processing" || p.status === "failed") &&
            resolved.lastEventId > (p.lastEventId ?? p.sinceId ?? 0)
              ? { ...p, ...resolved, message }
              : p
          )
        );
      } catch {
        // Non-fatal: retain the last known state until a poll succeeds.
      }
    }
  }, [canView]);

  useEffect(() => {
    const timer = window.setInterval(resolvePendingUploads, 5_000);
    return () => window.clearInterval(timer);
  }, [resolvePendingUploads]);

  // Face import: follow every photo from "waiting" to its outcome, by the job
  // id the appliance returned for it. Only the caller's own jobs are ever
  // described; an "unknown" answer leaves the row as it is (faceJobStatus.ts).
  const resolveFaceJobs = useCallback(async () => {
    const ids = uploadsRef.current
      .filter((u) => u.face && u.jobId && (u.status === "queued" || u.status === "processing"))
      .map((u) => u.jobId as string);
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      try {
        const data = await cp<{ jobs: Record<string, FaceJob> }>(
          `/api/faces/jobs?ids=${chunk.map(encodeURIComponent).join(",")}`);
        setUploads((prev) =>
          prev.map((u) => {
            if (!u.face || !u.jobId || !chunk.includes(u.jobId)) return u;
            const next = faceRowFromJob(data.jobs?.[u.jobId]);
            return next && (next.status !== u.status || next.message !== u.message)
              ? { ...u, ...next }
              : u;
          })
        );
      } catch {
        // Non-fatal: keep the last known state until a poll succeeds.
      }
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(resolveFaceJobs, 3_000);
    return () => window.clearInterval(timer);
  }, [resolveFaceJobs]);

  // The face batch's notification finishes when its LAST photo does, with
  // the same counts the rows show.
  useEffect(() => {
    const batch = batchRef.current;
    if (!batch || !batch.faces || !batch.copyDone) return;
    const rows = batch.names
      .map((name) => uploads.find((u) => u.face && u.name === name))
      .filter((u): u is UploadState => Boolean(u));
    const statuses = rows.map((u) => u.status);
    if (statuses.some(isFaceInFlight)) {
      const settled = statuses.filter((s) => !isFaceInFlight(s)).length;
      updateNotification(batch.id, {
        tone: "progress",
        detail: faceBatchSummary(statuses),
        progress: { done: settled, total: rows.length }
      });
      return;
    }
    const indexed = statuses.filter((s) => s === "indexed").length;
    const notIndexed = statuses.filter((s) => s === "failed" || s === "error").length;
    updateNotification(batch.id, {
      tone: notIndexed > 0 ? "error" : indexed < rows.length ? "warning" : "success",
      title: `Mugshot upload finished: ${rows.length} photo${rows.length === 1 ? "" : "s"}`,
      detail: faceBatchSummary(statuses),
      progress: undefined
    });
    batchRef.current = null;
  }, [uploads]);

  // Mirrors the server's MEASURED allowlist (gateway is authoritative and
  // re-checks content, not just extension — this is instant feedback only).
  // Video types match gateway.VIDEO_EXTENSIONS when KULOKO_VIDEO_INGEST_ENABLED
  // is on; if video is off the API still rejects. Do not omit them here or the
  // web UI blocks MP4 while Prep can still submit the same file for appliance
  // processing (inconsistent).
  const SUPPORTED_EXTENSIONS = [
    ".pdf", ".docx", ".pptx", ".xlsx", ".txt", ".md", ".html", ".htm", ".py",
    ".png", ".jpg", ".jpeg",
    ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ];
  const SUPPORTED_LABEL =
    "PDF, DOCX, PPTX, XLSX, TXT, MD, HTML, PY, PNG, JPEG, MP4, MOV, AVI, MKV, WEBM";
  const FACE_IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"];
  const FACE_IMAGE_LABEL = "PNG, JPEG, WebP, GIF, BMP";

  // Phase A / WPA-2 — OPTIONAL governance capture at upload (locked D1):
  // everything blank by default, nothing fabricated. Owner is a username
  // typed by the uploader (resolved server-side; unknown -> ignored AND
  // audited, never guessed). "Mark as reviewed now" is an explicit human
  // claim — unchecked by default so there is no fake Green.
  const [govUpload, setGovUpload] = useState({
    owner: "", department: "", tags: "", expiry_date: "",
    review_interval_days: "", reviewed: false,
  });
  const [govUploadOpen, setGovUploadOpen] = useState(false);

  // UI-04: the governance line of the review — what will be sent, in words.
  function governanceSummary(): string {
    const parts: string[] = [];
    const owner = govUpload.owner.trim();
    if (owner) {
      const picked = canGovern ? ownerCandidates.find((o) => o.id === owner) : undefined;
      parts.push(`Owner ${picked ? formatIdentity(picked.display_name, picked.username) : owner}`);
    }
    if (govUpload.department.trim()) parts.push(`Department ${govUpload.department.trim()}`);
    if (govUpload.tags.trim()) parts.push(`Tags ${govUpload.tags.trim()}`);
    if (govUpload.review_interval_days.trim())
      parts.push(`Review every ${govUpload.review_interval_days.trim()} days`);
    if (govUpload.expiry_date) parts.push(`Expires ${govUpload.expiry_date}`);
    if (govUpload.reviewed) parts.push("Marked reviewed now");
    return parts.length > 0
      ? parts.join(" · ")
      : "None — the document starts unreviewed (Amber).";
  }

  // The notification area's view of a direct-upload batch: one entry per
  // batch, advanced as rows reach their terminal states. Says only what the
  // rows above already say — never the compartment cue (register item 1);
  // "no extractable text" is a warning, never a failure (register item 6).
  // copyDone: a face batch has finished copying; from then on its notification
  // follows the rows to the end (the face-batch effect above).
  const batchRef = useRef<{ id: string; names: string[]; faces?: boolean; copyDone?: boolean } | null>(null);

  useEffect(() => {
    const batch = batchRef.current;
    if (!batch || batch.faces) return;
    const latest = (name: string) => uploads.find((u) => u.name === name);
    const rows = batch.names.map(latest).filter((u): u is UploadState => Boolean(u));
    const terminal = rows.filter((u) =>
      ["received", "indexed", "no-content", "failed", "error"].includes(u.status)
    );
    const total = batch.names.length;
    if (terminal.length < total) {
      updateNotification(batch.id, {
        tone: "progress",
        title: total === 1 ? `Processing ${batch.names[0]}` : `Processing ${total} documents`,
        detail: `${terminal.length} of ${total} finished`,
        progress: { done: terminal.length, total }
      });
      return;
    }
    const n = (s: UploadState["status"]) => rows.filter((u) => u.status === s).length;
    const indexed = n("indexed");
    const empty = n("no-content");
    const notIngested = n("failed") + n("error");
    const received = n("received");
    if (total === 1) {
      const only = rows[0];
      updateNotification(batch.id, {
        tone:
          only.status === "indexed" ? "success"
          : only.status === "received" ? "info"
          : only.status === "no-content" ? "warning"
          : "error",
        title: only.name,
        detail:
          only.status === "no-content"
            ? NO_CONTENT_WORDING
            : only.status === "failed"
              ? "Not ingested. See Documents for the pipeline events."
              : only.status === "received"
                ? "Received"
                : only.message ?? (only.status === "indexed" ? "Indexed" : "Not ingested"),
        progress: undefined
      });
    } else {
      updateNotification(batch.id, {
        tone: notIngested > 0 ? "error" : empty > 0 ? "warning" : "success",
        title: `Upload finished: ${total} documents`,
        detail: [
          received > 0 ? `${received} received` : null,
          indexed > 0 ? `${indexed} indexed` : null,
          empty > 0 ? `${empty} with no extractable text` : null,
          notIngested > 0 ? `${notIngested} not ingested` : null
        ]
          .filter(Boolean)
          .join(" · "),
        progress: undefined
      });
    }
    // A failed attempt can still recover; update this notification on retry.
    if (!rows.some((u) => u.status === "failed")) batchRef.current = null;
  }, [uploads]);

  // Leaving the screen stops the polling that resolves rows, so an unfinished
  // batch says so honestly instead of sitting at "in progress" for ever.
  useEffect(
    () => () => {
      faceCancelRef.current = true;
      signInResolve.current?.();
      signInResolve.current = null;
      const batch = batchRef.current;
      if (!batch) return;
      if (batch.faces) {
        updateNotification(batch.id, {
          tone: "info",
          detail: "Photos already copied keep indexing on the appliance. Photos not yet copied from this page were not sent.",
          progress: undefined
        });
        batchRef.current = null;
        return;
      }
      if (!uploadsRef.current.some((u) =>
        batch.names.includes(u.name) && (u.status === "uploading" || u.status === "processing")
      )) return;
      updateNotification(batch.id, {
        tone: "info",
        detail: "Still processing on the appliance. Open Documents for the latest status.",
        progress: undefined
      });
      batchRef.current = null;
    },
    []
  );

  useEffect(() => {
    if (!canUpload) return;
    let stop = false;
    async function tick() {
      try {
        const data = await cp<{
          pending: number;
          processing: string | null;
          failed: number;
          recent_failures: { filename: string; detail: string }[];
        }>("/api/faces/queue");
        if (!stop) setFaceQueue(data);
      } catch {
        // A 401 while photos are still being copied is thrown, not a redirect.
      }
    }
    tick();
    const timer = window.setInterval(tick, 5000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [canUpload]);

  function waitForSignIn(): Promise<void> {
    return new Promise((resolve) => {
      signInResolve.current = resolve;
      setSignIn({
        username: usernameRef.current,
        password: "",
        code: "",
        challenge: "",
        error: "",
        busy: false
      });
    });
  }

  async function submitSignIn(event: FormEvent) {
    event.preventDefault();
    if (!signIn || signIn.busy) return;
    setSignIn({ ...signIn, busy: true, error: "" });
    const headers = { "Content-Type": "application/json", "X-Kuloko-CSRF": "1" };
    try {
      const response = await fetch(signIn.challenge ? "/api/auth/totp" : "/api/auth/login", {
        method: "POST",
        headers,
        credentials: "same-origin",
        body: JSON.stringify(
          signIn.challenge
            ? { challenge: signIn.challenge, code: signIn.code }
            : { username: signIn.username, password: signIn.password }
        )
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok && body?.status === "totp_required" && typeof body.challenge === "string") {
        setSignIn({
          ...signIn,
          challenge: body.challenge,
          password: "",
          code: "",
          busy: false,
          error: ""
        });
        return;
      }
      if (!response.ok) {
        const detail = typeof body?.detail === "string" ? body.detail : "sign in failed";
        setSignIn({ ...signIn, busy: false, error: detail });
        return;
      }
    } catch {
      setSignIn({ ...signIn, busy: false, error: "sign in failed" });
      return;
    }
    await refresh();
    const done = signInResolve.current;
    signInResolve.current = null;
    setSignIn(null);
    done?.();
  }

  // UI-04: choosing or dropping files STAGES them. Nothing is sent until the
  // uploader has seen the review (file, size, classification, compartment,
  // governance) and pressed Upload — classification cannot be changed after.
  const [staged, setStaged] = useState<File[]>([]);
  const [checkingExisting, setCheckingExisting] = useState(false);
  // UI-03 / WP-AC2 (δ): staged files whose display name matches documents
  // the uploader can already see — Replace it, or Keep both (the default).
  const [replaceDialog, setReplaceDialog] = useState<{ items: ReplaceChoice[] } | null>(null);

  /** WP-OR1: the Windows dialog, which records where each file lives. */
  async function chooseDesktopFiles() {
    if (!desktopOriginals) return;
    try {
      const picked = await desktopOriginals.pick({ photosOnly: importFaces });
      for (const p of picked) {
        pickedLocations.current.set(p.file, { location: p.location, kind: p.locationKind });
      }
      stageFiles(picked.map((p) => p.file));
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
  }

  function stageFiles(files: FileList | File[] | null) {
    // Copy BEFORE clearing the input: the input's FileList is live in
    // Chromium/WebView2, so `value = ""` empties the very list passed in and
    // "choose files" silently staged nothing (drag-drop was unaffected).
    const incoming = files ? Array.from(files) : [];
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (incoming.length === 0) return;
    const names = new Set(incoming.map((f) => f.name));
    setError(null);
    // Choosing a file again replaces its earlier pick rather than doubling it.
    setStaged((prev) => [...prev.filter((f) => !names.has(f.name)), ...incoming]);
  }

  function unstage(name: string) {
    setStaged((prev) => prev.filter((f) => f.name !== name));
  }

  /**
   * UI-03 / WP-AC2 (δ): which visible documents carry each of these display
   * names — asked of GET /api/prep/register-lookup, which answers only with
   * documents this uploader can already see (clearance and compartments are
   * applied server-side). A document they cannot see is simply not found,
   * exactly as if it did not exist (D4); without source.view nothing is
   * asked, as before (an upload without `replace` never touches an existing
   * document, so nothing can be replaced by accident).
   */
  async function existingVisibleMatches(names: string[]): Promise<ReplaceChoice[]> {
    if (!canView) return [];
    const found: ReplaceChoice[] = [];
    for (const name of Array.from(new Set(names))) {
      try {
        const res = await cp<{ matches?: RegisterLookupMatch[] }>(registerLookupPath(name));
        const matches = Array.isArray(res?.matches) ? res.matches : [];
        if (matches.length === 0) continue;
        // One match: it is the target. Several: the uploader picks (no
        // preselection — a mistaken replace destroys).
        const only = matches.length === 1 ? matches[0] : null;
        found.push({
          file: name,
          matches,
          target: only?.document ?? "",
          level: only?.level.code ?? ""
        });
      } catch {
        // A failed check is not a finding; the upload proceeds unwarned
        // (as a new document — nothing is replaced).
      }
    }
    return found;
  }

  function chooseReplaceTarget(file: string, identity: string) {
    setReplaceDialog((d) =>
      d
        ? {
            items: d.items.map((it) =>
              it.file === file
                ? {
                    ...it,
                    target: identity,
                    // ε: the level follows the chosen target's current level.
                    level: it.matches.find((m) => m.document === identity)?.level.code ?? it.level
                  }
                : it
            )
          }
        : d
    );
  }

  function chooseReplaceLevel(file: string, level: string) {
    setReplaceDialog((d) =>
      d ? { items: d.items.map((it) => (it.file === file ? { ...it, level } : it)) } : d
    );
  }

  async function reviewAndUpload() {
    if (staged.length === 0 || checkingExisting) return;
    if (!classification) {
      setError("classification levels not loaded yet — try again");
      return;
    }
    // Mugshots go to the mugshot records, not the register: nothing to replace.
    if (!importFaces && canView) {
      setCheckingExisting(true);
      const existing = await existingVisibleMatches(staged.map((f) => f.name));
      setCheckingExisting(false);
      if (existing.length > 0) {
        setReplaceDialog({ items: existing });
        return;
      }
    }
    await sendStaged(new Map());
  }

  /** Keep both: every file goes up as a new document (no `replace`). */
  function keepBoth() {
    void sendStaged(new Map());
  }

  /** Replace it: each matching file replaces the document chosen for it. */
  function replaceChosen() {
    if (!replaceDialog || replaceDialog.items.some((it) => !it.target)) return;
    void sendStaged(
      new Map(replaceDialog.items.map((it) => [it.file, { identity: it.target, level: it.level }]))
    );
  }

  async function sendStaged(targets: Map<string, ReplaceTarget>) {
    const files = staged;
    setReplaceDialog(null);
    setStaged([]);
    await uploadFiles(files, targets);
  }

  async function uploadFiles(files: File[], targets: Map<string, ReplaceTarget> = new Map()) {
    if (files.length === 0) return;
    if (!classification) {
      setError("classification levels not loaded yet — try again");
      return;
    }
    if (importFaces && uploadLabels.length > 1) {
      // WP-AC4a (decision 4): sending one of several chosen labels would
      // file the photos under fewer labels than the operator chose.
      setError("A mugshot upload takes one topic at most — choose one, or none.");
      return;
    }
    setError(null);
    const batchNames = files.map((f) => f.name);
    const batchId = notify({
      source: "upload",
      tone: "progress",
      title: importFaces
        ? (batchNames.length === 1
          ? `Copying ${batchNames[0]}`
          : `Copying ${batchNames.length} mugshots`)
        : (batchNames.length === 1
          ? `Uploading ${batchNames[0]}`
          : `Uploading ${batchNames.length} documents`),
      detail: `0 of ${batchNames.length} finished`,
      progress: { done: 0, total: batchNames.length },
      href: "/documents"
    });
    batchRef.current = { id: batchId, names: batchNames, faces: importFaces };
    let copied = 0;
    let notCopied = 0;
    if (importFaces) {
      faceCancelRef.current = false;
      holdPageOn401(true);
    }
    try {
    for (const file of files) {
      if (importFaces && faceCancelRef.current) return;
      const ext = (file.name.match(/\.[^.]+$/)?.[0] ?? "").toLowerCase();
      if (importFaces) {
        if (!FACE_IMAGE_EXTENSIONS.includes(ext)) {
          notCopied += 1;
          setUploads((prev) => [{
            name: file.name,
            face: true,
            status: "error",
            message: `Unsupported file type ${ext || "(none)"} — mugshot upload accepts ${FACE_IMAGE_LABEL}`
          }, ...prev]);
          continue;
        }
        setUploads((prev) => [
          { name: file.name, status: "uploading", face: true, message: FACE_COPYING },
          ...prev.filter((u) => !(u.face && u.name === file.name)),
        ]);
        let sent = false;
        while (!sent) {
          if (faceCancelRef.current) return;
          const form = new FormData();
          form.append("file", file, file.name);
          form.append("classification", classification);
          // WP-AC4a (decision 4): a face-import photo carries at most ONE
          // label (it has no Postgres row to hold more); the batch refuses a
          // multi-label choice before any photo is sent (see above).
          if (uploadLabels[0]) form.append("compartment", uploadLabels[0]);
          try {
            const res = await cp<{ queued?: boolean; job_id?: string }>(
              "/api/faces/ingest", { method: "POST", rawBody: form });
            copied += 1;
            setUploads((prev) =>
              prev.map((u) => (u.face && u.name === file.name
                ? { ...u, status: "queued", message: FACE_WAITING, jobId: res?.job_id }
                : u))
            );
            updateNotification(batchId, {
              tone: "progress",
              detail: `${copied} of ${batchNames.length} copied`,
              progress: { done: copied, total: batchNames.length }
            });
            sent = true;
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              updateNotification(batchId, {
                tone: "progress",
                detail: "Sign in on this page to keep copying. Photos already copied will still be indexed."
              });
              await waitForSignIn();
              if (faceCancelRef.current) return;
              continue;
            }
            notCopied += 1;
            const message =
              err instanceof ApiError && typeof err.detail === "string"
                ? err.detail
                : "mugshot upload failed";
            setUploads((prev) =>
              prev.map((u) => (u.face && u.name === file.name ? { ...u, status: "error", message } : u))
            );
            sent = true;
          }
        }
        continue;
      }
      if (!SUPPORTED_EXTENSIONS.includes(ext)) {
        setUploads((prev) => [{
          name: file.name,
          status: "error",
          message: ext === ".rtf"
            ? "RTF files aren't supported — please convert to PDF or DOCX and re-upload"
            : `Unsupported file type ${ext || "(none)"} — supported types are ${SUPPORTED_LABEL}`
        }, ...prev]);
        continue;
      }
      setUploads((prev) => [{ name: file.name, status: "uploading" }, ...prev]);
      // WP-AC2 (δ): the document this file replaces, if the uploader chose
      // one. Absent = a new document under a fresh identity.
      const target = targets.get(file.name);
      // UX1-α: capture the events watermark BEFORE the pipeline sees the
      // file, so only THIS attempt's events can resolve this row. A new
      // document's identity has no events yet (seq is per document), so its
      // watermark is 0; a replacement continues its target's sequence.
      const sinceId = target ? await latestEventId(target.identity) : 0;
      const form = new FormData();
      form.append("file", file, file.name);
      // WP-OR1: where the original lives — the Windows app's recorded path,
      // or what the uploader typed. Never required; the server checks it.
      const origin = pickedLocations.current.get(file);
      if (origin) {
        form.append("location", origin.location);
        form.append("location_kind", origin.kind);
      } else if (typedLocation.trim()) {
        form.append("location", typedLocation.trim());
        form.append("location_kind", "typed");
      }
      // ε: a replacement goes up at the level chosen in the dialog (default:
      // the target's current level); the server re-checks it either way.
      form.append("classification", target?.level || classification);
      if (target) form.append("replace", target.identity);
      // WP-C2 (D8): labels only when explicitly chosen — an unlabelled
      // upload sends no field and is byte-identical to before labels
      // existed. WP-AC4a: one `labels` field per chosen label id. The server
      // re-checks every id's assignability regardless of what this UI showed.
      for (const id of uploadLabels) form.append("labels", id);
      // WP-AC5b: only when a case was chosen; the server re-checks membership
      // and answers a case the uploader is not on as "case not found".
      if (uploadCase) form.append("case_handle", uploadCase);
      // Optional governance fields — only appended when provided (the
      // server treats absent and blank identically: no row, no defaults).
      // DOC-17: with documents.govern the owner is picked (an id); without
      // it, a typed username (resolved server-side, ignored if unknown).
      if (govUpload.owner.trim()) form.append("gov_owner", govUpload.owner.trim());
      if (govUpload.department.trim()) form.append("gov_department", govUpload.department.trim());
      if (govUpload.tags.trim()) form.append("gov_tags", govUpload.tags.trim());
      if (govUpload.expiry_date) form.append("gov_expiry_date", govUpload.expiry_date);
      if (govUpload.review_interval_days.trim())
        form.append("gov_review_interval_days", govUpload.review_interval_days.trim());
      if (govUpload.reviewed) form.append("gov_reviewed", "true");
      try {
        const res = await cp<{ filename?: string; compartment_cue?: UploadCueData }>(
          "/api/ingest/upload", { method: "POST", rawBody: form });
        // WP-AC2 (A-16): the response's `filename` is the identity the
        // appliance stored this upload under; the row follows it from here.
        const docName =
          typeof res?.filename === "string" && res.filename
            ? res.filename
            : target?.identity ?? file.name;
        // UX1-α: ok:true is a RECEIPT, not an outcome — the row goes to
        // "processing" and advances when the pipeline reaches a terminal
        // stage (resolvePendingUploads above).
        const cue = res?.compartment_cue;
        // UI-03: "X was replaced" — only when the uploader chose Replace it
        // for a document they could see.
        const wasReplaced = target ? true : undefined;
        setUploads((prev) =>
          prev.map((u) =>
            u.name === file.name && !u.face && u.status === "uploading"
              ? canView
                ? { ...u, docName, status: "processing", cue, sinceId, replaced: wasReplaced }
                : // DOC-24: no source.view, so no events to follow — end at
                  // the receipt instead of "processing" for ever.
                  { ...u, docName, status: "received", cue, message: RECEIVED_NO_TRACKING }
              : u
          )
        );
      } catch (err) {
        const message =
          target && err instanceof ApiError && err.status === 404
            ? REPLACE_NOT_FOUND
            : target && err instanceof ApiError && err.status === 409
              ? REPLACE_HELD
              : target && err instanceof ApiError && err.status === 422
                ? typeof err.detail === "string" && err.detail
                  ? err.detail
                  : REPLACE_WRONG_TYPE
                : err instanceof ApiError && err.status === 403
            ? typeof err.detail === "string" && err.detail.includes("classification")
              ? err.detail
              : "no source.upload permission"
            : err instanceof ApiError && err.status === 503
              ? "pipeline unavailable"
              : "upload failed";
        setUploads((prev) =>
          prev.map((u) =>
            u.name === file.name && !u.face && u.status === "uploading"
              ? { ...u, status: "error", message }
              : u
          )
        );
      }
    }
    } finally {
      if (importFaces) holdPageOn401(false);
      if (importFaces && batchRef.current?.faces && !faceCancelRef.current) {
        if (copied === 0) {
          updateNotification(batchId, {
            tone: "error",
            title: "Mugshot upload: nothing copied",
            detail: `${notCopied} not copied.`,
            progress: undefined
          });
          batchRef.current = null;
        } else {
          // Copying is done; the notification now follows each photo to its
          // outcome on the appliance (face-batch effect), and keeps going
          // there if this page closes.
          batchRef.current.copyDone = true;
          updateNotification(batchId, {
            tone: "progress",
            title: `Mugshot upload: ${batchNames.length} photo${batchNames.length === 1 ? "" : "s"}`,
            detail: "Copied. Finding faces on the appliance…",
          });
          void resolveFaceJobs();
        }
      }
    }
    // DOC-16: "I affirm this document is current" is a claim about THESE
    // files; it must not ride along onto the next upload.
    setGovUpload((g) => ({ ...g, reviewed: false }));
    window.setTimeout(loadEvents, 2000);
    window.setTimeout(resolvePendingUploads, 2500);
  }

  // DOC-08: which document's detail panel is open (one at a time).
  const [detailsOpen, setDetailsOpen] = useState<string | null>(null);

  // DOC-30: pause the register poll while an editor or a dialog is open.
  useEffect(() => {
    pollPausedRef.current =
      govOpen !== null || compOpen !== null || holdDialog !== null || replaceDialog !== null;
  }, [govOpen, compOpen, holdDialog, replaceDialog]);

  // DOC-29: the clearance's own label, from the ladder already loaded.
  const clearanceLabel = clearanceCode
    ? ladder?.classifications.find((r) => r.code === clearanceCode)?.display_label ?? null
    : null;

  // DOC-19: "No documents match" only when something is narrowing the list.
  const filtersActive = Boolean(
    debouncedQ || registerQ.trim() || registerCls || registerFresh || registerStatus ||
      registerOwner || registerDept || registerTag
  );

  // DOC-15: a header that sorts by its column; a second click reverses it.
  function sortHeader(key: SortKey, label: string) {
    const active = sort?.key === key;
    return (
      <th aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
        <button
          type="button"
          className="k-docs-sortbtn"
          onClick={() =>
            setSort(active && sort.dir === "asc" ? { key, dir: "desc" } : { key, dir: "asc" })
          }
        >
          {label}
          <span aria-hidden="true">{active ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}</span>
        </button>
      </th>
    );
  }

  // WP-UX8: the shared admin frame — a full-width page with a header, then
  // three cards (add / register / pipeline activity) instead of one narrow
  // card the register table overflowed. Every locked wording below is
  // verbatim; only the arrangement changed.
  return (
    <div className="container k-os-app k-admin-page k-documents">
      <header className="k-admin-head" ref={pageTopRef}>
        <div className="k-admin-titles">
          <h1 className="k-page-title">Documents</h1>
          {canView ? (
            <p className="k-admin-sub">
              {registerTotal || registerRows.length} document(s) {w.youCanSee}
              {freshCounts ? (
                <span
                  className="k-documents-fresh"
                  title="Freshness across every visible document (before the freshness/owner filters). Computed at read time — nothing is scanned or scheduled."
                >
                  <span className="k-chip k-chip-red">{freshCounts.red} red</span>
                  <span className="k-chip k-chip-amber">{freshCounts.amber} amber</span>
                  <span className="k-chip k-chip-green">{freshCounts.green} green</span>
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
        {/* UI-01: upload status without scrolling past the whole register.
            A button, not a #hash link: the navigation guard watches anchors. */}
        {canView ? (
          <button
            type="button"
            className="k-btn k-btn-secondary k-btn-sm k-documents-jump"
            onClick={() => eventsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >
            Pipeline activity ↓
          </button>
        ) : null}
      </header>

      <section className="k-card k-documents-add" aria-label="Add documents">
        <h2 className="k-documents-h2">Add documents</h2>
        {canUpload && workstationPrep ? (
          // The same segmented control as the top bar's Chat / Agents / Admin.
          <div className="k-os-segment k-upload-mode" role="tablist" aria-label="How to add documents">
            {(
              [
                ["prep", "Prepare on this workstation"],
                ["direct", "Send directly"]
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={uploadMode === mode}
                aria-current={uploadMode === mode ? "true" : undefined}
                onClick={() => setUploadMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {canUpload ? (
          <p style={{ fontSize: 13, margin: "0 0 8px" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={importFaces}
                onChange={(e) => setImportFaces(e.target.checked)}
              />
              Upload as official mugshot files
            </label>
          </p>
        ) : null}
        {canUpload && importFaces ? (
          <p className="mutedText" style={{ fontSize: 12, margin: "0 0 8px" }}>
            Official booking photos only. They go to the mugshot records, not
            the document register, and the name and details printed on each are
            read. Faces in any other upload are found automatically and kept
            apart as unknown faces. Processing continues if you close this page.
          </p>
        ) : null}
        {signIn ? (
          <form onSubmit={submitSignIn} style={{ margin: "0 0 12px" }}>
            <p className="k-chip k-chip-amber" style={{ display: "block", marginBottom: 8 }}>
              Your session expired — please sign in again. Photos already copied
              keep indexing. This page stays here so the rest can be copied.
            </p>
            {signIn.challenge ? (
              <label>Authenticator code
                <input className="k-input" value={signIn.code} autoComplete="one-time-code"
                  onChange={(e) => setSignIn({ ...signIn, code: e.target.value })} />
              </label>
            ) : (
              <>
                <label>Username
                  <input className="k-input" value={signIn.username} autoComplete="username"
                    onChange={(e) => setSignIn({ ...signIn, username: e.target.value })} />
                </label>
                <label>Password
                  <input className="k-input" type="password" value={signIn.password} autoComplete="current-password"
                    onChange={(e) => setSignIn({ ...signIn, password: e.target.value })} />
                </label>
              </>
            )}
            {signIn.error ? <p className="k-chip k-chip-red">{signIn.error}</p> : null}
            <button type="submit" className="k-btn" disabled={signIn.busy}>
              {signIn.busy ? "Signing in…" : "Sign in and continue"}
            </button>
          </form>
        ) : null}
        {faceQueue && (faceQueue.pending > 0 || faceQueue.processing) ? (
          // Your own face imports only (the appliance scopes the queue to the
          // caller). Says "running" only while something actually is.
          <p className="mutedText" style={{ fontSize: 12, margin: "0 0 8px" }}>
            Your mugshot uploads on the appliance:
            {faceQueue.processing ? ` finding faces in ${faceQueue.processing}.` : ""}
            {faceQueue.pending > 0 ? ` ${faceQueue.pending} waiting.` : ""}
          </p>
        ) : null}
        {canUpload && workstationPrep && uploadMode === "prep" && !importFaces ? (
          <workstationPrep.Panel
            onSent={() => {
              loadEvents();
              loadRegister();
            }}
          />
        ) : canUpload ? (
          <div
            className="k-os-dropzone"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              stageFiles(e.dataTransfer.files);
            }}
          >
            <p style={{ margin: "0 0 8px" }}>
              Drop documents here, or
              <button
                type="button"
                className="k-btn k-btn-primary k-btn-sm"
                style={{ marginLeft: 8 }}
                onClick={() =>
                  desktopOriginals ? void chooseDesktopFiles() : fileInputRef.current?.click()
                }
              >
                choose files
              </button>
            </p>
            <p className="mutedText" style={{ fontSize: 12, margin: "0 0 8px" }}>
              Chosen files wait for your review below. Nothing is sent until you press Upload.
            </p>
            <PathListIngest
              disabled={checkingExisting}
              onStage={(files) => stageFiles(files)}
            />
            {/* UI review: the settings below are a left-aligned form (label
                above control) inside the centred drop target. */}
            <div className="k-upload-fields">
              {/* WP-AC4b: "Upload as…" — only with two or more profiles. The
                  choice switches the labels pre-selected below. */}
              {canCompartment && compartments.length > 0 && uploadProfiles.length >= 2 ? (
                <p className="k-upload-field">
                  <label htmlFor="ingest-upload-as">
                    Upload as:
                  </label>
                  <select
                    id="ingest-upload-as"
                    value={uploadAs}
                    onChange={(e) => chooseUploadAs(e.target.value)}
                  >
                    {uploadProfiles.map((p) => (
                      <option key={p.group_id} value={p.group_id}>{p.name}</option>
                    ))}
                  </select>
                </p>
              ) : null}
              {/* WP-AC5F-1: when every level but one was deliberately hidden
                  (e.g. "General business"), there is nothing to choose: no
                  picker; the upload still carries that level. */}
              {!(
                visibleLevels(ladder?.classifications).length === 1 &&
                (ladder?.classifications ?? []).length > 1
              ) ? (
              <p className="k-upload-field">
                <label htmlFor="ingest-classification">
                  {w.sens}:
                </label>
                <select
                  id="ingest-classification"
                  value={classification}
                  disabled={!ladder}
                  onChange={(e) => setClassification(e.target.value)}
                >
                  {visibleLevels(ladder?.classifications).map((rung) => {
                    // WP-AC3a: "above your clearance" now means "not in your
                    // held levels"; the downgrade rule is unchanged (Q-25).
                    const { notHeld: aboveCeiling, needsDowngrade } = levelPick(ladder, rung);
                    return (
                      <option
                        key={rung.code}
                        value={rung.code}
                        disabled={aboveCeiling || needsDowngrade}
                      >
                        {rung.display_label}
                        {aboveCeiling
                          ? w.notHeldOption
                          : needsDowngrade
                            ? w.needsDowngradeOption
                            : ""}
                      </option>
                    );
                  })}
                </select>
              </p>
              ) : null}
              {canCompartment && compartments.length > 0 ? (
                <p className="k-upload-field">
                  <label htmlFor="ingest-compartment">
                    Topics:
                  </label>
                  {/* WP-AC4a: a multi-select — a document carries zero or
                      more labels. Choosing "No compartment change" (the
                      selected default) clears the other choices; choosing a
                      label while it is selected drops it. */}
                  <select
                    id="ingest-compartment"
                    multiple
                    size={Math.min(compartments.length + 1, 6)}
                    value={uploadLabels.length > 0 ? uploadLabels : [""]}
                    onChange={(e) => {
                      const picked = Array.from(e.target.selectedOptions, (o) => o.value);
                      if (!picked.includes("")) setUploadLabels(picked);
                      else if (uploadLabels.length === 0) setUploadLabels(picked.filter((v) => v !== ""));
                      else setUploadLabels([]);
                    }}
                  >
                    {/* Default NONE (D8) — labelling is the exception.
                        Options are exactly the server's assignable list.
                        UX1-δ: the default reads as NO CHANGE, never as a
                        promise to clear — a re-upload keeps its existing
                        labels (clearing lives in the register's Labels
                        editor, where C2 put it). */}
                    <option value="">No compartment change</option>
                    {compartments.map((c) => (
                      <option key={c.id} value={c.id}>{c.label}</option>
                    ))}
                  </select>
                  <span className="mutedText k-upload-field-hint">
                    Ctrl-click (⌘-click on a Mac) to choose several.
                  </span>
                </p>
              ) : null}
              <RestrictToPicker
                canCreate={hasPerm("cases.create")}
                value={uploadCase}
                onChange={setUploadCase}
                gapQuery={{ classification, labels: uploadLabels }}
              />
              <p className="mutedText k-upload-fields-note">
                Uploads are audited, marked with the selected level, and
                forwarded to the ingestion pipeline. {w.defaultsToYours}.
                {canCompartment && compartments.length > 0
                  ? " Topics are optional — \"No compartment change\" leaves things as they are: a new document gets no topic (visible to everyone at its level), and a re-uploaded document keeps its existing topics. Removing topics is done from the register's Topics editor."
                  : ""}
              </p>
              <p style={{ fontSize: 13, margin: "8px 0 0" }}>
                <button
                  type="button"
                  className="k-btn k-btn-ghost k-btn-sm"
                  aria-expanded={govUploadOpen}
                  onClick={() => setGovUploadOpen((v) => !v)}
                >
                  {govUploadOpen ? "▾" : "▸"} Governance (optional)
                </button>
              </p>
            </div>
            {govUploadOpen ? (
              <div style={{
                textAlign: "left", maxWidth: 560, margin: "8px auto 0",
                display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 13,
              }}>
                {/* DOC-16: say it plainly — one drop, one set of settings. */}
                <p className="k-docs-upload-scope">
                  These settings apply to every file in this drop.
                </p>
                {!desktopOriginals ? (
                  // WP-OR1: a browser can't tell where a chosen file lives.
                  <label style={{ gridColumn: "1 / -1" }}>Where the original is kept
                    <input className="k-input" value={typedLocation}
                      maxLength={1024}
                      placeholder="e.g. a network folder"
                      onChange={(e) => setTypedLocation(e.target.value)} />
                  </label>
                ) : null}
                {canGovern ? (
                  // DOC-17: the same picker the Govern editor uses, so an
                  // owner cannot be mistyped. Sends the user id, which the
                  // upload resolver accepts as well as a username.
                  <label>Owner
                    <select className="k-select" value={govUpload.owner}
                      onChange={(e) => setGovUpload({ ...govUpload, owner: e.target.value })}>
                      <option value="">No owner</option>
                      {ownerCandidates.map((o) => (
                        <option key={o.id} value={o.id}>
                          {formatIdentity(o.display_name, o.username)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label>Owner (username)
                    <input className="k-input" value={govUpload.owner}
                      placeholder="left blank = no owner"
                      maxLength={GOV_LIMITS.maxText}
                      onChange={(e) => setGovUpload({ ...govUpload, owner: e.target.value })} />
                  </label>
                )}
                <label>Department
                  <input className="k-input" value={govUpload.department}
                    maxLength={GOV_LIMITS.maxText}
                    onChange={(e) => setGovUpload({ ...govUpload, department: e.target.value })} />
                </label>
                <label>Tags (comma-separated)
                  <input className="k-input" value={govUpload.tags}
                    onChange={(e) => setGovUpload({ ...govUpload, tags: e.target.value })} />
                </label>
                <label>Review interval (days)
                  <input className="k-input" type="number" min={1} max={GOV_LIMITS.maxIntervalDays}
                    value={govUpload.review_interval_days}
                    onChange={(e) => setGovUpload({ ...govUpload, review_interval_days: e.target.value })} />
                </label>
                <label>Expiry date
                  <input className="k-input" type="date" value={govUpload.expiry_date}
                    onChange={(e) => setGovUpload({ ...govUpload, expiry_date: e.target.value })} />
                  {govUpload.expiry_date ? <span className="k-docs-hint">{expiryHint}</span> : null}
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 18 }}>
                  <input type="checkbox" checked={govUpload.reviewed}
                    onChange={(e) => setGovUpload({ ...govUpload, reviewed: e.target.checked })} />
                  Mark as reviewed now (I affirm this document is current)
                </label>
                <p className="mutedText" style={{ gridColumn: "1 / -1", fontSize: 11, margin: 0 }}>
                  All fields optional — blank means unreviewed (shown honestly as
                  Amber), never a fabricated default. Invalid values are ignored
                  and recorded in the audit trail; ingestion never blocks on
                  metadata.
                  {canGovern ? "" : " A username that is not recognised leaves the document without an owner."}
                  {" "}The &ldquo;reviewed&rdquo; box clears after each upload.
                  {` Up to ${GOV_LIMITS.maxTags} tags of ${GOV_LIMITS.maxTagLen} characters; review interval up to ${GOV_LIMITS.maxIntervalDays} days.`}
                </p>
              </div>
            ) : null}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              accept={importFaces ? "image/jpeg,image/png,image/webp,image/gif,image/bmp" : undefined}
              onChange={(e) => stageFiles(e.target.files)}
            />
            {staged.length > 0 ? (
              // UI-04: the review step. Every value shown is what Upload will
              // send right now — the controls above stay editable until then.
              <div className="k-docs-review" role="region" aria-label="Review before uploading">
                <h3>
                  Review before uploading — {staged.length} file{staged.length === 1 ? "" : "s"}
                </h3>
                <ul className="k-docs-review-files">
                  {staged.slice(0, REVIEW_LIST_MAX).map((f) => (
                    <li key={f.name}>
                      <span className="k-docs-review-name">{f.name}</span>
                      <span className="k-docs-review-size">{formatFileSize(f.size)}</span>
                      <button
                        type="button"
                        className="k-btn k-btn-sm"
                        aria-label={`Remove ${f.name}`}
                        onClick={() => unstage(f.name)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                  {staged.length > REVIEW_LIST_MAX ? (
                    <li className="mutedText">
                      …and {staged.length - REVIEW_LIST_MAX} more file(s)
                    </li>
                  ) : null}
                </ul>
                <dl className="k-docs-review-settings">
                  {importFaces ? (
                    <>
                      <dt>Destination</dt>
                      <dd>Official mugshots (not the document register)</dd>
                    </>
                  ) : null}
                  <dt>{w.sens}</dt>
                  <dd>
                    <strong>
                      {ladder?.classifications.find((r) => r.code === classification)?.display_label ??
                        classification}
                    </strong>
                    {" — "}check it: the {lc(w.sens)} can&apos;t be changed after upload.
                  </dd>
                  {canCompartment && compartments.length > 0 ? (
                    <>
                      <dt>Topics</dt>
                      <dd>
                        {uploadLabels.length > 0
                          ? uploadLabels
                              .map((id) => compartments.find((c) => c.id === id)?.label ?? id)
                              .join(", ")
                          : "No compartment change"}
                      </dd>
                    </>
                  ) : null}
                  {importFaces ? null : (
                    <>
                      <dt>Governance</dt>
                      <dd>{governanceSummary()}</dd>
                    </>
                  )}
                </dl>
                <div className="k-docs-review-actions">
                  <button
                    type="button"
                    className="k-btn k-btn-primary k-btn-sm"
                    disabled={checkingExisting || !classification}
                    onClick={() => void reviewAndUpload()}
                  >
                    {checkingExisting
                      ? "Checking…"
                      : `Upload ${staged.length} file${staged.length === 1 ? "" : "s"}`}
                  </button>
                  <button type="button" className="k-btn k-btn-sm" onClick={() => setStaged([])}>
                    Clear
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="k-muted">You do not have upload permission for any source.</p>
        )}
        {error ? <p className="k-chip k-chip-red">{error}</p> : null}
        {uploads.some((u) => u.face) ? (
          // Face import: the whole batch at a glance (counts only rows shown here).
          <p className="mutedText" style={{ fontSize: 12, margin: "8px 0 0" }} aria-live="polite">
            {faceBatchSummary(uploads.filter((u) => u.face).map((u) => u.status))}
          </p>
        ) : null}
        {uploads.length > 0 ? (
          // Every file stays listed (face batches can be large), scrolling
          // inside its own box rather than dropping rows off the end.
          <ul style={{ listStyle: "none", padding: 0, fontSize: 13, maxHeight: 360, overflowY: "auto" }}>
            {uploads.map((u, i) => (
              <li key={`${u.name}-${i}`}>
                {/* UX1-β: three DISTINCT terminal treatments. no-content is
                    a warning (⚠, amber) — the upload succeeded and the
                    extraction found nothing; it must never read as "failed"
                    and never as a bare ✓. A queued face photo is still in
                    progress, so it shows ⏳, never ✓. */}
                {u.status === "uploading" || u.status === "processing" || u.status === "queued"
                  ? "⏳"
                  : u.status === "received"
                    ? "•"
                    : u.status === "indexed"
                    ? "✓"
                    : u.status === "no-content"
                      ? "⚠"
                      : "✗"}{" "}
                {u.name}
                {u.replaced ? (
                  <span className="k-chip k-chip-slate" style={{ marginLeft: 6 }}>
                    replaced the earlier version
                  </span>
                ) : null}
                {u.status === "processing" && !u.message ? (
                  <span className="mutedText"> — received; processing…</span>
                ) : null}
                {u.message ? (
                  <span
                    className={
                      u.status === "no-content"
                        ? "k-chip k-chip-amber"
                        : u.status === "indexed" || u.status === "received" || u.status === "queued" || u.status === "processing"
                          ? "mutedText"
                          : "errorText"
                    }
                    style={{ marginLeft: 6 }}
                  >
                    {u.face || u.status === "indexed" || u.status === "queued" || u.status === "no-content" ? "" : "— "}
                    {u.message}
                  </span>
                ) : null}
                <UploadCue cue={u.cue} />
              </li>
            ))}
          </ul>
        ) : null}
      </section>

        {canView ? (
          <>
          <section className="k-card k-documents-register" aria-label="Document register">
            {/* UB-3 safety fix (2026-07-10): destructive actions are
                PER-DOCUMENT. One row per document owns Download + Purge;
                the raw event stream below is progress-only, no buttons —
                per-event Purge buttons caused repeated "document not
                found" attempts against already-purged documents during
                the corpus reset. (Derived from the recent-events window;
                the complete searchable register is still UB-3 backlog.) */}
            <h2 className="k-documents-h2">Document register</h2>
            <p className="k-admin-note" style={{ margin: "2px 0 10px" }}>
              {/* DOC-29: name the clearance the register is filtered to. Nothing
                  about compartments here (register items 3 and 8). */}
              Every document {w.youCanSee}
              {clearanceLabel ? ` (${clearanceLabel})` : ""}, from durable records —
              not limited to recent activity. Actions re-check permissions and
              access server-side.
            </p>
            {/* DOC-13: what the status words and freshness colours mean,
                visible without hovering (touch screens have no hover). */}
            <details className="k-docs-legend">
              <summary>What do these mean?</summary>
              <div className="k-docs-legend-cols">
                <dl aria-label="Status">
                  {statusLegend(NO_CONTENT_WORDING).map(([term, text]) => (
                    <Fragment key={term}>
                      <dt>{term}</dt>
                      <dd>{text}</dd>
                    </Fragment>
                  ))}
                </dl>
                <dl aria-label="Freshness">
                  {FRESHNESS_LEGEND.map(([term, text]) => (
                    <Fragment key={term}>
                      <dt>{term}</dt>
                      <dd>{text}</dd>
                    </Fragment>
                  ))}
                </dl>
              </div>
            </details>
            {purgeNotice ? <p className="k-muted">{purgeNotice}</p> : null}
            {govNotice ? <p className="k-muted">{govNotice}</p> : null}
            {compNotice ? <p className="k-muted">{compNotice}</p> : null}
            {holdNotice ? <p className="k-muted">{holdNotice}</p> : null}
            {reindexNotice ? <p className="k-muted">{reindexNotice}</p> : null}
            <div className="k-admin-toolbar k-documents-toolbar">
              <input
                type="search"
                className="k-input"
                aria-label="Search by name"
                placeholder="Search by name…"
                value={registerQ}
                onChange={(e) => setRegisterQ(e.target.value)}
                style={{ width: 240 }}
              />
              <select
                className="k-select"
                style={{ width: "auto" }}
                aria-label={`Filter by ${lc(w.sens)}`}
                value={registerCls}
                onChange={(e) => setRegisterCls(e.target.value)}
              >
                <option value="">{w.sensAll}</option>
                {visibleLevels(ladder?.classifications).map((rung) => (
                  <option key={rung.code} value={rung.code}>
                    {rung.display_label}
                  </option>
                ))}
              </select>
              <select
                className="k-select"
                style={{ width: "auto" }}
                aria-label="Filter by freshness"
                value={registerFresh}
                onChange={(e) => setRegisterFresh(e.target.value)}
              >
                <option value="">All freshness</option>
                <option value="needs-review">Needs review (Red + Amber)</option>
                <option value="red">Red</option>
                <option value="amber">Amber</option>
                <option value="green">Green</option>
              </select>
              <select
                className="k-select"
                style={{ width: "auto" }}
                aria-label="Filter by status"
                value={registerStatus}
                onChange={(e) => setRegisterStatus(e.target.value)}
              >
                {/* UX1-ζ: makes no-content documents a discoverable LIST
                    (15 exist in the corpus today), not merely present. */}
                <option value="">All statuses</option>
                <option value="indexed">Indexed</option>
                <option value="processing">Processing</option>
                <option value="no-content">No content (not searchable)</option>
                <option value="attention">Needs attention</option>
                <option value="no-vectors">No vectors</option>
                {/* DOC-09: "everything currently under hold". */}
                <option value="held">Under legal hold</option>
              </select>
              <select
                className="k-select"
                style={{ width: "auto" }}
                aria-label="Filter by owner"
                value={registerOwner}
                onChange={(e) => setRegisterOwner(e.target.value)}
              >
                {/* DOC-25: every owner of a visible document (the API's
                    facets), not just the owners on the current page. */}
                <option value="">Any owner</option>
                {facets.owners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {formatIdentity(o.display_name, o.username)}
                  </option>
                ))}
              </select>
              {facets.departments.length > 0 || registerDept ? (
                <select
                  className="k-select"
                  style={{ width: "auto" }}
                  aria-label="Filter by department"
                  value={registerDept}
                  onChange={(e) => setRegisterDept(e.target.value)}
                >
                  <option value="">Any department</option>
                  {facets.departments.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              ) : null}
              {facets.tags.length > 0 || registerTag ? (
                <select
                  className="k-select"
                  style={{ width: "auto" }}
                  aria-label="Filter by tag"
                  value={registerTag}
                  onChange={(e) => setRegisterTag(e.target.value)}
                >
                  <option value="">Any tag</option>
                  {facets.tags.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              ) : null}
              <span className="k-documents-count">
                {registerRows.length}{registerTotal > registerRows.length ? ` of ${registerTotal}` : ""} document(s)
              </span>
              {/* UI-01: how many rows a page loads. */}
              <label className="k-documents-pagesize">
                Rows per page
                <select
                  className="k-select"
                  style={{ width: "auto" }}
                  value={pageSize}
                  onChange={(e) => choosePageSize(Number(e.target.value))}
                >
                  {PAGE_SIZES.map((size) => (
                    <option key={size} value={size}>{size}</option>
                  ))}
                </select>
              </label>
            </div>
            {registerError ? (
              // DOC-19: a failed load is not an empty register. The poll
              // keeps trying; rows already shown stay as they were.
              <p className="errorText k-docs-loaderror" role="status">
                Could not load the register — retrying.
              </p>
            ) : null}
            {registerRows.length === 0 ? (
              registerError || !registerLoaded ? null : (
                <p className="mutedText" style={{ fontSize: 12 }}>
                  {filtersActive
                    ? "No documents match."
                    : canUpload
                      ? "No documents yet — drop files above to add the first one."
                      : "No documents yet."}
                </p>
              )
            ) : (
              // Scrolls sideways inside the card rather than spilling out of it.
              <div className="k-documents-tablewrap">
              <table ref={registerRef} className="k-table k-documents-table k-table-stack k-stack-980 k-stack-actions-last">
                <thead>
                  <tr>
                    {/* DOC-15: sortable headers. DOC-14: "Searchable chunks"
                        (was "Vectors"); split parts moved into the chunk cell
                        and the detail panel, shown only when there are any. */}
                    {sortHeader("name", "Document")}
                    {sortHeader("classification", w.sens)}
                    {sortHeader("freshness", "Freshness")}
                    {sortHeader("owner", "Owner")}
                    {sortHeader("chunks", "Searchable chunks")}
                    {sortHeader("status", "Status")}
                    {sortHeader("added", "Added")}
                    {sortHeader("last_activity", "Last activity")}
                    {/* One column for every per-document action (UB-3: actions
                        live on the document row, never on the event stream).
                        Each button is still gated by its own permission. */}
                    <th className="k-documents-actions-h">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {registerRows.map((doc) => (
                    <Fragment key={doc.name}>
                    <tr>
                      <td>
                        {/* DOC-08: the name opens the document's detail panel. */}
                        <button
                          type="button"
                          className="k-docs-namebtn"
                          aria-expanded={detailsOpen === doc.name}
                          onClick={() => setDetailsOpen(detailsOpen === doc.name ? null : doc.name)}
                        >
                          {/* WP-AC2: the name people know; the identity
                              stays in every URL and key. */}
                          {rowDisplayName(doc)}
                        </button>{" "}
                        {/* WP-C5: chip on covered compartmented rows — this
                            one row template serves the register, the
                            governance register, and the review queue
                            (WPA-2 D5: same endpoint filtered), so all
                            three surfaces inherit it. */}
                        <CompartmentChip labels={doc.labels} />
                        {/* WP-C6 (C6-delta): the hold badge — visible to
                            anyone who can already see this row (not
                            coverage-gated; applying/releasing IS gated,
                            below). */}
                        {doc.legal_hold ? (
                          <span className="k-chip k-chip-red" style={{ marginLeft: 6 }}
                            title={`Legal hold: ${doc.legal_hold.reason}`}>
                            ⚖ hold
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <span className={clearanceChipClass(doc.classification.rank)}>
                          {doc.classification.display_label}
                        </span>
                      </td>
                      <td className="k-docs-fresh-cell">
                        {/* The sentence IS the score's explanation (D2) —
                            shown verbatim, never re-worded here. DOC-13: it
                            is now also visible under the chip, not only on
                            hover. DOC-12: the expiry date beside it. */}
                        <span
                          className={freshnessChipClass(doc.freshness.colour)}
                          title={doc.freshness.reason}
                        >
                          {doc.freshness.colour}
                        </span>
                        <span className="k-docs-cellnote">{doc.freshness.reason}</span>
                        {doc.governance?.expiry_date ? (
                          <span className="k-docs-cellnote">Expires {doc.governance.expiry_date}</span>
                        ) : null}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        {doc.governance?.owner
                          ? formatIdentity(doc.governance.owner.display_name,
                                           doc.governance.owner.username)
                          : "—"}
                        {/* DOC-12: department, visible to every viewer of the row. */}
                        {doc.governance?.department ? (
                          <span className="k-docs-cellnote">{doc.governance.department}</span>
                        ) : null}
                      </td>
                      <td>
                        {doc.vector_count}
                        {doc.page_count > 0 ? (
                          <span className="k-docs-cellnote">{doc.page_count} split parts</span>
                        ) : null}
                      </td>
                      <td>
                        <span
                          className={
                            doc.status === "indexed" ? "k-chip k-chip-green"
                            : doc.status === "processing" ? "k-chip k-chip-blue"
                            : doc.status === "attention" ? "k-chip k-chip-red"
                            : doc.status === "no-content" ? "k-chip k-chip-amber"
                            : "k-chip k-chip-slate"
                          }
                          title={
                            doc.status === "no-content"
                              ? "The pipeline completed but extracted no searchable text (unsupported format or blank document) — this document is NOT queryable."
                              : doc.status === "attention"
                                ? failureReason(doc.failure?.kind)
                                : statusTitle(doc.status)
                          }
                        >
                          {doc.status === "no-content" ? "no content" : doc.status}
                        </span>
                        {/* DOC-03: the reason, on the row, not only on hover. */}
                        {doc.status === "attention" ? (
                          <span className="k-docs-cellnote">{failureReason(doc.failure?.kind)}</span>
                        ) : null}
                      </td>
                      <td
                        style={{ whiteSpace: "nowrap" }}
                        title={doc.first_seen ? new Date(doc.first_seen).toLocaleString() : undefined}
                      >
                        {/* DOC-26: when it first reached the appliance. */}
                        {shortDate(doc.first_seen)}
                      </td>
                      <td
                        style={{ whiteSpace: "nowrap" }}
                        title={doc.last_activity ? new Date(doc.last_activity).toLocaleString() : undefined}
                      >
                        {/* Short form keeps the Actions column on screen; the
                            full timestamp is on hover. */}
                        {doc.last_activity
                          ? new Date(doc.last_activity).toLocaleString(undefined, {
                              month: "short",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit"
                            })
                          : "—"}
                      </td>
                      <td>
                        <div className="k-admin-rowactions k-documents-actions">
                        <a
                          className="k-btn k-btn-secondary k-btn-sm"
                          href={`/api/documents/${encodeURIComponent(doc.name)}`}
                          download
                          title={`Download ${rowDisplayName(doc)}`}
                          aria-label={`Download ${rowDisplayName(doc)}`}
                        >
                          ↓
                        </a>
                        {/* Govern / Compartment / Hold / Purge behind one
                            menu so the row's actions stay on screen. Each
                            item is still gated by its own permission, keeps
                            its own tooltip and busy state, and runs the same
                            handler it always did. Purge stays red and set
                            apart. */}
                        <RowActionsMenu
                          ariaLabel={`Manage ${rowDisplayName(doc)}`}
                          label={
                            holdBusy === doc.name || purging === doc.name || reindexBusy === doc.name
                              ? "Working…"
                              : "Manage"
                          }
                          items={[
                            {
                              label: detailsOpen === doc.name ? "Close details" : "Details",
                              onSelect: () => setDetailsOpen(detailsOpen === doc.name ? null : doc.name),
                              title: "Summary, governance, legal hold and pipeline history for this document"
                            },
                            ...(canReindex
                              ? [{
                                  // DOC-03 / DOC-07: source.upload.reindex.
                                  label:
                                    doc.status === "attention" || doc.status === "no-content"
                                      ? "Retry ingestion"
                                      : "Re-index",
                                  onSelect: () => reindexDocument(doc.name),
                                  disabled: reindexBusy !== null,
                                  title: `Send the stored original through ingestion again at its current ${lc(w.sens)} (audited)`
                                }]
                              : []),
                            ...(canGovern
                              ? [{
                                  label: govOpen === doc.name ? "Close governance" : "Govern",
                                  onSelect: () =>
                                    govOpen === doc.name ? setGovOpen(null) : openGovernance(doc),
                                  disabled: govBusy,
                                  title: `Edit governance metadata (audited; never changes the ${lc(w.sens)})`
                                }]
                              : []),
                            ...(canCompartment
                              ? [{
                                  label: compOpen === doc.name ? "Close topics" : "Topics",
                                  onSelect: () =>
                                    compOpen === doc.name ? setCompOpen(null) : openCompartment(doc.name),
                                  disabled: compBusy,
                                  title: "Add, remove, or clear this document's topics (audited)"
                                }]
                              : []),
                            ...(canLegalHold
                              ? [{
                                  label: doc.legal_hold ? "Release hold" : "Hold",
                                  onSelect: () =>
                                    openHoldDialog(doc.name, doc.legal_hold ? "release" : "apply"),
                                  disabled: holdBusy !== null,
                                  title: doc.legal_hold
                                    ? "Release this legal hold (audited; does not purge)"
                                    : "Apply a legal/evidentiary hold — refuses purge until released (audited)"
                                }]
                              : []),
                            ...(canPurge
                              ? [{
                                  label: "Purge",
                                  onSelect: () => purgeDocument(doc.name),
                                  disabled: purging !== null,
                                  title: "Purge this document and its pages (audited)",
                                  danger: true,
                                  separated: true
                                }]
                              : [])
                          ]}
                        />
                        </div>
                      </td>
                    </tr>
                    {detailsOpen === doc.name ? (
                      <tr key={`${doc.name}-details`}>
                        <td colSpan={REGISTER_COLUMNS}>
                          <DocumentDetailsPanel
                            doc={doc}
                            canLegalHold={canLegalHold}
                            canReindex={canReindex}
                            reloadKey={detailsReload}
                          />
                        </td>
                      </tr>
                    ) : null}
                    {canGovern && govOpen === doc.name ? (
                      <tr key={`${doc.name}-governance`}>
                        <td colSpan={REGISTER_COLUMNS}>
                          <div style={{
                            display: "grid", gridTemplateColumns: "1fr 1fr 1fr",
                            gap: 8, padding: "8px 4px", fontSize: 13,
                            background: "var(--off-white)", borderRadius: 6,
                          }}>
                            <label>Owner
                              <select className="k-select" value={govForm.owner_user_id}
                                onChange={(e) => setGovForm({ ...govForm, owner_user_id: e.target.value })}>
                                <option value="">No owner</option>
                                {ownerCandidates.map((o) => (
                                  <option key={o.id} value={o.id}>
                                    {formatIdentity(o.display_name, o.username)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {/* DOC-18: the server's limits on the inputs. */}
                            <label>Department
                              <input className="k-input" value={govForm.department}
                                maxLength={GOV_LIMITS.maxText}
                                onChange={(e) => setGovForm({ ...govForm, department: e.target.value })} />
                            </label>
                            <label>Source system
                              <input className="k-input" value={govForm.source_system}
                                maxLength={GOV_LIMITS.maxText}
                                onChange={(e) => setGovForm({ ...govForm, source_system: e.target.value })} />
                            </label>
                            <label>Tags (comma-separated)
                              <input className="k-input" value={govForm.tags}
                                onChange={(e) => setGovForm({ ...govForm, tags: e.target.value })} />
                              <span className="k-docs-hint">
                                Up to {GOV_LIMITS.maxTags} tags, {GOV_LIMITS.maxTagLen} characters each.
                              </span>
                            </label>
                            <label>Review interval (days)
                              <input className="k-input" type="number" min={1} max={GOV_LIMITS.maxIntervalDays}
                                value={govForm.review_interval_days}
                                onChange={(e) => setGovForm({ ...govForm, review_interval_days: e.target.value })} />
                              <span className="k-docs-hint">1 to {GOV_LIMITS.maxIntervalDays} days.</span>
                            </label>
                            <label>Expiry date
                              <input className="k-input" type="date" value={govForm.expiry_date}
                                onChange={(e) => setGovForm({ ...govForm, expiry_date: e.target.value })} />
                              {/* DOC-21 */}
                              <span className="k-docs-hint">{expiryHint}</span>
                            </label>
                            {/* DOC-22: a review that happened on an earlier day. */}
                            <label>Last reviewed on
                              <input className="k-input" type="date" max={todayIso()}
                                value={govForm.review_date}
                                onChange={(e) => setGovForm({ ...govForm, review_date: e.target.value })} />
                              <span className="k-docs-hint">Saved with &ldquo;Save governance&rdquo;. Cannot be a future date.</span>
                            </label>
                            <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                              <button className="k-btn k-btn-primary k-btn-sm" type="button"
                                disabled={govBusy} onClick={() => saveGovernance(doc.name)}>
                                {govBusy ? "…" : "Save governance"}
                              </button>
                              {/* DOC-11: without a saved review interval a review
                                  cannot make the document Green, so the button
                                  says so instead of appearing to do nothing. */}
                              <button className="k-btn k-btn-sm" type="button"
                                disabled={govBusy || doc.governance?.review_interval_days == null}
                                title={
                                  doc.governance?.review_interval_days == null
                                    ? "Set a review interval and save first — without one the document stays Amber after a review."
                                    : "Stamps today as the review date — an explicit, audited claim that this document is current."
                                }
                                onClick={() => markReviewed(doc.name)}>
                                Mark reviewed now
                              </button>
                              <span className="mutedText" style={{ fontSize: 12 }}>
                                {doc.governance?.review_date
                                  ? `Last reviewed ${doc.governance.review_date}.`
                                  : "Never reviewed."} Edits are audited (old → new);
                                classification is NOT changed here.
                              </span>
                              <span className="k-docs-cellnote" style={{ flexBasis: "100%" }}>
                                Now: {doc.freshness.reason}
                                {doc.governance?.review_interval_days == null
                                  ? " — set a review interval for a review to count toward Green."
                                  : ""}
                              </span>
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                    {canCompartment && compOpen === doc.name ? (
                      <tr key={`${doc.name}-compartment`}>
                        <td colSpan={REGISTER_COLUMNS}>
                          <div style={{
                            display: "flex", gap: 8, alignItems: "center",
                            padding: "8px 4px", fontSize: 13,
                            background: "var(--off-white)", borderRadius: 6,
                          }}>
                            <span>
                              Current:{" "}
                              {compCurrent.length > 0 ? (
                                /* Locked chip grammar: border + glyph + text,
                                   never colour alone (print-safe). */
                                compCurrent.map((c) => (
                                  <span key={c.id} className="k-chip k-chip-slate"
                                    style={{ marginRight: 4 }}
                                    title={`Label key: ${c.key}`}>
                                    ▣ {c.label}
                                  </span>
                                ))
                              ) : (
                                <span className="mutedText">None (no labels)</span>
                              )}
                            </span>
                            {/* WP-AC4a: tick any number; the options are the
                                server's assignable list plus the document's
                                current labels (which GET only returns when
                                every one is assignable). */}
                            <fieldset style={{ border: 0, margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 8 }}>
                              <legend style={{ float: "left", marginRight: 6 }}>Topics:</legend>
                              {[
                                ...compartments,
                                ...compCurrent.filter((c) => !compartments.some((a) => a.id === c.id))
                              ].map((c) => (
                                <label key={c.id} style={{ whiteSpace: "nowrap" }}>
                                  <input type="checkbox"
                                    checked={compSelect.includes(c.id)}
                                    onChange={(e) =>
                                      setCompSelect((prev) =>
                                        e.target.checked
                                          ? [...prev.filter((id) => id !== c.id), c.id]
                                          : prev.filter((id) => id !== c.id))} />{" "}
                                  {c.label}
                                </label>
                              ))}
                            </fieldset>
                            <button className="k-btn k-btn-primary k-btn-sm" type="button"
                              disabled={compBusy || sameSet(compSelect, compCurrent.map((c) => c.id))}
                              onClick={() => saveCompartment(doc.name)}>
                              {compBusy ? "…" : compSelect.length > 0 ? "Save topics" : "Clear topics"}
                            </button>
                            <span className="mutedText" style={{ fontSize: 12 }}>
                              Saving replaces the document&apos;s whole set of
                              topics; untick them all to clear. Changes are
                              audited (old → new) and take effect on the next
                              query; the {lc(w.sens)} is NOT changed here.
                            </span>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                  ))}
                </tbody>
              </table>
              </div>
            )}
            {/* DOC-15: past the first page. */}
            {registerRows.length < registerTotal ? (
              <p className="k-docs-loadmore">
                <button
                  type="button"
                  className="k-btn k-btn-secondary k-btn-sm"
                  onClick={() => setShown((n) => n + pageSize)}
                >
                  Load {Math.min(pageSize, registerTotal - registerRows.length)} more
                </button>
              </p>
            ) : null}
          </section>

          {/* Progress only — no buttons, ever (UB-3, above). By default one
              line per document with its LATEST stage (events arrive newest
              first); the raw stream is one click away. */}
          <section className="k-card k-documents-events" aria-label="Pipeline activity" ref={eventsRef}>
            <div className="k-documents-events-head">
              <h2 className="k-documents-h2">Recent pipeline events</h2>
              <button
                type="button"
                className="k-btn k-btn-secondary k-btn-sm"
                onClick={() => pageTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                ↑ Back to top
              </button>
              {events.length > 0 ? (
                <button
                  type="button"
                  className="k-btn k-btn-secondary k-btn-sm"
                  aria-expanded={showAllEvents}
                  onClick={() => setShowAllEvents((v) => !v)}
                >
                  {showAllEvents ? "Latest per document" : `Show all events (${events.length})`}
                </button>
              ) : null}
            </div>
            {/* DOC-23: say what this window is, and where one document's
                full history lives. */}
            <p className="k-docs-hint">
              The last 50 pipeline events across all documents, newest first. For one
              document&apos;s history and the reason for a failure, open its Details in
              the register above.
            </p>
            {events.length === 0 ? (
              <p className="k-muted">
                No events yet. Events appear as the pipeline processes uploads.
              </p>
            ) : (
              <div className="k-documents-tablewrap">
              <table className="k-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Document</th>
                    <th>Stage</th>
                    <th>Chunks</th>
                  </tr>
                </thead>
                <tbody>
                  {/* DOC-23: plain stage labels only. Attempts and failure
                      reasons stay in each document's Details, which is
                      visibility-gated; this feed is not clearance-filtered
                      yet (K-6 / DOC-06), so it gains no new fields. */}
                  {(showAllEvents ? events : latestEventPerDocument(events)).map((event) => (
                    <tr key={`${event.display_name}:${event.seq}`}>
                      <td style={{ whiteSpace: "nowrap" }}>{new Date(event.ts).toLocaleString()}</td>
                      <td>{eventDisplayName(event) ?? "—"}</td>
                      <td title={event.stage}>{stageLabel(event.stage)}</td>
                      <td>{event.chunk_count ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </section>
          </>
        ) : null}
      {/* UI-03 / WP-AC2 (δ): a staged file has the same name as documents
          the uploader can see. Keep both is the default (a mistaken replace
          destroys; a mistaken keep is undone with one purge). Back to review
          keeps the files staged. */}
      {replaceDialog ? (
        <ReplaceOrKeepDialog
          items={replaceDialog.items}
          ladder={ladder}
          onTarget={chooseReplaceTarget}
          onLevel={chooseReplaceLevel}
          onKeepBoth={keepBoth}
          onReplace={replaceChosen}
          onCancel={() => setReplaceDialog(null)}
        />
      ) : null}
      {/* DOC-09: apply needs a reason; release asks for one. */}
      <KConfirmDialog
        open={holdDialog !== null}
        title={
          holdDialog?.mode === "apply"
            ? `Place "${shownName(holdDialog.name)}" under legal hold`
            : `Release the legal hold on "${holdDialog ? shownName(holdDialog.name) : ""}"`
        }
        body={
          <div className="k-docs-holddialog">
            <p>
              {holdDialog?.mode === "apply"
                ? "A held document cannot be purged until the hold is released. The reason is the audited justification."
                : "This does not purge it — purge stays a separate, audited action."}
            </p>
            <label>
              {holdDialog?.mode === "apply" ? "Reason (required)" : "Reason for release (recommended)"}
              <textarea
                className="k-input"
                rows={3}
                maxLength={GOV_LIMITS.maxHoldReason}
                value={holdReason}
                aria-invalid={holdReasonError || undefined}
                onChange={(e) => {
                  setHoldReason(e.target.value);
                  setHoldReasonError(false);
                }}
              />
            </label>
            {holdReasonError ? <p className="errorText">Enter a reason to place the hold.</p> : null}
          </div>
        }
        confirmLabel={holdDialog?.mode === "apply" ? "Place hold" : "Release hold"}
        tone={holdDialog?.mode === "release" ? "danger" : "neutral"}
        busy={holdBusy !== null}
        onConfirm={confirmHoldDialog}
        onCancel={() => setHoldDialog(null)}
      />
    </div>
  );
}

/**
 * UI-03 / WP-AC2 (δ): "A document named X already exists" — Replace it or
 * Keep both. KEEP BOTH IS THE DEFAULT: it is the primary button and has the
 * focus on open, so Enter keeps both. Escape and the backdrop go back to the
 * review. Several visible documents with one name: a list to pick which one
 * Replace it replaces (level, date, uploader), with nothing preselected.
 * Only documents the uploader can already see are ever listed (D4).
 */
function ReplaceOrKeepDialog({
  items,
  ladder,
  onTarget,
  onLevel,
  onKeepBoth,
  onReplace,
  onCancel
}: {
  items: ReplaceChoice[];
  ladder: ClassificationsResponse | null;
  onTarget: (file: string, identity: string) => void;
  onLevel: (file: string, level: string) => void;
  onKeepBoth: () => void;
  onReplace: () => void;
  onCancel: () => void;
}) {
  const w = useTerms();
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keepRef.current?.focus();
  }, []);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCancel();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const single = items.length === 1;
  const ready = items.every((it) => it.target);
  const matchLine = (m: RegisterLookupMatch) =>
    [
      m.level.label,
      m.added_at ? `added ${shortDate(m.added_at)}` : null,
      m.added_by ? `by ${m.added_by}` : null
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div className="k-ui-dialog__backdrop" data-testid="confirm-backdrop" onClick={onCancel}>
      <div
        className="k-ui-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="k-replace-dialog-title"
        data-testid="replace-dialog"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="k-ui-dialog__title" id="k-replace-dialog-title">
          {single
            ? `A document named "${items[0].file}" already exists`
            : `${items.length} of these files have the same name as documents that already exist`}
        </h2>
        <div className="k-ui-dialog__body">
          <p>
            Keep both adds {single ? "the new file" : "each new file"} as a separate document;
            nothing that exists changes. Replace it puts the new file in place of the chosen
            document.
          </p>
          {items.map((it) => (
            <fieldset key={it.file} className="k-docs-replace-item">
              {single ? null : <legend>{it.file}</legend>}
              {it.matches.length === 1 ? (
                <p className="k-docs-replace-match">{matchLine(it.matches[0])}</p>
              ) : (
                <>
                  <p>
                    {it.matches.length} documents you can see have this name. Choose the one to
                    replace:
                  </p>
                  <ul className="k-docs-replace-list">
                    {it.matches.map((m) => (
                      <li key={m.document}>
                        <label>
                          <input
                            type="radio"
                            name={`replace-${it.file}`}
                            value={m.document}
                            checked={it.target === m.document}
                            onChange={() => onTarget(it.file, m.document)}
                          />{" "}
                          {matchLine(m)}
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {it.target ? (
                <label className="k-docs-replace-level">
                  Level if replaced{" "}
                  <select
                    value={it.level}
                    disabled={!ladder}
                    onChange={(e) => onLevel(it.file, e.target.value)}
                  >
                    {visibleLevels(ladder?.classifications).map((rung) => {
                      const { notHeld: aboveCeiling, needsDowngrade } = levelPick(ladder, rung);
                      return (
                        <option key={rung.code} value={rung.code} disabled={aboveCeiling || needsDowngrade}>
                          {rung.display_label}
                          {aboveCeiling
                            ? w.notHeldOption
                            : needsDowngrade
                              ? w.needsDowngradeOption
                              : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : null}
            </fieldset>
          ))}
        </div>
        <div className="k-ui-dialog__actions">
          <button type="button" className="k-ui-btn k-ui-btn--secondary" onClick={onCancel}>
            Back to review
          </button>
          <button
            type="button"
            className="k-ui-btn k-ui-btn--danger"
            disabled={!ready}
            title={ready ? undefined : "Choose which document to replace first"}
            onClick={onReplace}
          >
            {single ? "Replace it" : "Replace them"}
          </button>
          <button type="button" ref={keepRef} className="k-ui-btn k-ui-btn--primary" onClick={onKeepBoth}>
            Keep both
          </button>
        </div>
      </div>
    </div>
  );
}

/** DOC-13: a tooltip for every status (no-content and attention have their
 *  own, above). */
function statusTitle(status: string): string | undefined {
  switch (status) {
    case "indexed":
      return "Searchable: its text is in the index and can be used in answers.";
    case "processing":
      return "Still going through the pipeline. Not searchable yet.";
    case "no-vectors":
      return "Known to the appliance but nothing is in the search index and no processing is recorded. Not searchable.";
    default:
      return undefined;
  }
}

/** First (= newest) event per document; events without a document stay. */
function latestEventPerDocument(events: IngestionEvent[]): IngestionEvent[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    const key = event.document_id ?? event.display_name;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

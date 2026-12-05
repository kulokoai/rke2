/**
 * The appliance contract, as the frontend sees it.
 *
 * Mirrors `src-tauri/src/appliance/types.rs` and the projections in
 * `src-tauri/src/commands/mod.rs`. The authority is
 * `docs/APPLIANCE-CONTRACT.md`.
 *
 * Nothing in this file may be used to make a decision. The frontend renders
 * what the appliance sent and submits what the user chose; every judgement
 * about who may classify what belongs to the appliance, which re-validates
 * the choice when it issues the classification token.
 */

/** Rank is the wire identity. Label is display text and is relabelable per
 *  customer — never compare against it, never hard-code a ladder. */
export interface Classification {
  rank: number;
  label: string;
}

/**
 * A label (was: compartment) the appliance said this user may assign, this
 * session. Contract v3 (WP-AC4a): a document carries zero or more.
 *
 * Need-to-know label names are themselves classified (SR-4, rule D4). These
 * exist in the session store for as long as the session does and are dropped
 * at sign-out. They are never written to `localStorage` or `sessionStorage`,
 * never put in a URL, never autocompleted, and never logged. If the appliance
 * did not hand it over this session, it does not exist. A label's visibility
 * does not cross to the frontend: the review screen never shows it (δ-8).
 */
export interface LabelOption {
  key: string;
  label: string;
}

export type HandshakeStatus = "ok" | "update-available" | "unsupported";

export interface SessionSnapshot {
  display_name: string;
  clearance_label: string;
  assignable_classifications: Classification[];
  /** Empty means render NO label picker — not a disabled one. A disabled
   *  picker discloses that labels exist on this appliance. */
  assignable_labels: LabelOption[];
  may_assign_labels: boolean;
  /** Contract v4 (WP-AC5b): open restricted cases this user is on, at sign-in.
   *  The review dialog reads the live list from the appliance; this is the
   *  sign-in snapshot. */
  member_cases: Array<{ handle: string; name: string }>;
  /** Contract v4: whether "New restricted case…" is offered. */
  may_create_case: boolean;
  default_classification_rank: number;
  handshake: HandshakeStatus;
  handshake_message: string;
  /** False when the appliance answered `unsupported`. Process and Send are
   *  both disabled; the app does not silently degrade to source-only sends. */
  may_process: boolean;
  docling_version: string;
  /** Shown read-only. Anything that changes Docling's behaviour is fixed by
   *  the appliance and is not user-selectable. */
  profile_summary: Record<string, unknown>;
  /** null = the appliance enforces no size ceiling. */
  max_file_bytes: number | null;
  accepted_types: string[];
}

/** One visible document with the same display name (`register-lookup`, v2). */
export interface RegisterMatch {
  /** The identity — what `replace` carries back to the appliance. */
  document: string;
  display_name: string;
  /** Its current level. `rank` matches `assignable_classifications[].rank`. */
  level: { rank: number; code: string; label: string };
  /** ISO 8601, or null when the appliance does not know. */
  added_at: string | null;
  added_by: string | null;
}

export interface FileRow {
  id: string;
  filename: string;
  size_bytes: number;
  extension: string;
  supported_type: boolean;
  too_large: boolean;
  /**
   * WP-AC2 (contract v2): every document the user can SEE that already
   * carries this file's name. A file name is only a display name now — a new
   * upload gets its own identity and overwrites nothing — so these are the
   * targets the review offers for "Replace it". "Keep both" is the default.
   *
   * An empty list can also mean "one exists but you cannot see it". The
   * no-oracle rule makes those two answers deliberately identical, and the UI
   * must NOT hint that the answer could be incomplete — the hint is the leak.
   */
  same_name_on_appliance: RegisterMatch[];
  unreadable: string | null;
  /**
   * THE reason this file will not be sent, or `null` to send it.
   *
   * Computed in the backend and rendered verbatim. Do NOT re-derive it from
   * `supported_type` / `too_large` / `unreadable`: the queue obeys the
   * backend's copy, so a second implementation here is a second rule that can
   * disagree with the one that actually governs. §6.3 documents what that
   * costs — files reported "Ingested" that were never sent.
   */
  blocked: string | null;
  /** Where this row came from inside a container, or null for a file the user
   *  selected directly. Provenance — "Inbox" and "Deleted Items" are not the
   *  same finding, and which message carried an attachment is often the whole
   *  evidential point. */
  from_container: string | null;
  /** A container the user can open. Selectable, never sendable: a container
   *  has no classification, and each document inside needs its own. */
  is_container: boolean;
  /**
   * Something about this row the user should know, where nothing has failed.
   *
   * Two sources, rendered identically because they read identically: why the
   * appliance will parse this one rather than us, and what the container
   * would not give up (an attachment list the reader could not resolve). NOT
   * a block — the document is sent either way.
   */
  note: string | null;
}

/**
 * How far through opening one container we are.
 *
 * Counts only — no subject, filename or folder name crosses with this, the
 * same rule every other message from the sidecar follows.
 */
export interface ExpandProgress {
  /** The container's row id, so several archives can each show their own. */
  id: string;
  done: number;
  /** Null while the total is not yet known. A PST's item count only exists
   *  after a pass over its folders, so that phase is honestly indeterminate
   *  rather than given an invented denominator. */
  total: number | null;
  stage: string;
}

/** What came out of a container, and what did not. */
export interface Expansion {
  rows: FileRow[];
  /**
   * Ways the listing is INCOMPLETE. Shown prominently and never suppressed.
   *
   * A real mailbox produced 2,556 readable messages of which 1,443 would have
   * silently lost their attachments. A user shown a complete-looking list
   * would conclude those messages carried none — a false negative in
   * evidence, which is worse than a visible failure.
   */
  warnings: string[];
}

/** Two of these three are successes. Only `rejected` is a failure. */
export type Outcome = "accepted-bypass" | "accepted-fallback" | "rejected";

/** `accumulating` is the only non-terminal state. */
export type IngestStatus =
  | "accumulating"
  | "finalized"
  | "skipped_empty"
  | "failed"
  | "stalled";

/**
 * Where one document is.
 *
 * `sent` and `ingested` are separate states and must look visibly different.
 * `sent` means the appliance took custody of the bytes; chunking, embedding
 * and the write into the classification's collection all happen afterwards and
 * can still fail. Showing "Done" at `sent` would be lying to a user who may
 * then delete their only copy.
 */
/** Rust's `VIDEO_PHASES`, in order. */
export type VideoPhase = "transcribing" | "scenes" | "scanning" | "reading-text" | "describing";

export type Stage =
  /** Waiting for this computer's parse worker to finish loading its models. */
  | { state: "starting" }
  | { state: "queued" }
  | { state: "hashing" }
  | { state: "requesting-token" }
  /**
   * Being parsed on this workstation.
   *
   * `elapsed_seconds` is present only for the one conversion long enough to
   * look like a hang: transcription runs at roughly realtime, so a four-minute
   * recording spends four minutes here.
   *
   * `total_seconds` is the audio's DURATION, not a prediction of when the
   * parse finishes. Elapsed may legitimately exceed it — it did on the
   * measured sample, 301 s of work for 237 s of audio — so this must never be
   * rendered as a percentage complete.
   */
  | {
      state: "parsing";
      elapsed_seconds: number | null;
      total_seconds: number | null;
      /** The step a video is on; null for everything else. */
      phase?: VideoPhase | null;
    }
  | { state: "sending" }
  | { state: "sent"; document_id: string; outcome: Outcome; reason: string | null }
  /** Sent, and a video the appliance's video worker still has: "queued"
   *  (waiting its turn, one at a time) or "preparing". A state, never a
   *  count of anyone else's videos (D4). */
  | { state: "sent-video"; document_id: string; outcome: Outcome; reason: string | null; step: string }
  | {
      state: "ingested";
      document_id: string;
      outcome: Outcome;
      status: IngestStatus;
      reason: string | null;
    }
  /** The local parse failed. NOT a lost document — the source is sent alone
   *  and the appliance parses it. */
  | { state: "parse-failed"; reason: string }
  /** The appliance refused. The only genuine failure. */
  | { state: "rejected"; reason: string }
  /**
   * Never sent, and why. The appliance does not accept this type, the file is
   * over the appliance's size limit, or it could not be read.
   *
   * Nothing was transmitted, so this must never render as a success. A user
   * who reads "Ingested" against a file the appliance never received may
   * delete their only copy.
   */
  | { state: "not-sent"; reason: string };

export interface DocumentProgress {
  id: string;
  filename: string;
  stage: Stage;
}

/**
 * WP-V4a — operator-entered photo details for a batch (`process_and_send`'s
 * `request.media`). Mirrors the Rust `MediaContext`; every field optional.
 * Descriptive only: the appliance reads each photo's own EXIF itself.
 */
export interface MediaContext {
  case_number?: string;
  camera_label?: string;
  /** IANA name ("America/Toronto") or fixed offset ("-04:00"). */
  timezone?: string;
  /** Seconds to ADD to the camera's clock to get the true time. */
  clock_offset_s?: number;
}

/** Is this stage a success the user should see as such? */
export function isSuccess(stage: Stage): boolean {
  if (stage.state === "ingested") {
    return stage.outcome !== "rejected" && stage.status !== "failed" && stage.status !== "stalled";
  }
  return false;
}

/** Is the appliance finished with this document? */
export function isTerminal(stage: Stage): boolean {
  return (
    stage.state === "ingested" ||
    stage.state === "rejected" ||
    stage.state === "not-sent"
  );
}

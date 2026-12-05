/**
 * Kuloko Prep's status model — what each row says, how rows are counted, and
 * which filter they fall under. Moved VERBATIM from the standalone Prep
 * window's App.tsx when Prep moved into the Documents screen: the honesty
 * rules live here ("Sent" is not "Ingested", fallback is a success, the
 * appliance's reasons are shown verbatim), and they are logic, not styling.
 * Only the presentation was rewritten (PrepPanel.tsx).
 */

import type {
  DocumentProgress,
  FileRow,
  MediaContext,
  RegisterMatch,
  Stage,
  VideoPhase,
} from "../types/contract";

/** Video types (the sidecar's `_VIDEO_EXTENSIONS`). */
export function isVideo(filename: string): boolean {
  return /\.(mp4|avi|mov|mkv|webm)$/i.test(filename);
}

/** What a row says while a video is on each step of its preparation. */
export const VIDEO_PHASE_LABEL: Record<VideoPhase, string> = {
  transcribing: "Transcribing on this computer…",
  scenes: "Finding scene changes…",
  scanning: "Looking for movement and faces…",
  "reading-text": "Reading on-screen text…",
  describing: "Describing frames on this computer…",
};

/** A sent video whose frames this computer described. True even when some
 *  were left over (a slow GPU, a model error): the appliance does those. */
const DESCRIBED_HERE =
  "Frames described on this computer. The appliance describes any it missed, then indexes the video.";

// ---- WP-V4a: photo details ------------------------------------------------

/** Photo types the appliance reads capture context from (server's
 *  MEDIA_IMAGE_EXTENSIONS, Rust's `is_photo`). */
export function isPhoto(filename: string): boolean {
  return /\.(png|jpe?g)$/i.test(filename);
}

/** This computer's IANA time zone, or "" when the runtime won't say. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
}

/** Suggestions only; any IANA name or ±HH:MM offset may be typed. */
export const COMMON_TIME_ZONES = [
  "America/St_Johns", "America/Halifax", "America/Toronto", "America/Winnipeg",
  "America/Regina", "America/Edmonton", "America/Vancouver", "America/Whitehorse",
  "UTC",
];

/**
 * The form's raw strings → the `media` block, or null when nothing was
 * entered. Clock correction is typed in minutes and sent in seconds; a
 * non-integer is dropped (the form blocks submit on it anyway).
 */
export function mediaContextFrom(form: {
  caseNumber: string;
  cameraLabel: string;
  timezone: string;
  clockMinutes: string;
}): MediaContext | null {
  const ctx: MediaContext = {};
  if (form.caseNumber.trim()) ctx.case_number = form.caseNumber.trim();
  if (form.cameraLabel.trim()) ctx.camera_label = form.cameraLabel.trim();
  if (form.timezone.trim()) ctx.timezone = form.timezone.trim();
  const minutes = form.clockMinutes.trim();
  if (/^[+-]?\d{1,5}$/.test(minutes) && Number(minutes) !== 0) {
    ctx.clock_offset_s = Number(minutes) * 60;
  }
  return Object.keys(ctx).length > 0 ? ctx : null;
}

/** UX1-β locked wording, verbatim — identical to the direct-upload path's. */
export const NO_CONTENT_WORDING =
  "No extractable text — this document won't be searchable.";

export type Filter = "all" | "ready" | "working" | "done" | "attention";

/**
 * How many rows are put in the DOM at once.
 *
 * Not a display preference — a performance ceiling. Every row is a subtree
 * React reconciles on every render, and a mailbox expands to thousands. At
 * 2,619 rows the UI set the pace of the whole batch: 19 documents in 30
 * seconds, against a pipeline that submits one in 13 ms.
 *
 * A windowing library is the better answer and a bigger change. Until then
 * this caps the cost, and the hidden count is always stated — the filter
 * chips and group headings count every row, so a truncated list is never
 * presented as a complete one.
 */
export const MAX_RENDERED_ROWS = 400;

export type Tone = "good" | "warn" | "bad" | "busy" | "idle";

export interface Described {
  tone: Tone;
  label: string;
  detail?: string;
  /** Only set when the detail says something the status does not. */
  detailTone?: "warn" | "bad";
  /** Nothing will be sent for this row, and that is a problem: dimmed, and
   *  counted among the failures. */
  blocked?: boolean;
  /** A container waiting to be opened. Nothing will be sent for this row
   *  either, but it is an action outstanding rather than a problem — so it is
   *  neither dimmed nor counted as a failure. */
  container?: boolean;
}

/**
 * What one row says. The whole of the product's honesty rules lives here.
 */
/** What the user is told when this computer couldn't prepare a file: the
 *  appliance does the work instead, which for a video is many times longer. */
function fellBackDetail(file: FileRow, localFailure?: string): string {
  const head = isVideo(file.filename)
    ? "Couldn’t prepare this video on your computer, so the appliance is processing all of it. That takes much longer than usual."
    : "Couldn’t prepare this file on your computer, so the appliance is processing it.";
  return localFailure ? `${head} Reason: ${localFailure}` : head;
}

/**
 * `localFailure`: why this computer couldn't prepare the file, when it
 * couldn't (store.ts `RowProgress.local_failure`). It outlives the
 * `parse-failed` stage, so later stages can still say the work moved to the
 * appliance.
 *
 * `describedHere`: a video whose frames this computer described (it went
 * through the `describing` step; store.ts `RowProgress.described_here`).
 */
export function describe(
  file: FileRow,
  stage?: Stage,
  localFailure?: string,
  describedHere = false,
): Described {
  if (!stage) {
    // Pre-flight. Everything here comes from the appliance's published policy
    // by way of the backend; the app decides nothing and re-derives nothing.

    // A container is blocked, but it is NOT a problem — it is the one row on
    // screen with something left to do. Treating it like an unreadable file
    // was honest and useless: a red cross reading "Will not be sent" says a
    // thing went wrong, when nothing has gone wrong and the user simply has
    // not opened it yet. Same words, wrong severity, and severity is what the
    // eye reads first.
    //
    // So: neutral tone, no cross, and the label names the state rather than
    // the consequence. The consequence is still there in the detail line, and
    // the Open button is right next to it.
    if (file.is_container) {
      return {
        tone: "idle",
        label: "Not sent on its own",
        detail: file.blocked ?? undefined,
        // Deliberately NOT `blocked`. That flag dims the row and counts it
        // among the failures; neither is true of a container waiting to be
        // opened.
        container: true,
      };
    }

    if (file.blocked) {
      return {
        tone: "bad",
        // "Can't read" is a different kind of answer from "the appliance
        // won't take this": one is about the user's disk, the other about
        // the appliance's policy. The sentence underneath comes from the
        // backend either way.
        label: file.unreadable ? "Can’t read" : "Will not be sent",
        detail: file.blocked,
        blocked: true,
      };
    }
    if (file.same_name_on_appliance.length > 0) {
      // Worded with no hint that the answer could be incomplete. A document in
      // a compartment this user cannot see reports no match, identically to a
      // genuine miss — the hint would be the leak.
      //
      // WP-AC2: no longer a warning. Sending no longer overwrites anything by
      // itself; the review asks, and Keep both is the default (δ).
      return {
        tone: "idle",
        label: "Ready",
        detail: "A document with this name already exists. You’ll choose to replace it or keep both before sending.",
      };
    }
    return { tone: "idle", label: "Ready" };
  }

  switch (stage.state) {
    case "starting":
      // Busy, not idle: something IS happening, just not to this file yet.
      return {
        tone: "busy",
        label: "Starting up…",
        detail: "Loading the document models on this computer. The first batch after sign-in takes longest.",
      };
    case "queued":
      return { tone: "idle", label: "Queued" };
    case "hashing":
      return { tone: "busy", label: "Reading…" };
    case "requesting-token":
      return { tone: "busy", label: "Checking classification…" };
    case "parsing": {
      // A bare "Preparing…" is fine for a document that takes seconds. For
      // transcription it is four minutes of silence, which is exactly what a
      // frozen app looks like — and a user who thinks the app has frozen kills
      // it, which on a batch of evidence is worse than the wait.
      //
      // Elapsed against the recording's LENGTH, never a percentage: work
      // outruns the audio (301 s for 237 s on the measured sample), so a bar
      // would sit at 100% and then keep going, which is worse than no bar.
      if (stage.elapsed_seconds === null) {
        return { tone: "busy", label: "Preparing on this computer…" };
      }
      const elapsed = clock(stage.elapsed_seconds);
      // A video names its step: a minute of "Transcribing" while it is in
      // fact reading on-screen text reads as stuck. Elapsed covers the whole
      // video, not the step.
      const phase = stage.phase ? VIDEO_PHASE_LABEL[stage.phase] : undefined;
      if (phase && stage.phase !== "transcribing") {
        return {
          tone: "busy",
          label: phase,
          detail:
            stage.total_seconds !== null
              ? `${elapsed} so far, for ${clock(stage.total_seconds)} of video.`
              : `${elapsed} so far.`,
        };
      }
      return {
        tone: "busy",
        label: "Transcribing on this computer…",
        detail:
          stage.total_seconds !== null
            // "recording": audio or, since WP-PV1, a video's soundtrack.
            ? `${elapsed} so far, for ${clock(stage.total_seconds)} of recording. Transcription takes roughly as long as the recording.`
            : `${elapsed} so far.`,
      };
    }
    case "sending":
      return localFailure
        ? { tone: "busy", label: "Sending…", detail: fellBackDetail(file, localFailure) }
        : { tone: "busy", label: "Sending…" };

    case "parse-failed":
      // Not a failure the user can act on, and not a lost document: the source
      // goes up alone and the appliance parses it.
      return { tone: "busy", label: "Sending…", detail: fellBackDetail(file, stage.reason) };

    case "sent":
      // NOT a success tone and NOT a finished one. The appliance has the
      // bytes; it has not finished with them.
      //
      // A fallback must say so here too. It once read exactly like a send
      // the workstation had prepared, so a video whose local transcription
      // failed ("ffmpeg is not on PATH") looked normal while the appliance
      // spent half an hour on what the workstation should have done.
      if (stage.outcome === "accepted-fallback") {
        return {
          tone: "busy",
          label: "Sent — appliance preparing",
          detail: fellBackDetail(file, localFailure ?? stage.reason ?? undefined),
          detailTone: "warn",
        };
      }
      if (isVideo(file.filename)) {
        // A video's wait on the appliance is minutes, not seconds: each frame
        // is described by the vision model before the text is indexed -
        // unless this computer described them (video profile v3).
        return {
          tone: "busy",
          label: "Sent — waiting",
          detail: describedHere
            ? DESCRIBED_HERE
            : "The appliance is describing the video’s frames, then indexing it. This can take a few minutes.",
        };
      }
      return { tone: "busy", label: "Sent — waiting" };

    case "sent-video": {
      // Where the video is with the appliance's video worker. No position
      // and no count: those would tell this user that other people uploaded
      // videos, possibly ones they may not know exist (D4).
      const queued = stage.step === "queued";
      const fellBack = stage.outcome === "accepted-fallback";
      const where = queued
        ? "Waiting its turn: the appliance prepares one video at a time."
        : fellBack
          ? "The appliance is preparing the whole video, then it will be indexed."
          : describedHere
            ? DESCRIBED_HERE
            : "The appliance is describing the video’s frames, then it will be indexed.";
      return {
        tone: "busy",
        label: queued ? "Sent — waiting its turn" : "Sent — appliance preparing",
        detail: fellBack ? `${where} ${fellBackDetail(file, localFailure ?? stage.reason ?? undefined)}` : where,
        detailTone: fellBack ? "warn" : undefined,
      };
    }

    case "ingested": {
      const bad = stage.status === "failed" || stage.status === "stalled";
      if (bad) {
        return {
          tone: "bad",
          label: stage.status === "failed" ? "Not ingested" : "Stalled",
          detail: stage.reason ?? undefined,
        };
      }
      // Fallback is a success. Amber, still "Ingested", with the reason.
      if (stage.outcome === "accepted-fallback") {
        return {
          tone: "warn",
          label: "Ingested",
          // This computer's own reason first: the appliance's ("No
          // pre-extraction was supplied") only restates that nothing came.
          detail: localFailure
            ? `Prepared by the appliance — this computer couldn’t: ${localFailure}`
            : stage.reason
              ? `The appliance chose to process this one itself: ${stage.reason}`
              : "The appliance chose to process this one itself.",
        };
      }
      if (stage.status === "skipped_empty") {
        // The Documents screen's locked wording (WP-UX2 §3-δ item 6), now
        // that Prep lives on that screen: a warning, never "failed".
        return { tone: "warn", label: "Ingested", detail: NO_CONTENT_WORDING };
      }
      return { tone: "good", label: "Ingested" };
    }

    case "rejected":
      // The appliance's reason, verbatim. This app does not explain, soften or
      // second-guess a decision it did not make.
      return { tone: "bad", label: "Refused", detail: stage.reason };

    case "not-sent":
      // Nothing was transmitted. Must not read as any kind of success.
      return { tone: "bad", label: "Not sent", detail: stage.reason, blocked: true };
  }
}

/**
 * Does this row belong under `filter`?
 *
 * `described` may be passed in when the caller already has it. `tally` walks
 * every file and asks about every filter, so recomputing `describe` per
 * question made it five calls per file — on a 2,619-row list, per render, for
 * every one of ~13,000 progress events. The DRY win of routing the counts
 * through here was real; paying for it five times over was not.
 */
export function matches(
  filter: Filter,
  file: FileRow,
  stage?: Stage,
  described?: Described,
): boolean {
  const d = described ?? describe(file, stage);
  switch (filter) {
    case "all":
      return true;
    case "ready":
      // A container is not ready — nothing about it is sendable until it has
      // been opened — but it is not blocked either. It counts as neither, and
      // `counts.containers` is what the header reports instead.
      return !stage && !d.blocked && !d.container;
    case "working":
      return d.tone === "busy";
    case "done":
      return stage?.state === "ingested" && d.tone !== "bad";
    case "attention":
      return d.tone === "bad" || d.tone === "warn" || Boolean(d.detailTone);
  }
}

export function tally(
  files: FileRow[],
  progress: Record<string, DocumentProgress & { local_failure?: string }>,
) {
  let ready = 0;
  let blocked = 0;
  /** Containers still to open. An outstanding action, never a failure. */
  let containers = 0;
  let working = 0;
  let done = 0;
  let attention = 0;
  let finished = 0;

  // The end-of-run breakdown. Deliberately three buckets and not two: a
  // document the appliance chose to parse itself IS ingested and must be
  // counted as such, but the user should still see that it happened.
  let cleanlyIngested = 0;
  let fellBack = 0;
  let notIngested = 0;

  for (const file of files) {
    const stage = progress[file.id]?.stage;
    const d = describe(file, stage, progress[file.id]?.local_failure);

    // Counted through `matches`, not through a second copy of its predicates —
    // the filter chips and these counts have to agree, and a chip reading
    // "Attention 3" that then shows two rows is the kind of small dishonesty
    // this UI cannot afford.
    //
    // `d` is passed in so the one `describe` above serves all five questions.
    if (d.blocked) blocked += 1;
    if (d.container) containers += 1;
    if (matches("ready", file, stage, d)) ready += 1;
    if (matches("working", file, stage, d)) working += 1;
    if (matches("done", file, stage, d)) done += 1;
    if (matches("attention", file, stage, d)) attention += 1;
    if (stage && (stage.state === "ingested" || stage.state === "rejected" || stage.state === "not-sent"))
      finished += 1;

    if (stage?.state === "ingested" && d.tone !== "bad") {
      if (stage.outcome === "accepted-fallback") fellBack += 1;
      else cleanlyIngested += 1;
    } else if (
      stage &&
      (stage.state === "rejected" ||
        stage.state === "not-sent" ||
        (stage.state === "ingested" && d.tone === "bad"))
    ) {
      notIngested += 1;
    }
  }
  return {
    ready,
    blocked,
    containers,
    working,
    done,
    attention,
    finished,
    cleanlyIngested,
    fellBack,
    notIngested,
  };
}

// ---- WP-AC2: Replace it / Keep both (δ, ε) --------------------------------

/**
 * One row's answer to "A document named X already exists": `null` is Keep
 * both (a new document — the default, because a mistaken replace destroys and
 * a mistaken keep is undone with one purge); a string is the IDENTITY of the
 * visible document to replace.
 */
export type ReplaceChoice = string | null;

/** Rows the review must ask about: sendable, with a visible same-name match. */
export function rowsWithSameName(files: FileRow[]): FileRow[] {
  return files.filter(
    (f) => !f.blocked && !f.is_container && f.same_name_on_appliance.length > 0,
  );
}

/**
 * The `replacements` map the backend takes: row id → identity, for the rows
 * the user chose to replace. Rows on Keep both are simply absent. A choice
 * that is not among that row's own matches is dropped rather than sent.
 */
export function replacementsFrom(
  files: FileRow[],
  choices: Record<string, ReplaceChoice>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of files) {
    const target = choices[f.id];
    if (target && f.same_name_on_appliance.some((m) => m.document === target)) {
      out[f.id] = target;
    }
  }
  return out;
}

/**
 * ε: the level a replace defaults to is the target's current level. A batch
 * has one level, so the default applies only when every chosen target sits at
 * the same rank and the user may assign it; otherwise `null` and the review
 * keeps what it had (and says why). Lower still needs the downgrade right,
 * which the appliance enforces at the token — not decided here.
 */
export function replaceDefaultRank(
  files: FileRow[],
  choices: Record<string, ReplaceChoice>,
  assignableRanks: number[],
): number | null {
  const ranks = new Set<number>();
  for (const f of files) {
    const target = choices[f.id];
    const match = target ? f.same_name_on_appliance.find((m) => m.document === target) : undefined;
    if (match) ranks.add(match.level.rank);
  }
  if (ranks.size !== 1) return null;
  const [rank] = [...ranks];
  return assignableRanks.includes(rank) ? rank : null;
}

/** "Protected B · added 4 Nov 2026 · by Cassie" — what tells two matches apart. */
export function describeMatch(m: RegisterMatch): string {
  const parts = [m.level.label];
  if (m.added_at) {
    const when = new Date(m.added_at);
    if (!Number.isNaN(when.getTime())) {
      parts.push(`added ${when.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`);
    }
  }
  if (m.added_by) parts.push(`by ${m.added_by}`);
  return parts.join(" · ");
}

/** Seconds as m:ss — how long a recording is, and how long we have been at it. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

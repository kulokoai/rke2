//! One document, end to end, streaming and memory-only.
//!
//! ```text
//!   path ──▶ hash ──▶ token ──▶ parse (sidecar) ──▶ submit ──▶ poll ──▶ done
//!            (stream)  (appliance)  (in memory)     (stream +   (until
//!                                                    memory)    terminal)
//! ```
//!
//! Nothing here writes a file. There is no staging folder, no `.kprep`
//! container, no temp copy, no local database of document content. The queue
//! is a list of paths; the only document-derived bytes this process holds are
//! one extraction at a time, and they are dropped the moment the upload
//! returns.
//!
//! `process_document` is one document, and `commands::process_and_send` runs
//! `efficiency::default_worker_count()` of them concurrently — physical cores
//! minus one, so a batch never leaves the machine unresponsive. Each worker
//! holds a sidecar across documents and recycles it (`sidecar/worker.rs`),
//! because the per-process startup was 10.5 s against ~3 s of actual parsing.
//!
//! Parallelism is worth it HERE and not everywhere: a container member is an
//! `.eml` that parses in 4 ms, and running those concurrently saves nothing
//! measurable. A folder of 22 real documents was 287 s of genuine CPU, and
//! that divides.
//!
//! ## The two things this stage must never do
//!
//! **It must not judge the output.** No chunking, no empty-document
//! detection, no "cleanup", no normalising, no re-serialising. The bytes the
//! sidecar returned are the bytes that get hashed and the bytes that get
//! uploaded. An empty extraction is submitted like any other and the
//! appliance decides what it means (G-4, G-9).
//!
//! **It must not turn a local problem into a lost document.** A parse failure
//! is not the end of the road: the source is submitted alone, the appliance
//! parses it, and the user sees a success with the reason (G-3). There is no
//! path in this module where a document is dropped because something went
//! wrong on the workstation.

pub mod hash;

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::appliance::client::{ApplianceClient, ApplianceError, SourceBody};
use crate::appliance::types::*;
use crate::session::{Redacted, Session};
use crate::sidecar::process::{Sidecar, SidecarConfig};

/// Where one document's bytes come from.
///
/// The whole point of this enum is how LITTLE of the pipeline it changes.
/// Everything after the bytes are in hand — the hash, the token, the
/// manifest, the submit, the poll — treats a container member as the ordinary
/// single document it is, because that is exactly what it is. A member has its
/// own hash, its own token, its own human-chosen classification and its own
/// row. It does not inherit anything from the container, and the container is
/// never submitted.
#[derive(Debug, Clone)]
pub enum Source {
    /// A file the user selected.
    File { path: PathBuf },
    /// One member of a container the user expanded.
    Member {
        /// The container on disk. Read by the sidecar, never by this side.
        container: PathBuf,
        /// Opaque handle the sidecar's reader understands. NEVER a path.
        entry: String,
        /// Sanitised leaf name — what the appliance records as the filename.
        name: String,
        /// Where it sat inside the container, for provenance.
        raw_name: String,
    },
}

impl Source {
    /// The filename the appliance records.
    pub fn filename(&self) -> String {
        match self {
            Self::File { path } => path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "document".into()),
            Self::Member { name, .. } => name.clone(),
        }
    }

    /// The path the sidecar is pointed at — the file, or its container.
    pub fn path(&self) -> &Path {
        match self {
            Self::File { path } => path,
            Self::Member { container, .. } => container,
        }
    }
}

/// What the user chose in the review modal, for one document.
///
/// Re-confirmed every session. Deliberately not persisted: a new session means
/// freshly fetched permissions, and reusing a previous session's choice would
/// be the app making a security decision.
#[derive(Debug, Clone)]
pub struct Assignment {
    pub classification_rank: i32,
    /// WP-AC4a (contract v3): the label keys chosen; empty = "No compartment change".
    pub label_keys: Vec<Redacted<String>>,
    /// WP-V4a: photo capture context for the batch, already normalised.
    /// Attached to photos only (see `manifest_media`).
    pub media: Option<MediaContext>,
    /// WP-AC2: the identity of the visible document this one replaces, when
    /// the user chose "Replace it" for it in the review. Per document, not per
    /// batch: `process_and_send` sets it on each document's copy of the
    /// batch's assignment. `None` = "Keep both", a new document.
    pub replace: Option<String>,
    /// WP-AC5b (contract v4): the handle of the restricted case the batch
    /// goes into. `None` = "Not restricted". The appliance re-checks
    /// membership at token and submit; a case the operator is not on is the
    /// same 404 as one that does not exist.
    pub case_handle: Option<String>,
}

/// A replace refused by the appliance, as a plain sentence.
///
/// The appliance answers a replace it will not do with a terse `detail`
/// ("document not found" for a target that is hidden or gone — uniform, D4 —
/// and "under legal hold" for a held one). Those are API words; the row says
/// what happened and what to do. Anything else (the 422 "same file type"
/// sentence, a level refusal) is already a sentence and is shown verbatim.
///
/// "No longer available" is the same for hidden and deleted, exactly as the
/// appliance's 404 is: the user saw the target a moment ago, and the wording
/// must not say which of the two it became.
pub fn replace_refusal(reason: String) -> String {
    const AGAIN: &str = "Send it again and choose Keep both to add it as a new document.";
    match reason.trim().to_ascii_lowercase().as_str() {
        "document not found" => format!(
            "The document you chose to replace is no longer available, so this file was not added. {AGAIN}"
        ),
        "under legal hold" => format!(
            "The document you chose to replace is under legal hold and cannot be replaced, so this file was not added. {AGAIN}"
        ),
        _ => reason,
    }
}

/// The `media` block for one document's manifest: the batch's context for
/// a photo, nothing for any other type.
pub fn manifest_media(filename: &str, assignment: &Assignment) -> Option<MediaContext> {
    if is_photo(filename) {
        assignment.media.clone()
    } else {
        None
    }
}

/// Where a document is in the pipeline. Rendered per-row in the UI.
///
/// Note that `Sent` and `Ingested` are separate states, and the UI must make
/// them look different. `Sent` means the appliance took custody of the bytes;
/// chunking, embedding and the write into the classification's collection all
/// happen afterwards and can still fail. Showing "Done" at `Sent` would be
/// lying to a user who may then delete their only copy.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum Stage {
    /// Waiting for this computer's parse worker to finish loading its models.
    /// The first batch after sign-in can wait most of a minute here (Whisper
    /// alone is 1.5 GB), and a row that still reads "Ready" through that
    /// looks exactly like a hung app.
    Starting,
    Queued,
    Hashing,
    RequestingToken,
    /// Being parsed on this workstation.
    ///
    /// Carries elapsed time for the one conversion long enough to look like a
    /// hang. Transcription runs at roughly realtime — measured 237 s of audio
    /// in 192 s — so a four-minute recording is four minutes during which a
    /// bare "Preparing…" is indistinguishable from a frozen app, and a user
    /// who believes the app has frozen kills it.
    ///
    /// Both fields are `None` for an ordinary document, which finishes in
    /// seconds and needs no clock. `total_seconds` is the audio's DURATION,
    /// not a prediction of when the parse ends: elapsed may legitimately
    /// exceed it, and the UI must not present it as a percentage complete.
    ///
    /// `phase` names the step a video is on (`VIDEO_PHASES`), so a minute of
    /// work reads as steps rather than one long "Transcribing". `None` for
    /// everything else.
    Parsing {
        elapsed_seconds: Option<u64>,
        total_seconds: Option<u64>,
        phase: Option<String>,
    },
    Sending,
    /// Sent, and a VIDEO the appliance's video worker still has: `step` is
    /// `"queued"` (waiting its turn; it prepares one video at a time) or
    /// `"preparing"`. Same meaning as `Sent` otherwise - NOT done. Without
    /// it a video queued behind a feature film read "Sent — waiting" for an
    /// hour and a half with no reason given.
    SentVideo {
        document_id: String,
        outcome: Outcome,
        reason: Option<String>,
        step: String,
    },
    /// The appliance has the package and gave a verdict. NOT done.
    Sent {
        document_id: String,
        outcome: Outcome,
        reason: Option<String>,
    },
    /// A terminal state from the appliance's ingest pipeline. Done.
    Ingested {
        document_id: String,
        outcome: Outcome,
        status: IngestStatus,
        reason: Option<String>,
    },
    /// The local parse failed. NOT a lost document — `Sending` follows with
    /// no extraction, and the outcome will be `accepted-fallback`.
    ParseFailed {
        reason: String,
    },
    /// The appliance refused. The only genuine failure.
    Rejected {
        reason: String,
    },
    /// Never sent, and why — the appliance does not accept this type, the file
    /// is over the appliance's size limit, or it could not be read.
    ///
    /// Distinct from every other state here because nothing was transmitted.
    /// It must not be renderable as any kind of success: a user who reads
    /// "Ingested" against a file the appliance never received may delete their
    /// only copy.
    NotSent {
        reason: String,
    },
}

/// The steps of a video's preparation the sidecar reports
/// (`kuloko_video.PHASES`). A fixed vocabulary: anything else in a progress
/// frame's `stage` is dropped rather than forwarded to the screen.
pub const VIDEO_PHASES: &[&str] =
    &["transcribing", "scenes", "scanning", "reading-text", "describing"];

fn video_phase(stage: &str) -> Option<String> {
    VIDEO_PHASES.contains(&stage).then(|| stage.to_string())
}

/// Progress for one document. `path` never leaves the backend; the frontend
/// gets `filename` only.
#[derive(Debug, Clone, Serialize)]
pub struct DocumentProgress {
    pub id: String,
    pub filename: String,
    pub stage: Stage,
}

/// Run one document all the way through.
///
/// `report` is called at each stage transition so the UI can show honest
/// per-file status.
pub async fn process_document(
    source: &Source,
    assignment: &Assignment,
    session: &Session,
    client: &ApplianceClient,
    sidecar_config: &SidecarConfig,
    build_id: &str,
    job_id: &str,
    held: Option<&mut Sidecar>,
    mut report: impl FnMut(Stage),
) -> Result<Stage, ApplianceError> {
    let filename = source.filename();

    // --- hash ------------------------------------------------------------
    //
    // A file is hashed by streaming it in constant memory. A member has to be
    // read first — it is the sidecar that understands the container — and the
    // bytes it returns are THE source: the appliance retains exactly these,
    // and the hash the token is bound to covers exactly these. Hashing the
    // container instead would bind the token to the wrong document entirely.
    report(Stage::Hashing);
    let mut member_bytes: Option<Vec<u8>> = None;
    // A container's members share ONE sidecar, passed in by the caller. The
    // first member's read triggers a single walk of the container; every
    // member after it is a lookup. Re-opening per member made this O(n²) — a
    // measured 5.4 s walk, twice per member, is roughly eight hours on a
    // 2,619-member mailbox — and raced Outlook's byte-range locks 5,238 times.
    let mut held = held;
    let (source_sha256, source_len) = match source {
        Source::File { path } => hash::sha256_file(path)
            .await
            .map_err(|e| ApplianceError::Other(format!("Couldn't read this file: {e}")))?,
        Source::Member { container, entry, .. } => {
            let sidecar = held
                .as_deref_mut()
                .ok_or_else(|| ApplianceError::Other("no container session".into()))?;
            let bytes = sidecar
                .read_member(container, entry)
                .await
                .map_err(|e| ApplianceError::Other(e.to_string()))?;
            let digest = hash::sha256_bytes(&bytes);
            let len = bytes.len() as u64;
            member_bytes = Some(bytes);
            (digest, len)
        }
    };

    // --- token -----------------------------------------------------------
    //
    // The appliance re-validates the classification choice here, applying
    // exactly the rules it would apply to the same choice made through the web
    // upload form. A refusal is the appliance's decision and its wording is
    // shown verbatim.
    report(Stage::RequestingToken);
    let token = match client
        .token(&TokenRequest {
            source_sha256: source_sha256.clone(),
            filename: filename.clone(),
            classification_rank: assignment.classification_rank,
            label_keys: assignment.label_keys.clone(),
            replace: assignment.replace.clone(),
            case_handle: assignment.case_handle.clone(),
        })
        .await
    {
        Ok(response) => response.token,
        Err(ApplianceError::Refused(reason)) => {
            // One file's classification being refused must not stop the batch.
            let reason = if assignment.replace.is_some() { replace_refusal(reason) } else { reason };
            return Ok(Stage::Rejected { reason });
        }
        Err(other) => return Err(other),
    };

    // --- parse -----------------------------------------------------------
    //
    // A failure here is expected, survivable, and NOT a lost document. The
    // extraction simply becomes `None` and the appliance parses the original.
    report(Stage::Parsing {
        elapsed_seconds: None,
        total_seconds: None,
        phase: None,
    });
    let profile = &session.extraction_profile().options;
    // `report` is borrowed for the length of the parse rather than moved, so
    // it is still usable for the stages that follow.
    let reporter = &mut report;
    let extraction = match parse_one(
        source,
        profile,
        source_len,
        sidecar_config,
        held.as_deref_mut(),
        |progress| {
            reporter(Stage::Parsing {
                elapsed_seconds: Some(progress.done),
                total_seconds: progress.total,
                phase: video_phase(&progress.stage),
            })
        },
    )
    .await
    {
        Ok(extraction) => Some(extraction),
        Err(e) => {
            // The path is deliberately absent from this message and from the
            // log line: the error text comes from Docling and names the
            // failure mode, not the content.
            tracing::warn!(error = %e, "local extraction failed — sending source only");
            report(Stage::ParseFailed {
                reason: e.to_string(),
            });
            None
        }
    };

    // --- submit ----------------------------------------------------------
    report(Stage::Sending);
    let (extraction_part, extraction_sha256, docling_version, profile_hash, ocr_pass) =
        match extraction {
            Some(e) => {
                let digest = hash::sha256_bytes(&e.bytes);
                (
                    Some((e.bytes, e.media_type)),
                    Some(digest),
                    Some(e.docling_version),
                    Some(e.profile_hash),
                    Some(e.ocr_pass),
                )
            }
            None => (None, None, None, None, None),
        };

    let manifest = Manifest {
        schema: MANIFEST_SCHEMA,
        job_id: job_id.to_string(),
        filename: filename.clone(),
        source_sha256,
        extraction_sha256,
        docling_version,
        profile_hash,
        ocr_pass,
        build_id: build_id.to_string(),
        token,
        label_keys: assignment.label_keys.clone(),
        classification_rank: assignment.classification_rank,
        prepared_at: chrono::Utc::now().to_rfc3339(),
        media: manifest_media(&filename, assignment),
        location: None,
        location_kind: None,
    };
    let mut manifest = manifest;
    if member_bytes.is_none() {
        let (location, kind) = crate::originals::recorded_location(source.path());
        manifest.location = Some(location);
        manifest.location_kind = Some(kind);
    }

    // A member's bytes are already in hand from the hash step and go up from
    // memory; a file streams from disk. `member_bytes` is moved here, so the
    // member's source exists in exactly one place and is dropped with it.
    let body = match member_bytes {
        Some(bytes) => SourceBody::Bytes(bytes),
        None => SourceBody::File { path: source.path(), len: source_len },
    };
    let response = client.submit(&manifest, body, extraction_part).await?;
    // The extraction is dropped here. It never touched disk and never will.

    if response.outcome == Outcome::Rejected {
        let reason = response
            .reason
            .unwrap_or_else(|| "The appliance refused this document.".into());
        // A replace target can become hidden or held between token and
        // submit; the appliance then rejects with the same terse words.
        let reason = if assignment.replace.is_some() { replace_refusal(reason) } else { reason };
        return Ok(Stage::Rejected { reason });
    }

    Ok(Stage::Sent {
        document_id: response.document_id,
        outcome: response.outcome,
        reason: response.reason,
    })
}

/// Spawn a sidecar, convert one document, shut it down.
///
/// Phase 1's one-process-per-document containment: a runaway allocation or a
/// hang kills only this child. Phase 2 replaces this function with a checkout
/// from a pool of long-lived workers recycled every N documents — the
/// containment property survives, and the ~7 s interpreter and model-load cost
/// stops being paid per file.
async fn parse_one(
    source: &Source,
    profile: &serde_json::Value,
    source_len: u64,
    config: &SidecarConfig,
    held: Option<&mut Sidecar>,
    on_progress: impl FnMut(crate::sidecar::process::Progress),
) -> anyhow::Result<crate::sidecar::process::Extraction> {
    // `source_len` is already known from hashing, so the timeout costs no
    // extra stat and no extra read. Transcription needs it: a flat timeout
    // sized for documents kills an hour of audio just before it finishes.
    match source {
        // A FILE still gets its own process, every time. That is the
        // containment property this design is built on: a parser handed
        // malformed input can request an allocation so large the global
        // allocator aborts, and an abort is uncatchable in-process. One
        // document, one process the OS can reclaim.
        Source::File { path } => match held {
            // A worker was supplied — reuse it rather than paying the
            // interpreter import and model load again. Measured: 10.5 s of
            // startup per process, against ~3 s of actual parsing for a real
            // document. The worker recycles itself every `RECYCLE_AFTER`
            // documents, so containment survives the reuse.
            Some(sidecar) => sidecar.convert(path, profile, source_len, on_progress).await,
            // No worker: spawn one for this document alone. The Phase 1
            // behaviour, kept because it is still correct and is what the
            // tests drive.
            None => {
                let mut sidecar = Sidecar::spawn(config).await?;
                let result = sidecar.convert(path, profile, source_len, on_progress).await;
                sidecar.shutdown().await;
                result
            }
        },
        // A MEMBER reuses the container's session, because the alternative is
        // re-walking the container for every one of them. Containment is
        // weakened deliberately and only this far: a member that kills the
        // sidecar costs the rest of that container's run, not the batch — the
        // caller respawns and continues, and every affected member falls back
        // to the appliance rather than being lost.
        Source::Member { container, entry, .. } => {
            let sidecar = held.ok_or_else(|| anyhow::anyhow!("no container session"))?;
            sidecar.convert_member(container, entry, profile, source_len).await
        }
    }
}

/// List what is inside a container.
///
/// Expanding is not ingesting. Every member comes back as a row that a human
/// classifies individually; nothing is sent as a result of this call.
pub async fn expand_container(
    container: &Path,
    config: &SidecarConfig,
    on_progress: impl FnMut(crate::sidecar::process::Progress),
) -> anyhow::Result<crate::sidecar::process::MemberListing> {
    let mut sidecar = Sidecar::spawn(config).await?;
    let result = sidecar.expand(container, on_progress).await;
    sidecar.shutdown().await;
    result
}

/// One document the appliance has taken custody of but not yet finished with.
#[derive(Debug, Clone)]
pub struct InFlight {
    /// The row id from `inspect_files`, so progress lands on the right row.
    pub id: String,
    pub filename: String,
    pub document_id: String,
}

/// Poll every outstanding document on ONE shared schedule.
///
/// Replaces awaiting `poll_until_ingested` per document, which was the single
/// largest cost in a batch and was pure waiting.
///
/// Measured against the mock: parsing an email is 4 ms and the three network
/// round-trips are 10 ms, but the ingest wait is ~7 s — the appliance's 6 s of
/// work, noticed late because the per-document backoff overshoots it. Awaiting
/// that inline meant a 2,619-member mailbox spent **5.1 hours** idle to do 13
/// seconds of parsing.
///
/// Two changes, both here:
///
///   * **Submission no longer waits.** The caller submits everything first and
///     then calls this once. The client stops being the bottleneck; whatever
///     remains is the appliance's own ingest rate.
///
///   * **One ticker, not one per document.** A batch costs one round of
///     requests per interval rather than one per document per interval, and a
///     document that finished during the interval is noticed on the next tick
///     rather than on its own private backoff.
///
/// Still backs off 1s → 10s, for the same reason it always did: the appliance
/// is the box this product exists to relieve, and hammering it while it works
/// is rude.
pub async fn poll_outstanding(
    client: &ApplianceClient,
    mut outstanding: Vec<InFlight>,
    mut report: impl FnMut(&InFlight, Stage),
) {
    let mut delay = std::time::Duration::from_secs(1);
    const MAX_DELAY: std::time::Duration = std::time::Duration::from_secs(10);
    // The last video step reported per document, so a step is reported once
    // when it changes, not on every poll.
    let mut video_step: std::collections::HashMap<String, String> = Default::default();

    while !outstanding.is_empty() {
        let mut still_waiting = Vec::with_capacity(outstanding.len());

        for entry in outstanding.drain(..) {
            match client.status(&entry.document_id).await {
                Ok(status) if !status.status.is_terminal() && status.video.is_some() => {
                    let step = status.video.clone().unwrap_or_default();
                    if video_step.get(&entry.document_id) != Some(&step) {
                        video_step.insert(entry.document_id.clone(), step.clone());
                        report(
                            &entry,
                            Stage::SentVideo {
                                document_id: entry.document_id.clone(),
                                outcome: status.outcome,
                                reason: status.fallback_reason,
                                step,
                            },
                        );
                    }
                    still_waiting.push(entry);
                }
                Ok(status) if status.status.is_terminal() => {
                    report(
                        &entry,
                        Stage::Ingested {
                            document_id: entry.document_id.clone(),
                            outcome: status.outcome,
                            status: status.status,
                            reason: status.fallback_reason,
                        },
                    );
                }
                Ok(_) => still_waiting.push(entry),
                // A transport error is not a verdict. The document is still
                // with the appliance; keep asking rather than inventing an
                // outcome for it.
                Err(e) => {
                    tracing::warn!(error = %e, "status poll failed; will retry");
                    still_waiting.push(entry);
                }
            }
        }

        outstanding = still_waiting;
        if outstanding.is_empty() {
            break;
        }
        tokio::time::sleep(delay).await;
        delay = (delay * 2).min(MAX_DELAY);
    }
}

/// Poll until the appliance reports a terminal ingest state.
///
/// This is the other half of the honesty rule. `submit` returning a verdict
/// means the appliance took custody; it does not mean the document is in the
/// collection. The UI stays on `Sent` until this resolves.
pub async fn poll_until_ingested(
    client: &ApplianceClient,
    document_id: &str,
    mut report: impl FnMut(Stage),
) -> Result<Stage, ApplianceError> {
    // Backs off from 1s to 10s. The spike measured seconds-per-page for PDFs
    // on the appliance side too, so a large document can legitimately take
    // minutes; hammering the endpoint every second for all of it is rude to a
    // box that is already the bottleneck this product exists to relieve.
    let mut delay = std::time::Duration::from_secs(1);
    const MAX_DELAY: std::time::Duration = std::time::Duration::from_secs(10);
    let mut last_step: Option<String> = None;

    loop {
        let status = client.status(document_id).await?;
        if status.status.is_terminal() {
            let stage = Stage::Ingested {
                document_id: document_id.to_string(),
                outcome: status.outcome,
                status: status.status,
                reason: status.fallback_reason,
            };
            report(stage.clone());
            return Ok(stage);
        }
        if status.video.is_some() && status.video != last_step {
            last_step = status.video.clone();
            report(Stage::SentVideo {
                document_id: document_id.to_string(),
                outcome: status.outcome,
                reason: status.fallback_reason,
                step: status.video.unwrap_or_default(),
            });
        }
        tokio::time::sleep(delay).await;
        delay = (delay * 2).min(MAX_DELAY);
    }
}

/// One file the user selected, with the reason it cannot be sent, if any.
#[derive(Debug, Clone)]
pub struct QueuedFile {
    /// The SAME id `inspect_files` gave this file's `FileRow`.
    ///
    /// Correlation, and it has to be exact. The UI shows one row per document
    /// whose right-hand side changes as it moves through the pipeline, so a
    /// progress event has to find the row it belongs to. Matching on filename
    /// would work right up until someone selects two files with the same name
    /// from different folders — which, given the duplicate-filename warning
    /// exists precisely because that happens, is a matter of time.
    pub id: String,
    /// A selected file, or one member of an expanded container. The queue does
    /// not distinguish them beyond this: a member is a document.
    pub source: Source,
    /// `None` means send it. `Some(reason)` means do not, and tell the user
    /// why, in these words.
    ///
    /// Computed in `inspect_files` from the appliance's published
    /// `accepted_types` and `max_file_bytes` — never from a list of our own.
    pub blocked: Option<String>,
}

/// The queue: paths only, in memory only.
///
/// Not persisted, deliberately. A crash or a sign-out loses it, and the UI
/// says so plainly rather than letting the user discover it. If a send fails
/// mid-batch the remaining paths stay here and are retried; they are never
/// written anywhere, and neither is the user's classification choice.
///
/// ## Why eligibility lives here and not in the UI
///
/// It used to live only in React: `App.tsx` filtered the file list for the
/// button label, and `inspect_files` queued **every** path the user picked.
/// So the button read "Review and process 4 files" and all six were sent —
/// including two the appliance had said it does not accept, which then came
/// back reported as "Ingested".
///
/// A filter that only affects a label is not a filter. What reaches the
/// pipeline has to be decided where the pipeline reads from.
#[derive(Debug, Default)]
pub struct Queue {
    files: Vec<QueuedFile>,
}

impl Queue {
    pub fn set(&mut self, files: Vec<QueuedFile>) {
        self.files = files;
    }

    /// Add to the selection rather than replacing it, so a user can pick
    /// files from more than one folder for the same batch.
    pub fn extend(&mut self, files: Vec<QueuedFile>) {
        self.files.extend(files);
    }

    /// Hand the whole selection to a batch and leave the selection empty.
    ///
    /// THE BATCH OWNS ITS FILES from the moment Process is pressed. Workers
    /// used to pull from the shared selection for the whole run, so files
    /// added (by drag and drop, which was never disabled) while a batch ran
    /// were taken by that batch's workers and sent under ITS classification
    /// and compartment — a second case's evidence filed under the first's.
    /// Taking the selection here makes that impossible, and frees the
    /// selection for the next batch immediately.
    pub fn take_all(&mut self) -> Queue {
        Queue { files: std::mem::take(&mut self.files) }
    }

    /// Take the next file, whether or not it can be sent.
    ///
    /// Blocked files are returned too, so the caller can report them rather
    /// than silently dropping them. A file the user selected that simply
    /// vanishes is its own kind of dishonesty — they are left wondering
    /// whether it went somewhere.
    pub fn take_next(&mut self) -> Option<QueuedFile> {
        if self.files.is_empty() {
            None
        } else {
            Some(self.files.remove(0))
        }
    }

    /// The path behind one row id.
    ///
    /// The only way a caller outside this module learns a path, and it has to
    /// go through an id that is already in the queue. `expand_container` uses
    /// it so the webview never supplies a path of its own — a path accepted
    /// over IPC would be an arbitrary-file-read primitive reachable from the
    /// frontend.
    pub fn path_of(&self, id: &str) -> Option<PathBuf> {
        self.files
            .iter()
            .find(|f| f.id == id)
            .map(|f| f.source.path().to_path_buf())
    }

    /// Swap one entry for the entries it expanded into.
    ///
    /// The container's own entry is REMOVED, not kept alongside its members.
    /// Keeping it would leave a queue that still contains an archive, and a
    /// later Process would submit it whole — the one outcome that cannot be
    /// walked back, because it files every document inside at a single
    /// classification.
    ///
    /// The members land in the container's position so the UI's ordering
    /// matches what the user just opened rather than jumping to the end.
    pub fn replace(&mut self, id: &str, with: Vec<QueuedFile>) {
        match self.files.iter().position(|f| f.id == id) {
            Some(index) => {
                self.files.splice(index..=index, with);
            }
            None => self.files.extend(with),
        }
    }

    /// How many will actually be sent.
    pub fn sendable(&self) -> usize {
        self.files.iter().filter(|f| f.blocked.is_none()).count()
    }

    pub fn remaining(&self) -> usize {
        self.files.len()
    }

    /// (row id, filename) of every file still to be sent, so a batch can show
    /// them waiting before its first worker is free.
    pub fn sendable_rows(&self) -> Vec<(String, String)> {
        self.files
            .iter()
            .filter(|f| f.blocked.is_none())
            .map(|f| (f.id.clone(), f.source.filename()))
            .collect()
    }

    pub fn clear(&mut self) {
        self.files.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn photo_batch(media: Option<MediaContext>) -> Assignment {
        Assignment {
            classification_rank: 1,
            label_keys: Vec::new(),
            media,
            replace: None,
            case_handle: None,
        }
    }

    #[test]
    fn a_refused_replace_reads_as_a_plain_sentence() {
        // WP-AC2: the appliance's 404/409 words become sentences, and the 404
        // wording is one sentence for hidden and gone alike (D4).
        let gone = replace_refusal("document not found".into());
        assert!(gone.starts_with("The document you chose to replace is no longer available"));
        assert!(gone.contains("Keep both"));
        let held = replace_refusal("under legal hold".into());
        assert!(held.contains("under legal hold and cannot be replaced"));
        // Already a sentence: verbatim.
        let other = "A replacement must be the same file type as the document it replaces.";
        assert_eq!(replace_refusal(other.into()), other);
    }

    #[test]
    fn a_new_document_sends_no_replace_key() {
        // Keep both is the absence of the key, not `"replace": null`.
        let keep = TokenRequest {
            source_sha256: "0".repeat(64),
            filename: "report.pdf".into(),
            classification_rank: 1,
            label_keys: Vec::new(),
            replace: None,
            case_handle: None,
        };
        let wire = serde_json::to_value(&keep).unwrap();
        assert!(wire.get("replace").is_none());
        let replace = TokenRequest { replace: Some("report__a1b2c3d4e5f6.pdf".into()), ..keep };
        let wire = serde_json::to_value(&replace).unwrap();
        assert_eq!(wire["replace"], "report__a1b2c3d4e5f6.pdf");
        assert_eq!(wire["filename"], "report.pdf", "the token names the display name");
    }

    #[test]
    fn register_lookup_reads_the_v2_shape() {
        let lookup: RegisterLookup = serde_json::from_value(serde_json::json!({
            "matches": [{
                "document": "report__a1b2c3d4e5f6.pdf",
                "display_name": "report.pdf",
                "level": {"rank": 20, "code": "PB", "label": "Protected B"},
                "added_at": "2026-11-04T10:00:00+00:00",
                "added_by": null
            }]
        }))
        .unwrap();
        assert_eq!(lookup.matches.len(), 1);
        assert_eq!(lookup.matches[0].level.rank, 20);
        assert_eq!(lookup.matches[0].added_by, None);
        // The v1 shape is not read as "no match": it fails, loudly.
        assert!(serde_json::from_value::<RegisterLookup>(serde_json::json!({"exists": true})).is_err());
    }

    fn manifest_for(filename: &str, assignment: &Assignment) -> serde_json::Value {
        let m = Manifest {
            schema: MANIFEST_SCHEMA,
            job_id: "j".into(),
            filename: filename.into(),
            source_sha256: "0".repeat(64),
            extraction_sha256: None,
            docling_version: None,
            profile_hash: None,
            ocr_pass: None,
            build_id: "b".into(),
            token: Redacted::new("t".into()),
            label_keys: Vec::new(),
            classification_rank: assignment.classification_rank,
            prepared_at: "2026-10-19T00:00:00Z".into(),
            media: manifest_media(filename, assignment),
            location: None,
            location_kind: None,
        };
        serde_json::to_value(&m).unwrap()
    }

    #[test]
    fn photo_details_ride_only_on_photos() {
        // WP-V4a: the batch's photo details reach a photo's manifest; a PDF in
        // the same batch carries no `media` key at all, so its manifest is
        // byte-identical to what the appliance received before this change.
        let ctx = MediaContext {
            case_number: Some("26-4471".into()),
            timezone: Some("America/Toronto".into()),
            ..Default::default()
        }
        .normalised();
        let batch = photo_batch(ctx);
        let photo = manifest_for("IMG_0412.JPG", &batch);
        assert_eq!(photo["media"]["case_number"], "26-4471");
        assert_eq!(photo["media"]["timezone"], "America/Toronto");
        assert!(photo["media"].get("camera_label").is_none(), "unset fields are omitted");
        let pdf = manifest_for("report.pdf", &batch);
        assert!(pdf.get("media").is_none(), "non-photos never carry media");
    }

    #[test]
    fn blank_photo_details_send_nothing() {
        let blank = MediaContext {
            case_number: Some("   ".into()),
            camera_label: Some(String::new()),
            timezone: None,
            clock_offset_s: Some(0),
        };
        assert_eq!(blank.normalised(), None);
        let batch = photo_batch(None);
        assert!(manifest_for("scene.png", &batch).get("media").is_none());
    }

    #[test]
    fn photo_types_match_the_appliance() {
        for name in ["a.png", "a.PNG", "a.jpg", "a.JPEG", "dir.v2/b.jpeg"] {
            assert!(is_photo(name), "{name}");
        }
        for name in ["a.pdf", "a.heic", "a.mp4", "jpg", "a.jpg.pdf"] {
            assert!(!is_photo(name), "{name}");
        }
    }

    #[test]
    fn a_fallback_outcome_is_a_success() {
        // The single most important behavioural rule in the product: the app
        // never treats the appliance's decision to re-parse as an error.
        assert!(Outcome::AcceptedFallback.is_success());
        assert!(Outcome::AcceptedBypass.is_success());
        assert!(!Outcome::Rejected.is_success());
    }

    #[test]
    fn sent_is_not_a_terminal_ingest_state() {
        assert!(!IngestStatus::Accumulating.is_terminal());
        for terminal in [
            IngestStatus::Finalized,
            IngestStatus::SkippedEmpty,
            IngestStatus::Failed,
            IngestStatus::Stalled,
        ] {
            assert!(terminal.is_terminal());
        }
    }

    fn sendable(path: &str) -> QueuedFile {
        QueuedFile {
            id: format!("id-{path}"),
            source: Source::File { path: PathBuf::from(path) },
            blocked: None,
        }
    }

    fn blocked(path: &str, reason: &str) -> QueuedFile {
        QueuedFile {
            id: format!("id-{path}"),
            source: Source::File { path: PathBuf::from(path) },
            blocked: Some(reason.to_string()),
        }
    }

    #[test]
    fn the_queue_holds_paths_and_nothing_else() {
        let mut queue = Queue::default();
        queue.set(vec![sendable("a.pdf"), sendable("b.pdf")]);
        assert_eq!(queue.remaining(), 2);
        assert_eq!(
            queue.take_next().map(|f| f.source.path().to_path_buf()),
            Some(PathBuf::from("a.pdf"))
        );
        assert_eq!(queue.remaining(), 1);
        queue.clear();
        assert!(queue.take_next().is_none());
    }

    /// Regression, found by running the app.
    ///
    /// The React file list filtered unsupported types for its button label
    /// while `inspect_files` queued every path the user picked, so a batch of
    /// six with two unsupported files reported "process 4 files" and then processed
    /// all six — the two unsupported ones coming back as "Ingested".
    #[test]
    fn the_queue_knows_which_files_may_not_be_sent() {
        let mut queue = Queue::default();
        queue.set(vec![
            sendable("report.docx"),
            blocked("archive.zip", "The appliance does not accept .zip files."),
            sendable("evidence.xlsx"),
        ]);

        // Three selected, two actually sendable. The count the UI shows has to
        // come from the same place the pipeline reads.
        assert_eq!(queue.remaining(), 3);
        assert_eq!(queue.sendable(), 2);

        // Blocked files are still handed out, so the caller can report them
        // rather than letting one silently vanish from the user's batch.
        let taken: Vec<QueuedFile> = std::iter::from_fn(|| queue.take_next()).collect();
        assert_eq!(taken.len(), 3);
        assert!(taken[0].blocked.is_none());
        assert!(taken[1].blocked.is_some(), "the .zip file must carry its reason");
        assert!(taken[2].blocked.is_none());
    }

    #[test]
    fn a_not_sent_stage_is_distinct_on_the_wire() {
        // The frontend switches on this tag, so it is the thing that decides
        // whether a file the appliance never received can be rendered as any
        // kind of success. Nothing was transmitted; a user who reads "Ingested"
        // here may delete their only copy.
        let wire = |stage: &Stage| {
            serde_json::to_value(stage).unwrap()["state"]
                .as_str()
                .unwrap()
                .to_string()
        };

        let not_sent = wire(&Stage::NotSent {
            reason: "The appliance does not accept .zip files.".into(),
        });
        let sent = wire(&Stage::Sent {
            document_id: "doc-1".into(),
            outcome: Outcome::AcceptedBypass,
            reason: None,
        });

        assert_eq!(not_sent, "not-sent");
        assert_eq!(sent, "sent");
        assert_ne!(not_sent, sent, "the UI must be able to tell these apart");

        // And the reason survives, because "not sent" without "why" is not an
        // answer the user can act on.
        let value = serde_json::to_value(Stage::NotSent {
            reason: "The appliance does not accept .zip files.".into(),
        })
        .unwrap();
        assert!(value["reason"].as_str().unwrap().contains(".zip"));
    }

    #[test]
    fn a_video_with_the_video_worker_says_where_it_is() {
        let v = serde_json::to_value(Stage::SentVideo {
            document_id: "doc-1".into(),
            outcome: Outcome::AcceptedFallback,
            reason: Some("No pre-extraction was supplied.".into()),
            step: "queued".into(),
        })
        .unwrap();
        assert_eq!(v["state"], "sent-video");
        assert_eq!(v["step"], "queued");
        assert_eq!(v["outcome"], "accepted-fallback");
    }

    #[test]
    fn an_appliance_without_the_video_field_still_parses() {
        // Positive control for older appliances: no `video`, no failure.
        let old: crate::appliance::types::StatusResponse = serde_json::from_str(
            r#"{"status":"accumulating","outcome":"accepted-bypass","fallback_reason":null}"#,
        )
        .unwrap();
        assert_eq!(old.video, None);
        let new: crate::appliance::types::StatusResponse = serde_json::from_str(
            r#"{"status":"accumulating","outcome":"accepted-bypass","fallback_reason":null,"video":"preparing"}"#,
        )
        .unwrap();
        assert_eq!(new.video.as_deref(), Some("preparing"));
    }
}

#[cfg(test)]
mod batch_isolation_tests {
    use super::*;

    fn file(id: &str) -> QueuedFile {
        QueuedFile {
            id: id.into(),
            source: Source::File { path: PathBuf::from(format!("C:/case/{id}.pdf")) },
            blocked: None,
        }
    }

    /// A batch owns its files from the moment Process is pressed. Files added
    /// to the selection afterwards — a second case's, dropped while the first
    /// is still running — must never reach the first batch's workers, which
    /// would send them under the first case's classification and compartment.
    #[test]
    fn files_added_after_process_never_join_the_running_batch() {
        let mut selection = Queue::default();
        selection.set(vec![file("case1-a"), file("case1-b")]);

        let mut batch1 = selection.take_all();
        assert_eq!(selection.remaining(), 0, "the selection is free for the next case");

        // Case 2's files arrive while batch 1 is still being worked.
        selection.extend(vec![file("case2-a")]);
        selection.extend(vec![file("case2-b")]);

        let mut taken = Vec::new();
        while let Some(f) = batch1.take_next() {
            taken.push(f.id);
        }
        assert_eq!(taken, ["case1-a", "case1-b"], "batch 1 sends only its own files");

        let mut batch2 = selection.take_all();
        let mut taken2 = Vec::new();
        while let Some(f) = batch2.take_next() {
            taken2.push(f.id);
        }
        assert_eq!(taken2, ["case2-a", "case2-b"], "added files accumulate for the next batch");
    }
}

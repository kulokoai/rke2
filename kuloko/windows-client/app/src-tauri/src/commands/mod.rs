//! The Tauri command surface — the only way the UI reaches the backend.
//!
//! Shaped after MyButler's `commands/document_indexer.rs`: coarse commands
//! that do a whole job, plus events for live per-file status, rather than a
//! chatty API the frontend has to orchestrate.
//!
//! # What crosses this boundary
//!
//! Deliberately little. The frontend gets display text and state; it does not
//! get file paths, tokens, or anything it could use to make a decision the
//! appliance should be making.
//!
//! **Labels (was: compartments) are the sharp edge.** The picker needs their
//! names to render, so names do cross — that is what they are for. What must
//! never cross is a label the appliance did not supply this session, and what must never
//! happen is the frontend caching one. The React store holds them for the life
//! of the session and is cleared on sign-out; `localStorage` and
//! `sessionStorage` are never used for anything, and there is no autocomplete
//! anywhere in the app.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::appliance::client::{ApplianceClient, ApplianceError};
use crate::appliance::types::*;
use crate::pipeline::{self, Assignment, Stage};
use crate::session::{Redacted, Session};
use crate::sidecar::process::{Sidecar, SidecarConfig};
use crate::sidecar::temp::PrivateTempDir;
use crate::state::AppState;
use crate::BUILD_ID;

/// Errors cross to the frontend as plain strings, already written for a user.
///
/// The appliance's own wording is passed through verbatim wherever it gave
/// any: this app is never in the business of explaining, softening, or
/// second-guessing a security decision it did not make.
type CommandResult<T> = Result<T, String>;

fn user_message(error: ApplianceError) -> String {
    error.to_string()
}

// ==========================================================================
// Session
// ==========================================================================

/// What the UI renders after sign-in. A projection of `Bootstrap`, not the
/// whole thing — the frontend has no use for the raw extraction profile
/// options beyond displaying them read-only.
#[derive(Debug, Serialize)]
pub struct SessionSnapshot {
    pub display_name: String,
    pub clearance_label: String,
    pub assignable_classifications: Vec<Classification>,
    /// Rendered as the label picker (contract v3, WP-AC4a: many per
    /// document). Empty means NO picker is rendered at all — not a disabled
    /// one, which would itself disclose that labels exist on this appliance.
    pub assignable_labels: Vec<LabelOption>,
    pub may_assign_labels: bool,
    /// WP-AC5b (contract v4): "Restrict to…" — open restricted cases this
    /// user is on. Empty and `may_create_case` false = no picker at all.
    pub member_cases: Vec<CaseOption>,
    pub may_create_case: bool,
    pub default_classification_rank: i32,
    pub handshake: HandshakeStatus,
    pub handshake_message: String,
    pub may_process: bool,
    /// Shown read-only. Processing options that would change Docling's
    /// behaviour are fixed by the appliance and are not user-selectable.
    pub docling_version: String,
    pub profile_summary: serde_json::Value,
    /// `None` = no ceiling (serialised as null for the frontend).
    pub max_file_bytes: Option<u64>,
    pub accepted_types: Vec<String>,
}

/// A label (was: compartment) as the picker needs it.
///
/// This is the one place a label is deliberately un-redacted, because the UI
/// cannot render an option it cannot read. Everything else about labels —
/// logging, manifests, filenames, error messages — goes through `Redacted`.
/// `visibility` does not cross: the review screen never shows it (δ-8).
#[derive(Debug, Serialize)]
pub struct LabelOption {
    pub key: String,
    pub label: String,
}

#[derive(Debug, Deserialize)]
pub struct SignIn {
    pub appliance_url: String,
    pub username: String,
    pub password: String,
}

/// Sign in, fetch the bootstrap, and run the version handshake.
///
/// All three, in one command, because none of them is useful alone and a
/// half-completed sign-in is a state the UI should never have to model.
#[tauri::command]
pub async fn sign_in(state: State<'_, AppState>, request: SignIn) -> CommandResult<SessionSnapshot> {
    // The administrator's CA, configured at install. Absent for the mock on
    // loopback, which is the only non-HTTPS origin the client permits and only
    // in a debug build.
    let ca = load_configured_ca();

    let client = Arc::new(
        ApplianceClient::new(&request.appliance_url, ca.as_deref()).map_err(|e| e.to_string())?,
    );

    // The password is used once, here. It is not stored, not logged, and the
    // `Redacted` wrapper means it cannot be formatted into a log line even by
    // accident.
    let password = Redacted::new(request.password);
    client
        .login(&request.username, &password)
        .await
        .map_err(user_message)?;
    drop(password);

    establish(&state, client).await
}

/// Attach Prep to the session the user already has from the ported web UI's
/// sign-in page: same client, same cookie jar, no second password prompt.
/// Bootstrap and handshake run exactly as they do after `sign_in`.
#[tauri::command]
pub async fn prep_attach(
    state: State<'_, AppState>,
    proxy: State<'_, Option<Arc<crate::api_proxy::ApiProxy>>>,
) -> CommandResult<SessionSnapshot> {
    let proxy = proxy
        .as_ref()
        .ok_or("No appliance is configured for this workstation.")?;
    let client = Arc::new(ApplianceClient::from_shared(proxy.http.clone(), &proxy.base));
    establish(&state, client).await
}

/// Bootstrap + sidecar probe + version handshake, on an authenticated client.
async fn establish(state: &AppState, client: Arc<ApplianceClient>) -> CommandResult<SessionSnapshot> {
    // A re-attach must not leave the previous session's warm sidecar running.
    state.drop_warm().await;

    let t_bootstrap = std::time::Instant::now();
    let bootstrap = client.bootstrap().await.map_err(user_message)?;
    let bootstrap_ms = t_bootstrap.elapsed().as_millis();

    // --- version handshake ----------------------------------------------
    //
    // The sidecar reports the Docling version it actually has and the hash of
    // the options it would actually apply; the appliance decides whether that
    // is acceptable. The app makes no judgement of its own.
    let temp_dir = Arc::new(PrivateTempDir::create().map_err(|e| e.to_string())?);
    let sidecar_config = configured_sidecar(temp_dir.path().to_path_buf());

    let t_probe = std::time::Instant::now();
    let mut sidecar = Sidecar::spawn(&sidecar_config).await.map_err(|e| e.to_string())?;
    let probe = sidecar
        .probe(&bootstrap.extraction_profile.options)
        .await
        .map_err(|e| e.to_string())?;
    sidecar.shutdown().await;
    let probe_ms = t_probe.elapsed().as_millis();

    tracing::info!(
        docling = %probe.docling_version,
        hardening = ?probe.hardening,
        compute = %probe.compute.as_ref().map(|c| c.to_string()).unwrap_or_else(|| "unreported".into()),
        bootstrap_ms,
        probe_ms,
        "sidecar probed"
    );
    let t_handshake = std::time::Instant::now();

    // A profile this client will not run is reported as `unsupported` without
    // asking the appliance — not because the app is deciding, but because it
    // is reporting a fact about itself: it cannot apply this profile. The
    // appliance still chose the profile; we can only say we cannot run it.
    // See docs/ADR-003-profile-refusal.md.
    let handshake = if let Some(refusal) = &probe.profile_refusal {
        tracing::warn!(reason = %refusal.reason, "refusing the appliance's extraction profile");
        HandshakeResponse {
            status: HandshakeStatus::Unsupported,
            message: refusal.message.clone(),
        }
    } else {
        client
            .handshake(&HandshakeRequest {
                build_id: BUILD_ID.to_string(),
                docling_version: probe.docling_version.clone(),
                profile_hash: probe.profile_hash.clone(),
            })
            .await
            .map_err(user_message)?
    };

    tracing::info!(
        handshake_ms = t_handshake.elapsed().as_millis(),
        status = ?handshake.status,
        "handshake complete"
    );

    // Warm a worker in the background while the user picks files: docling
    // imported and the profile's models loaded, so the FIRST document parses
    // at warm speed. Only when processing is allowed - an unsupported client
    // never parses, so there is nothing to warm. A failed warm-up is not an
    // error: the first batch simply spawns its workers cold, as before.
    if matches!(handshake.status, HandshakeStatus::Ok | HandshakeStatus::UpdateAvailable) {
        let config = sidecar_config.clone();
        let profile = bootstrap.extraction_profile.options.clone();
        let compute_slot = state.compute.clone();
        let handle = tokio::spawn(async move {
            let t = std::time::Instant::now();
            let mut sidecar = match Sidecar::spawn(&config).await {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(error = %e, "warm-up: sidecar did not start; first batch starts cold");
                    return None;
                }
            };
            match sidecar.warm(&profile).await {
                Ok(compute) => {
                    tracing::info!(
                        warm_ms = t.elapsed().as_millis(),
                        compute = %compute.as_ref().map(|c| c.to_string()).unwrap_or_else(|| "unreported".into()),
                        "warm-up: a parse worker is ready"
                    );
                    *compute_slot.lock().unwrap_or_else(|p| p.into_inner()) = compute;
                    Some(sidecar)
                }
                Err(e) => {
                    tracing::warn!(error = %e, "warm-up failed; first batch starts cold");
                    sidecar.shutdown().await;
                    None
                }
            }
        });
        *state.warm.lock().await = Some(handle);
    }

    let session = Arc::new(Session {
        bootstrap,
        handshake: handshake.status,
        handshake_message: handshake.message,
    });

    let snapshot = snapshot_of(&session);

    *state.client.write().await = Some(client);
    *state.session.write().await = Some(session);
    *state.temp_dir.write().await = Some(temp_dir);
    *state.sidecar.write().await = Some(sidecar_config);

    Ok(snapshot)
}

fn snapshot_of(session: &Session) -> SessionSnapshot {
    let b = &session.bootstrap;
    SessionSnapshot {
        display_name: b.user.display_name.clone(),
        clearance_label: b.clearance.label.clone(),
        assignable_classifications: b.assignable_classifications.clone(),
        assignable_labels: b
            .assignable_labels
            .iter()
            .map(|c| LabelOption {
                key: c.key.expose().clone(),
                label: c.label.expose().clone(),
            })
            .collect(),
        may_assign_labels: session.may_assign_labels(),
        member_cases: b
            .member_cases
            .iter()
            .map(|c| CaseOption {
                handle: c.handle.clone(),
                name: c.name.expose().clone(),
            })
            .collect(),
        may_create_case: b.may_create_case,
        default_classification_rank: b.defaults.classification_rank,
        handshake: session.handshake,
        handshake_message: session.handshake_message.clone(),
        may_process: session.may_process(),
        docling_version: b.extraction_profile.docling_version.clone(),
        profile_summary: b.extraction_profile.options.clone(),
        max_file_bytes: b.policy.max_file_bytes,
        accepted_types: b.policy.accepted_types.clone(),
    }
}

/// How far through opening one container we are.
///
/// `id` is the container's row id, so a list with several archives in it can
/// show each one's own progress rather than one shared bar.
#[derive(Debug, Serialize, Clone)]
pub struct ExpandProgress {
    pub id: String,
    #[serde(flatten)]
    pub progress: crate::sidecar::process::Progress,
}

/// What came out of a container, and what did not.
#[derive(Debug, Serialize)]
pub struct Expansion {
    pub rows: Vec<FileRow>,
    /// Ways this listing is INCOMPLETE, worded for the user and shown
    /// prominently rather than tucked under a row.
    ///
    /// Not an error, and not suppressible. A real 38 MB mailbox produced
    /// 2,556 readable messages of which 1,443 would have silently lost their
    /// attachments — a user shown a complete-looking list would conclude those
    /// messages carried none. That is a false negative in evidence, which is
    /// worse than a failure, because a failure is visible.
    pub warnings: Vec<String>,
}

/// Open a container and list what is inside it.
///
/// Expanding is NOT ingesting. Every member comes back as an ordinary row that
/// a human classifies individually, and nothing is sent as a result of this
/// call. The container itself never acquires a classification, is never
/// submitted, and is removed from the queue when its members replace it.
///
/// This is the whole of §6.3 in one command: the reason archives were refused
/// outright was that filing everything inside one at a single classification
/// is a judgement the system must not make. It still does not make it. It
/// shows the user what is in there and asks.
///
/// Takes the row id and NOT a path. The frontend has never been given a
/// filesystem path and is not about to be — `DocumentProgress` withholds one
/// for the same reason. The backend looks the container up in its own queue.
#[tauri::command]
pub async fn expand_container<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    id: String,
) -> CommandResult<Expansion> {
    let session = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sign in first.".to_string())?;
    let client = state
        .client
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sign in first.".to_string())?;

    // The container's path comes from the queue, never from the caller. A
    // path supplied over IPC would be an arbitrary-file-read primitive
    // reachable from the webview — the one place in this app that must not
    // have one.
    let path = state
        .queue
        .read()
        .await
        .path_of(&id)
        .ok_or_else(|| "That file is no longer in the list.".to_string())?;

    let temp_dir = state.temp_dir.read().await.clone();
    let temp_dir = temp_dir.ok_or_else(|| "Sign in first.".to_string())?;
    let sidecar_config = configured_sidecar(temp_dir.path().to_path_buf());

    // Progress, as an event rather than a return value — the whole point is
    // that it arrives WHILE the walk runs. A 2 GB mailbox is minutes of
    // apparent hang otherwise, and a user who thinks an app has frozen kills
    // it, which on a batch of evidence is a worse outcome than the wait.
    //
    // Carries counts only. It reaches the frontend and the log, so it is held
    // to the same rule as everything else that crosses this boundary: no
    // subject, no filename, no folder name.
    let listing = pipeline::expand_container(&path, &sidecar_config, |progress| {
        let _ = app.emit(
            "prep://expand-progress",
            ExpandProgress { id: id.clone(), progress },
        );
    })
    .await
    .map_err(|e| e.to_string())?;
    let members = listing.members;

    let accepted: Vec<String> = session
        .bootstrap
        .policy
        .accepted_types
        .iter()
        .map(|t| t.to_ascii_lowercase())
        .collect();
    let max_bytes = session.bootstrap.policy.max_file_bytes;

    let mut rows = Vec::with_capacity(members.len());
    let mut queued = Vec::with_capacity(members.len());
    for member in members {
        let extension = Path::new(&member.name)
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let supported_type = accepted.contains(&extension);
        let too_large = max_bytes.is_some_and(|max| member.size_bytes > max);

        // A member the CLIENT cannot prepare (audio, a nested container) is
        // still sendable: `member.blocked` means "the appliance will parse
        // this one", not "this one is skipped". Only the appliance's own
        // rules — type and size — stop a member being sent at all.
        let blocked = if !supported_type {
            // An item with no extension at all rendered as "The appliance does
            // not accept . files.", which is both broken English and a
            // misleading diagnosis — the appliance did not refuse a type, we
            // failed to determine one.
            Some(if extension.is_empty() {
                "This item has no file type, so the appliance cannot tell what \
                 it is. Save it out of the container yourself to send it."
                    .to_string()
            } else {
                format!("The appliance does not accept .{extension} files.")
            })
        } else if too_large {
            Some("This item is larger than the appliance accepts.".to_string())
        } else {
            None
        };

        let same_name_on_appliance = client
            .register_lookup(&member.name)
            .await
            .map(|r| r.matches)
            .unwrap_or_default();

        let row_id = uuid::Uuid::new_v4().to_string();
        rows.push(FileRow {
            id: row_id.clone(),
            filename: member.name.clone(),
            size_bytes: member.size_bytes,
            extension,
            supported_type,
            too_large,
            same_name_on_appliance,
            unreadable: None,
            blocked: blocked.clone(),
            // Provenance the investigator needs. "Inbox" and "Deleted Items"
            // are not the same finding, and which message carried an
            // attachment is often the whole evidential point.
            from_container: Some(member.raw_name.clone()),
            is_container: false,
            // Both kinds of note read the same way to a user — "something
            // about this row you should know, and nothing has failed" — so
            // they share one field rather than two that render identically.
            // One is why we will not prepare it here; the other is what the
            // container would not give up.
            note: match (&member.blocked, &member.note) {
                (Some(a), Some(b)) => Some(format!("{a} {b}")),
                (Some(a), None) => Some(a.clone()),
                (None, Some(b)) => Some(b.clone()),
                (None, None) => None,
            },
        });
        queued.push(pipeline::QueuedFile {
            id: row_id,
            source: pipeline::Source::Member {
                container: path.clone(),
                entry: member.entry,
                name: member.name,
                raw_name: member.raw_name,
            },
            blocked,
        });
    }

    // The container's own queue entry goes away. It was never sendable, and
    // leaving it would let a later Process submit the archive whole — the one
    // outcome that cannot be walked back.
    state.queue.write().await.replace(&id, queued);
    Ok(Expansion { rows, warnings: listing.warnings })
}

#[tauri::command]
pub async fn session_snapshot(state: State<'_, AppState>) -> CommandResult<Option<SessionSnapshot>> {
    Ok(state.session.read().await.as_ref().map(|s| snapshot_of(s)))
}

/// Drop Prep's session state WITHOUT logging out: the ported UI owns the
/// session and has already signed out (or is about to) through the proxy.
#[tauri::command]
pub async fn prep_detach(state: State<'_, AppState>) -> CommandResult<()> {
    state.clear_session().await;
    Ok(())
}

#[tauri::command]
pub async fn sign_out(state: State<'_, AppState>) -> CommandResult<()> {
    if let Some(client) = state.client.read().await.clone() {
        let _ = client.logout().await;
    }
    state.clear_session().await;
    Ok(())
}

// ==========================================================================
// Selection
// ==========================================================================

/// What the file list shows per row.
///
/// Note `same_name_on_appliance` (WP-AC2): every document the user can see
/// that already carries this file's name. Since contract v2 a name is only a
/// display name — a new upload gets its own identity and overwrites nothing —
/// so these are the targets the review offers for "Replace it", with "Keep
/// both" the default. An empty list can also mean "there is one but you
/// cannot see it" — the no-oracle rule makes those two answers identical on
/// purpose, and the UI must not hint otherwise.
#[derive(Debug, Serialize)]
pub struct FileRow {
    pub id: String,
    pub filename: String,
    pub size_bytes: u64,
    pub extension: String,
    pub supported_type: bool,
    pub too_large: bool,
    pub same_name_on_appliance: Vec<RegisterMatch>,
    pub unreadable: Option<String>,
    /// THE reason this file will not be sent, or `None` to send it.
    ///
    /// The same string the queue carries, so the sentence the user reads and
    /// the decision the pipeline obeys cannot drift. They used to be computed
    /// twice — once here and once again in `describe()` in App.tsx — which is
    /// the shape of the §6.3 defect: the UI's idea of what was sendable and
    /// the queue's idea of it were separate pieces of code that happened to
    /// agree. Two copies of a rule is one rule and one bug waiting.
    pub blocked: Option<String>,
    /// Where this row came from inside a container, or `None` for a file the
    /// user selected directly. Provenance, shown under the row.
    pub from_container: Option<String>,
    /// This row is a container the user can open. Selectable, never sendable.
    pub is_container: bool,
    /// Why this one will be parsed by the appliance rather than here — a
    /// container member that cannot be prepared from memory, such as audio.
    ///
    /// NOT a block. The document is sent either way and the appliance parses
    /// it; this only explains why the local bypass is skipped, so a user who
    /// sees "the appliance processed this one" has the reason in front of them.
    pub note: Option<String>,
}

/// Look at the selected files — metadata only.
///
/// FR-S4: no file content is read until the user presses Process. This reads
/// directory entries and asks the appliance about filenames; it opens nothing.
#[tauri::command]
pub async fn inspect_files(
    state: State<'_, AppState>,
    paths: Vec<PathBuf>,
    append: Option<bool>,
) -> CommandResult<Vec<FileRow>> {
    let session = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sign in first.".to_string())?;
    let client = state
        .client
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sign in first.".to_string())?;

    let accepted: Vec<String> = session
        .bootstrap
        .policy
        .accepted_types
        .iter()
        .map(|t| t.to_ascii_lowercase())
        .collect();
    let containers: Vec<String> = session
        .bootstrap
        .policy
        .container_types
        .iter()
        .map(|t| t.to_ascii_lowercase())
        .collect();
    let max_bytes = session.bootstrap.policy.max_file_bytes;

    let mut rows = Vec::with_capacity(paths.len());
    let mut queued: Vec<pipeline::QueuedFile> = Vec::with_capacity(paths.len());
    for path in &paths {
        let filename = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let extension = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();

        let (size_bytes, unreadable) = match tokio::fs::metadata(path).await {
            Ok(meta) => (meta.len(), None),
            Err(e) => (0, Some(format!("Couldn't read this file: {e}"))),
        };

        // The accepted-type list comes from the appliance's extraction
        // profile, never a hard-coded list here (FR-S3). Excluding a file the
        // appliance said it does not accept is honouring the appliance's
        // decision, not making one of our own.
        let supported_type = accepted.contains(&extension);
        let too_large = max_bytes.is_some_and(|max| size_bytes > max);
        let is_container = containers.contains(&extension);

        // THE reason this file will not be sent, decided here and carried into
        // the queue. The UI gets a copy to render, but the queue's copy is what
        // the pipeline obeys — a check that lives only in React is a check that
        // does not exist.
        let blocked = if let Some(error) = &unreadable {
            Some(error.clone())
        } else if !supported_type {
            Some(format!("The appliance does not accept .{extension} files."))
        } else if is_container {
            // A container is selectable but not sendable. Blocking it here is
            // what keeps the queue from submitting an archive as one document
            // at one classification — the §6.3 judgement, which the appliance
            // also rejects independently.
            //
            // Until expansion is wired through, this is the whole of the
            // container story on the client: the user is told what to do and
            // nothing is sent. That is the correct intermediate state. The
            // wrong one, briefly shipped, was to accept the type and let the
            // archive go up whole.
            Some(format!(
                "A .{extension} file holds many documents, and each one needs \
                 its own classification. Open it to see what is inside."
            ))
        } else if too_large {
            Some("This file is larger than the appliance accepts.".to_string())
        } else {
            None
        };

        let same_name_on_appliance = client
            .register_lookup(&filename)
            .await
            .map(|r| r.matches)
            .unwrap_or_default();

        // One id, used for the row the UI renders AND the queue entry the
        // pipeline consumes, so progress events land on the right row.
        let id = uuid::Uuid::new_v4().to_string();

        rows.push(FileRow {
            id: id.clone(),
            filename,
            size_bytes,
            extension,
            supported_type,
            too_large,
            same_name_on_appliance,
            unreadable,
            blocked: blocked.clone(),
            from_container: None,
            is_container,
            note: None,
        });

        queued.push(pipeline::QueuedFile {
            id,
            source: pipeline::Source::File { path: path.clone() },
            blocked,
        });
    }

    // `append`: add to the selection being built (files from several folders
    // for one batch). Absent/false keeps the original replace semantics.
    if append.unwrap_or(false) {
        state.queue.write().await.extend(queued);
    } else {
        state.queue.write().await.set(queued);
    }
    Ok(rows)
}

// ==========================================================================
// Process and send
// ==========================================================================

/// A restricted case as the "Restrict to…" picker needs it. Like
/// `LabelOption`, the one place a case name is deliberately un-redacted,
/// because the UI cannot render an option it cannot read.
#[derive(Debug, Serialize)]
pub struct CaseOption {
    pub handle: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct ProcessRequest {
    pub classification_rank: i32,
    /// WP-AC4a (contract v3): the label keys chosen. Empty = "No compartment
    /// change".
    #[serde(default)]
    pub label_keys: Vec<String>,
    /// WP-V4a: optional photo details for the batch. Absent from older UIs.
    #[serde(default)]
    pub media: Option<MediaContext>,
    /// WP-AC2: row id → the identity of the visible document that row
    /// replaces ("Replace it" in the review). A row not named here is a new
    /// document ("Keep both", the default). Absent from older UIs.
    #[serde(default)]
    pub replacements: std::collections::HashMap<String, String>,
    /// WP-AC5b (contract v4): the restricted case for the whole batch.
    /// Absent or empty = "Not restricted".
    #[serde(default)]
    pub case_handle: Option<String>,
}

/// Display-layer limits for the photo details form, matching the appliance's
/// (which re-checks and ignores, never refuses). A clear message here beats
/// a field the appliance silently drops.
fn check_media(media: &MediaContext) -> Result<(), String> {
    let too_long = |v: &Option<String>, limit: usize| {
        v.as_deref().is_some_and(|s| s.trim().chars().count() > limit)
    };
    if too_long(&media.case_number, 64) {
        return Err("The case number can be at most 64 characters.".into());
    }
    if too_long(&media.camera_label, 128) {
        return Err("The camera or location can be at most 128 characters.".into());
    }
    if media.clock_offset_s.is_some_and(|s| s.unsigned_abs() > 7 * 24 * 3600) {
        return Err("A camera clock correction can be at most 7 days.".into());
    }
    Ok(())
}

/// Run the queue: parse each document and send it, reporting every stage.
///
/// Phase 1 processes one document at a time — a walking skeleton, not the
/// final pipeline. Phase 2 puts 2-3 parse workers in front of a send queue so
/// the processor is not idle during uploads.
///
/// Emits `prep://progress` per stage transition. The UI listens rather than
/// polling, so a long parse does not look like a hung app.
///
/// Generic over the Tauri runtime so `tests/command_surface.rs` can drive it
/// through the mock runtime. A concrete `AppHandle` defaults to `Wry` and
/// pins the command to a real window — which would leave the whole
/// frontend-to-backend seam untestable.
#[tauri::command]
pub async fn process_and_send<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    request: ProcessRequest,
) -> CommandResult<()> {
    let session = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sign in first.".to_string())?;

    if !session.may_process() {
        // The appliance said this client is unsupported. Processing and
        // sending are both disabled; the user is told to update. The app does
        // not silently degrade to source-only sends, because the whole point
        // of `unsupported` is that the appliance wants the client updated.
        return Err(session.handshake_message.clone());
    }

    // Display-layer consistency checks, NOT security checks. The appliance
    // re-validates when it issues the classification token, and that is the
    // decision that counts. These exist so an inconsistent UI state produces a
    // clear message instead of a refusal round-trip.
    if !session.offers_classification(request.classification_rank) {
        return Err("Choose a classification before processing.".into());
    }
    let mut label_keys = request.label_keys.clone();
    label_keys.sort();
    label_keys.dedup();
    if !label_keys.is_empty()
        && (!session.may_assign_labels() || !session.offers_labels(&label_keys))
    {
        return Err("Choose labels from the list.".into());
    }

    let client = state
        .client
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sign in first.".to_string())?;
    let signed_in_with = state
        .sidecar
        .read()
        .await
        .clone()
        .ok_or_else(|| "The document parser is not configured.".to_string())?;
    // Resolved again for every batch, not once at sign-in: a runtime that
    // finished downloading after sign-in (the app fetches it in the
    // background) must be the one this batch uses. Held from sign-in, a
    // whole session kept transcribing on the old CPU-only runtime's Python
    // with the new GPU one installed beside it.
    let sidecar_config = configured_sidecar(signed_in_with.temp_dir.clone());
    if sidecar_config.program != signed_in_with.program {
        tracing::info!("a newer runtime is installed; this batch uses it");
        // The warm worker runs the old runtime: drop it (kill_on_drop ends
        // its process) so no document of this batch is parsed by it.
        state.drop_warm().await;
        *state.compute.lock().unwrap_or_else(|p| p.into_inner()) = None;
        *state.sidecar.write().await = Some(sidecar_config.clone());
    }

    if let Some(media) = &request.media {
        check_media(media)?;
    }
    // Display-layer shape check on the replace targets; the appliance decides
    // whether each one may be replaced (visibility, hold, file type, level).
    if request
        .replacements
        .values()
        .any(|identity| identity.trim().is_empty() || identity.chars().count() > 255)
    {
        return Err("Choose the document to replace from the list.".into());
    }
    let replacements = request.replacements;
    // Display-layer shape check only. A case created in this session (the
    // inline "New restricted case…") is not in the sign-in bootstrap, so the
    // list is not consulted; the appliance decides membership at token time.
    let case_handle = request
        .case_handle
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty());
    if case_handle
        .as_deref()
        .is_some_and(|h| h.len() > 16 || !h.starts_with("RC-"))
    {
        return Err("Choose the case from the list.".into());
    }
    let assignment = Assignment {
        classification_rank: request.classification_rank,
        label_keys: label_keys.into_iter().map(Redacted::new).collect(),
        media: request.media.and_then(MediaContext::normalised),
        replace: None,
        case_handle,
    };

    let job_id = uuid::Uuid::new_v4().to_string();

    // --- the parse workers -----------------------------------------------
    //
    // `default_worker_count()` is physical cores minus one, so a batch never
    // consumes every core and leaves the machine unresponsive; each sidecar is
    // additionally dropped to below-normal priority at spawn. That policy has
    // lived in `efficiency.rs` since Phase 1 waiting for this.
    //
    // Why parallelism helps HERE and not everywhere: a container member is an
    // `.eml` that parses in 4 ms, and running those concurrently would save
    // nothing measurable. A real document is seconds of genuine CPU — measured
    // on a folder of 22, 287 s of parsing — and that divides.
    //
    // Workers pull from the one shared queue, so a slow document holds up only
    // itself. They are awaited here rather than spawned as detached tasks: the
    // borrows end with this function, and a worker outliving the command would
    // be a worker still writing to a session that had been cleared.
    // The batch takes its files NOW (see `Queue::take_all`): nothing added to
    // the selection after this point can be sent under this assignment.
    let batch = tokio::sync::Mutex::new(state.queue.write().await.take_all());
    let queued_count = batch.lock().await.remaining();
    if queued_count == 0 {
        return Err("Add files before processing.".into());
    }
    let worker_count = crate::efficiency::default_worker_count().min(queued_count.max(1));
    tracing::info!(workers = worker_count, documents = queued_count, "starting a parse batch");

    let outstanding = tokio::sync::Mutex::new(Vec::<pipeline::InFlight>::new());
    let session_ended = std::sync::atomic::AtomicBool::new(false);

    // The warmed sidecar (if any) goes to the first worker. Same session, same
    // private temp directory, same profile - it is exactly the sidecar that
    // worker would have spawned, minus the model load.
    let mut warm_slot = state.warm.lock().await.take();

    // Every row says it is waiting from the moment Process is pressed. Left
    // on "Ready" while the warm-up finished loading its models - measured
    // 51 s on the first video batch after sign-in - the batch looked hung.
    let warming = warm_slot.as_ref().is_some_and(|h| !h.is_finished());
    let emit_waiting = |rows: Vec<(String, String)>, stage: fn() -> Stage| {
        for (id, filename) in rows {
            let _ = app.emit(
                "prep://progress",
                pipeline::DocumentProgress { id, filename, stage: stage() },
            );
        }
    };
    emit_waiting(
        batch.lock().await.sendable_rows(),
        if warming { || Stage::Starting } else { || Stage::Queued },
    );
    let emit_waiting = &emit_waiting;

    let workers = (0..worker_count).map(|index| {
        let warm_handle = if index == 0 { warm_slot.take() } else { None };
        let app = app.clone();
        let client = client.clone();
        let session = session.clone();
        let config = sidecar_config.clone();
        let assignment = assignment.clone();
        let replacements = &replacements;
        let job_id = job_id.clone();
        let outstanding = &outstanding;
        let session_ended = &session_ended;
        let batch = &batch;
        let slots = state.parse_slots.clone();
        let mut stop_rx = state.stopped.subscribe();

        async move {
            // One permit for this worker's life: the app-wide parse budget
            // (`AppState::parse_slots`), shared with any other running batch.
            let Ok(_permit) = slots.acquire_owned().await else {
                return;
            };
            // Still warming? Waiting for it is never slower than spawning a
            // fresh sidecar, which would start the same load from zero.
            let warmed = match warm_handle {
                Some(handle) => handle.await.ok().flatten(),
                None => None,
            };
            if index == 0 && warming {
                emit_waiting(batch.lock().await.sendable_rows(), || Stage::Queued);
            }
            let mut worker = match warmed {
                Some(sidecar) => {
                    tracing::info!("first parse worker starts warm");
                    crate::sidecar::worker::Worker::with_sidecar(config.clone(), sidecar)
                }
                None => crate::sidecar::worker::Worker::new(config.clone()),
            };

            loop {
                if session_ended.load(std::sync::atomic::Ordering::Relaxed) {
                    break;
                }
                // One document at a time, so a failure mid-batch leaves the
                // rest in the queue. The queue is paths only and is never
                // persisted.
                let Some(queued) = batch.lock().await.take_next() else {
                    break;
                };
                let source = queued.source;
                let filename = source.filename();
                // The row id from `inspect_files`, not a fresh one — progress
                // has to land on the row the user is looking at.
                let document_id = queued.id.clone();

                let emit = |stage: Stage| {
                    let _ = app.emit(
                        "prep://progress",
                        pipeline::DocumentProgress {
                            id: document_id.clone(),
                            filename: filename.clone(),
                            stage,
                        },
                    );
                };

                // A file the appliance said it does not accept, is too large
                // for, or that we could not read. Reported, not silently
                // skipped: a file the user selected that simply disappears
                // leaves them wondering where it went. And it must never be
                // renderable as any kind of success — nothing was transmitted.
                //
                // Checked here, on the queue the pipeline actually reads from,
                // rather than only in the React file list. The list's filter
                // drives a button label; this decides what is sent.
                if let Some(reason) = queued.blocked {
                    tracing::info!("skipping a file the appliance would not accept");
                    emit(Stage::NotSent { reason });
                    continue;
                }

                // Stopped by the user before its turn came.
                if stop_rx.borrow().contains(&document_id) {
                    emit(Stage::NotSent { reason: STOPPED_BEFORE_SENDING.into() });
                    continue;
                }

                // A member is parsed by a worker bound to its container, so
                // the container is opened once per worker rather than once per
                // member. An ordinary file binds nothing, which also releases
                // any container that worker was holding.
                let container = match &source {
                    pipeline::Source::Member { container, .. } => Some(container.clone()),
                    pipeline::Source::File { .. } => None,
                };

                // This document's own copy of the batch's assignment: the
                // classification and compartment are the batch's, the replace
                // target (if the user chose one) is this row's alone.
                let assignment = Assignment {
                    replace: replacements.get(&document_id).cloned(),
                    ..assignment.clone()
                };

                // Whether the upload had begun, for an honest word if the user
                // stops it: before that, nothing left this computer.
                let uploading = std::sync::atomic::AtomicBool::new(false);
                let tracked = |stage: Stage| {
                    if matches!(stage, Stage::Sending) {
                        uploading.store(true, std::sync::atomic::Ordering::Relaxed);
                    }
                    emit(stage)
                };
                let work = async {
                    match worker.checkout(container.as_deref()).await {
                        Ok(sidecar) => {
                            pipeline::process_document(
                                &source,
                                &assignment,
                                &session,
                                &client,
                                &config,
                                BUILD_ID,
                                &job_id,
                                Some(sidecar),
                                tracked,
                            )
                            .await
                        }
                        Err(e) => {
                            // No worker means no local parse. Not a lost document:
                            // it falls back and the appliance parses it.
                            tracing::warn!(error = %e, worker = index, "could not start a parse worker");
                            Err(ApplianceError::Other(e.to_string()))
                        }
                    }
                };
                // The user can stop this row while it is prepared or uploaded:
                // the work is dropped mid-way (the HTTP upload with it).
                let outcome = tokio::select! {
                    out = work => Some(out),
                    _ = stop_rx.wait_for(|s| s.contains(&document_id)) => None,
                };
                let Some(outcome) = outcome else {
                    tracing::info!("a document was stopped by the user");
                    // The sidecar was mid-request; its state is unknown. End it;
                    // the next document spawns a fresh one.
                    worker.discard();
                    let reason = if uploading.load(std::sync::atomic::Ordering::Relaxed) {
                        STOPPED_WHILE_UPLOADING
                    } else {
                        STOPPED_BEFORE_SENDING
                    };
                    emit(Stage::NotSent { reason: reason.into() });
                    continue;
                };

                match outcome {
                    Ok(Stage::Sent {
                        document_id: id,
                        outcome,
                        reason,
                    }) => {
                        let _ = app.emit(
                            "prep://progress",
                            pipeline::DocumentProgress {
                                id: document_id.clone(),
                                filename: filename.clone(),
                                stage: Stage::Sent {
                                    document_id: id.clone(),
                                    outcome,
                                    reason,
                                },
                            },
                        );
                        // SENT IS NOT INGESTED — and the row stays on `Sent`
                        // until the appliance says otherwise. What changed is
                        // that we no longer WAIT here: awaiting the poll per
                        // document left the client idle for the appliance's
                        // whole ingest, 5.1 hours for a 2,619-member mailbox
                        // to do 13 seconds of parsing.
                        outstanding.lock().await.push(pipeline::InFlight {
                            id: document_id.clone(),
                            filename: filename.clone(),
                            document_id: id,
                        });
                    }
                    Ok(stage) => {
                        let _ = app.emit(
                            "prep://progress",
                            pipeline::DocumentProgress {
                                id: document_id.clone(),
                                filename: filename.clone(),
                                stage,
                            },
                        );
                    }
                    Err(ApplianceError::Unauthenticated) => {
                        // Session gone. Tell the other workers to stop; the
                        // caller clears everything session-scoped.
                        session_ended.store(true, std::sync::atomic::Ordering::Relaxed);
                        worker.discard();
                        break;
                    }
                    Err(e) => {
                        // NOT `Rejected`. `Rejected` means THE APPLIANCE
                        // refused this document — a security decision, made
                        // elsewhere, reported verbatim. A failure here is
                        // ours: the container would not open, the sidecar
                        // died, the upload never completed. Calling that
                        // "Refused" attributes a decision to the appliance it
                        // never made, and sends the user to argue with their
                        // administrator about a bug on their own workstation.
                        //
                        // `NotSent` is the honest state: nothing was
                        // transmitted, and it must not read as any success.
                        let _ = app.emit(
                            "prep://progress",
                            pipeline::DocumentProgress {
                                id: document_id.clone(),
                                filename: filename.clone(),
                                stage: Stage::NotSent {
                                    reason: user_message(e),
                                },
                            },
                        );
                        // The sidecar may be what died, and asking a dead
                        // process to shut down politely just waits for a
                        // timeout. Drop it; the next document spawns a fresh
                        // one. Containment surviving reuse: one bad document
                        // costs itself, not the batch.
                        worker.discard();
                    }
                }
            }

            // Release this worker's sidecar, and with it any container it
            // held open. A PST left open keeps a lock on the user's mailbox
            // and Outlook cannot reopen it until we let go — so this happens
            // before the ingest wait below, not after it.
            worker.retire().await;
        }
    });

    futures::future::join_all(workers).await;

    if session_ended.load(std::sync::atomic::Ordering::Relaxed) {
        state.clear_session().await;
        let _ = app.emit("prep://session-ended", ());
        return Err("Your session ended. Sign in to continue.".into());
    }

    let outstanding = outstanding.into_inner();

    // Now wait — once, for all of them, on one schedule.
    //
    // SENT IS NOT INGESTED: every row sits on `Sent — waiting` until the
    // appliance reports a terminal state, and that is still the honest thing
    // to show. The difference is that the client did not spend the wait idle.
    pipeline::poll_outstanding(&client, outstanding, |entry, stage| {
        let _ = app.emit(
            "prep://progress",
            pipeline::DocumentProgress {
                id: entry.id.clone(),
                filename: entry.filename.clone(),
                stage,
            },
        );
    })
    .await;

    Ok(())
}
// ==========================================================================
// WP-RT1 — the workstation runtime
// ==========================================================================

/// Start matching the workstation runtime to the appliance, in the
/// background. Every status change is stored (for `prep_runtime_status`) and
/// emitted as `prep://runtime`. A developer launch (`KULOKO_PREP_SIDECAR_PYTHON`
/// set, debug build) brings its own runtime and downloads nothing.
pub fn start_runtime_update(app: AppHandle) {
    run_runtime_check(app, crate::runtime::Check::Start);
}

/// Ask the appliance again while the app runs (the frontend calls this every
/// few minutes and when the window comes to the front: shell/updates.ts). A
/// new runtime downloads in the background; the user is then asked to
/// restart. Skipped while another check (or its download) is still going.
#[tauri::command]
pub fn check_runtime_update(app: AppHandle) {
    run_runtime_check(app, crate::runtime::Check::Recheck);
}

/// One runtime check at a time: two would download into the same `.part`.
static RUNTIME_CHECK_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn run_runtime_check(app: AppHandle, check: crate::runtime::Check) {
    use std::sync::atomic::Ordering;
    use tauri::Manager as _;
    if dev_env("KULOKO_PREP_SIDECAR_PYTHON").is_some() {
        return;
    }
    let (Some(url), Some(root)) = (crate::api_proxy::configured_appliance_url(), crate::runtime::root())
    else {
        return;
    };
    if RUNTIME_CHECK_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        tracing::debug!(?check, "workstation runtime: a check is already running");
        return;
    }
    tauri::async_runtime::spawn(async move {
        struct Release;
        impl Drop for Release {
            fn drop(&mut self) {
                RUNTIME_CHECK_RUNNING.store(false, Ordering::Release);
            }
        }
        let _release = Release;
        if check == crate::runtime::Check::Start {
            tracing::info!(appliance = %url, root = %root.display(), "workstation runtime: checking");
        }
        let report = |status: crate::runtime::Status| {
            // In the log too: before sign-in the bell is not on screen. Every
            // step but the per-chunk download progress.
            if !matches!(status, crate::runtime::Status::Downloading { .. }) {
                tracing::info!(?status, "workstation runtime");
            }
            if let Some(shared) = app.try_state::<crate::runtime::SharedStatus>() {
                *shared.lock().unwrap_or_else(|p| p.into_inner()) = status.clone();
            }
            let _ = app.emit("prep://runtime", &status);
        };
        match ApplianceClient::for_downloads(&url, crate::api_proxy::configured_ca().as_deref()) {
            Ok(client) => crate::runtime::update(&client, &root, check, report).await,
            Err(e) if check == crate::runtime::Check::Start => report(crate::runtime::Status::Failed {
                error: e.to_string(),
                installed: crate::runtime::installed_layout(&root).is_some(),
            }),
            Err(e) => tracing::info!(error = %e, "workstation runtime: recheck failed"),
        }
    });
}

// ==========================================================================
// Updates while the app runs: a new installer on the appliance
// ==========================================================================

/// The installer the appliance offers now (`GET /api/installer`, no session
/// needed). The frontend compares its `build` with its own
/// (shell/updates.ts); `None` when the appliance could not be asked.
#[tauri::command]
pub async fn appliance_installer() -> Option<crate::appliance::types::InstallerInfo> {
    let url = crate::api_proxy::configured_appliance_url()?;
    let client = ApplianceClient::for_downloads(&url, crate::api_proxy::configured_ca().as_deref()).ok()?;
    match client.installer_info().await {
        Ok(info) => Some(info),
        Err(e) => {
            tracing::debug!(error = %e, "update: couldn't ask the appliance for its installer");
            None
        }
    }
}

/// Download the installer the administrator uploaded, start it, and close
/// the app so the installer finds no running copy to replace. Windows asks
/// for elevation (the installer is per machine). The frontend offers this
/// only when no batch is running (shell/UpdateBanner.tsx).
#[tauri::command]
pub async fn install_update(app: AppHandle) -> CommandResult<()> {
    let url = crate::api_proxy::configured_appliance_url()
        .ok_or_else(|| "No appliance is configured.".to_string())?;
    let client = ApplianceClient::for_downloads(&url, crate::api_proxy::configured_ca().as_deref())
        .map_err(|e| e.to_string())?;
    let dir = std::env::temp_dir().join("Kuloko").join("update");
    let installer = client.download_installer(&dir).await.map_err(|e| e.to_string())?;
    tracing::info!(installer = %installer.display(), "update: starting the installer");
    tauri_plugin_opener::open_path(&installer, None::<&str>)
        .map_err(|e| format!("Couldn't start the installer: {e}"))?;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        app.exit(0);
    });
    Ok(())
}

/// Restart the app, so a runtime that arrived while it ran is used.
#[tauri::command]
pub fn restart_app(app: AppHandle) {
    tracing::info!("restart requested (a newer workstation runtime is ready)");
    app.restart();
}

const STOPPED_BEFORE_SENDING: &str = "Stopped. Nothing was sent.";
const STOPPED_WHILE_UPLOADING: &str =
    "Stopped during the upload. If it had already finished arriving, it is in Documents: delete it there.";

/// Stop these rows. A row still waiting is skipped; one being prepared or
/// uploaded is cut off (its worker is ended, its upload dropped). A row the
/// appliance already accepted is past stopping - deleting it is the
/// appliance's business, under its own permissions - so this does nothing to
/// it. Ids are the rows' own, unique across batches.
#[tauri::command]
pub fn stop_documents(state: State<'_, AppState>, ids: Vec<String>) {
    tracing::info!(rows = ids.len(), "stop requested");
    state.stopped.send_modify(|set| set.extend(ids));
}

/// What transcription runs on here, as the warm sidecar reported it
/// (sidecar/compute.py), or `None` before a warm-up has. Hardware only.
#[tauri::command]
pub fn prep_compute(state: State<'_, AppState>) -> Option<serde_json::Value> {
    state.compute.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

/// The workstation runtime's status now (the frontend may mount after the
/// events it would have heard).
#[tauri::command]
pub fn prep_runtime_status(state: State<'_, crate::runtime::SharedStatus>) -> crate::runtime::Status {
    state.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

// ==========================================================================
// Installer-supplied configuration
// ==========================================================================

/// The administrator's CA, written by the installer.
///
/// Read-only to the end user, and there is no UI to change it: SR-2 forbids
/// offering end users a way round certificate validation. A missing CA means
/// every HTTPS request fails, which is correct — an appliance whose identity
/// cannot be verified is an appliance we should not be talking to.
fn load_configured_ca() -> Option<Vec<u8>> {
    let path = std::env::var_os("PROGRAMDATA")
        .map(PathBuf::from)?
        .join("Kuloko")
        .join("Prep")
        .join("appliance-ca.pem");
    std::fs::read(path).ok()
}

/// Where the Docling sidecar lives.
///
/// In order:
///
///  1. **Developer setup** — `KULOKO_PREP_SIDECAR_PYTHON` is set (the
///     launchers in `local/` and `dev-appliance.bat` set it, with
///     `KULOKO_PREP_SIDECAR_SCRIPT` and `KULOKO_PREP_DOCLING_ARTIFACTS`): use
///     exactly that, as before. The Docling weights come from the inherited
///     environment.
///  2. **The downloaded runtime** (WP-RT1) — fetched from the appliance into
///     `%LOCALAPPDATA%\Kuloko\Prep\runtime` and kept matched to it
///     (`crate::runtime`). What every installation from WP-RT1 on uses.
///  3. **The bundled runtime** — `<install dir>\prep-runtime`, laid down by the
///     installer (`tools/build-prep-runtime.ps1`): a relocatable Python with
///     the appliance-matched Docling, the sidecar scripts, and the weights.
///     This is what a machine with no development environment uses.
///  4. None: the original development defaults (spawning then fails loudly
///     and the UI offers "Send directly", as it always has).
fn configured_sidecar(temp_dir: PathBuf) -> SidecarConfig {
    let install_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|p| p.to_path_buf()));
    sidecar_layout(
        dev_env("KULOKO_PREP_SIDECAR_PYTHON").map(PathBuf::from),
        dev_env("KULOKO_PREP_SIDECAR_SCRIPT").map(PathBuf::from),
        dev_env("KULOKO_PREP_MODELS").map(PathBuf::from),
        crate::runtime::root().and_then(|r| crate::runtime::installed_layout(&r)),
        install_dir.as_deref(),
        temp_dir,
    )
}

/// A developer-setup variable, honoured by DEBUG builds only (`pnpm tauri
/// dev`, the dev launchers). A release build - what an installer ships -
/// ignores it: a variable left in a developer's user environment once made the
/// installed app run that developer's Docling 2.99 venv against a 2.127
/// appliance, and skip its runtime download. On any PC, an environment
/// variable must not be able to point the shipped product at another Python.
fn dev_env(name: &str) -> Option<std::ffi::OsString> {
    if cfg!(debug_assertions) {
        std::env::var_os(name).filter(|v| !v.is_empty())
    } else {
        None
    }
}

/// The policy behind [`configured_sidecar`], pure so it can be tested.
fn sidecar_layout(
    env_python: Option<PathBuf>,
    env_script: Option<PathBuf>,
    env_models: Option<PathBuf>,
    downloaded: Option<crate::runtime::Layout>,
    install_dir: Option<&std::path::Path>,
    temp_dir: PathBuf,
) -> SidecarConfig {
    // Pre-seeded and read-only to the sidecar. Not derived from `temp_dir`:
    // model weights outlive a run, and the temp directory is swept precisely
    // because nothing in it should.
    let dev_models = || PathBuf::from(r"C:\kuloko-spike\models\whisper");

    if let Some(program) = env_python {
        return SidecarConfig {
            program,
            script: Some(env_script.unwrap_or_else(|| {
                PathBuf::from(r"C:\Projects\Kuloko\sidecar\kuloko_prep_sidecar.py")
            })),
            temp_dir,
            models_dir: env_models.unwrap_or_else(dev_models),
            docling_artifacts: None,
            vision_dir: None,
        };
    }

    if let Some(d) = downloaded {
        return SidecarConfig {
            program: d.python,
            script: Some(d.script),
            temp_dir,
            models_dir: env_models.unwrap_or(d.models_dir),
            docling_artifacts: Some(d.docling_artifacts),
            vision_dir: d.vision_dir,
        };
    }

    if let Some(runtime) = install_dir.map(|d| d.join("prep-runtime")) {
        let python = runtime.join("python").join("python.exe");
        if python.is_file() {
            return SidecarConfig {
                program: python,
                script: Some(runtime.join("sidecar").join("kuloko_prep_sidecar.py")),
                temp_dir,
                models_dir: env_models.unwrap_or_else(|| runtime.join("models").join("whisper")),
                // Version-neutral since WP-V5: the runtime carries whichever
                // Docling the appliance runs (2.127 from WP-D127 on).
                docling_artifacts: Some(runtime.join("models").join("docling")),
            vision_dir: None,
            };
        }
    }

    // No runtime yet. A release build points at where the downloaded one will
    // be, so starting fails loudly ("Send directly" is offered) instead of
    // finding some developer's Python under C:\kuloko-spike.
    if !cfg!(debug_assertions) {
        let rt = crate::runtime::root().unwrap_or_default().join("not-installed");
        return SidecarConfig {
            program: rt.join("python.exe"),
            script: None,
            temp_dir,
            models_dir: env_models.unwrap_or_else(|| rt.join("whisper")),
            docling_artifacts: None,
            vision_dir: None,
        };
    }

    SidecarConfig {
        program: PathBuf::from(r"C:\kuloko-spike\venv\Scripts\python.exe"),
        script: Some(env_script.unwrap_or_else(|| {
            PathBuf::from(r"C:\Projects\Kuloko\sidecar\kuloko_prep_sidecar.py")
        })),
        temp_dir,
        models_dir: env_models.unwrap_or_else(dev_models),
        docling_artifacts: None,
            vision_dir: None,
    }
}

#[cfg(test)]
mod sidecar_layout_tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "kuloko-layout-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_bundled_runtime_is_used_when_no_developer_setup_is_present() {
        let install = tmp();
        let py = install.join("prep-runtime").join("python");
        std::fs::create_dir_all(&py).unwrap();
        std::fs::write(py.join("python.exe"), b"").unwrap();

        let c = sidecar_layout(None, None, None, None, Some(&install), PathBuf::from("t"));
        assert_eq!(c.program, py.join("python.exe"));
        assert_eq!(
            c.script.unwrap(),
            install.join("prep-runtime").join("sidecar").join("kuloko_prep_sidecar.py")
        );
        assert_eq!(
            c.docling_artifacts.unwrap(),
            install.join("prep-runtime").join("models").join("docling")
        );
        std::fs::remove_dir_all(&install).ok();
    }

    #[test]
    fn a_developer_setup_wins_over_the_bundled_runtime() {
        let install = tmp();
        let py = install.join("prep-runtime").join("python");
        std::fs::create_dir_all(&py).unwrap();
        std::fs::write(py.join("python.exe"), b"").unwrap();

        let c = sidecar_layout(
            Some(PathBuf::from(r"D:\venv-299\Scripts\python.exe")),
            Some(PathBuf::from(r"C:\repo\sidecar\kuloko_prep_sidecar.py")),
            None,
            Some(downloaded()),
            Some(&install),
            PathBuf::from("t"),
        );
        assert_eq!(c.program, PathBuf::from(r"D:\venv-299\Scripts\python.exe"));
        assert_eq!(c.script.unwrap(), PathBuf::from(r"C:\repo\sidecar\kuloko_prep_sidecar.py"));
        assert!(c.docling_artifacts.is_none(), "dev setup inherits the weights from its environment");
        std::fs::remove_dir_all(&install).ok();
    }

    #[test]
    fn no_runtime_and_no_developer_setup_falls_back_to_the_old_defaults() {
        let install = tmp(); // exists, but has no prep-runtime
        let c = sidecar_layout(None, None, None, None, Some(&install), PathBuf::from("t"));
        assert_eq!(c.program, PathBuf::from(r"C:\kuloko-spike\venv\Scripts\python.exe"));
        assert!(c.docling_artifacts.is_none());
        std::fs::remove_dir_all(&install).ok();
    }

    fn downloaded() -> crate::runtime::Layout {
        crate::runtime::Layout {
            python: PathBuf::from(r"L:\rt\pieces\a\python\python.exe"),
            script: PathBuf::from(r"L:\rt\pieces\a\sidecar\kuloko_prep_sidecar.py"),
            models_dir: PathBuf::from(r"L:\rt\pieces\c\whisper"),
            docling_artifacts: PathBuf::from(r"L:\rt\pieces\b\docling"),
            vision_dir: None,
        }
    }

    #[test]
    fn the_downloaded_runtime_wins_over_one_an_old_installer_bundled() {
        let install = tmp();
        let py = install.join("prep-runtime").join("python");
        std::fs::create_dir_all(&py).unwrap();
        std::fs::write(py.join("python.exe"), b"").unwrap();

        let c = sidecar_layout(None, None, None, Some(downloaded()), Some(&install), PathBuf::from("t"));
        assert_eq!(c.program, downloaded().python);
        assert_eq!(c.script.unwrap(), downloaded().script);
        assert_eq!(c.models_dir, downloaded().models_dir);
        assert_eq!(c.docling_artifacts.unwrap(), downloaded().docling_artifacts);
        std::fs::remove_dir_all(&install).ok();
    }
}

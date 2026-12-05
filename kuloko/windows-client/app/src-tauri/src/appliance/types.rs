//! The appliance contract, as Rust types.
//!
//! Mirrored in `src/types/contract.ts` for the frontend. The authority is
//! `docs/APPLIANCE-CONTRACT.md`; the executable form is
//! `mock-appliance/main.py`.
//!
//! Two rules govern everything in this file:
//!
//!   * **Rank is identity, label is display.** Classification labels are
//!     relabelable per customer. Nothing in this app may key on label text,
//!     and nothing may hard-code a ladder. `rank` travels on the wire; `label`
//!     is rendered and never compared.
//!
//!   * **A compartment is `Redacted`.** Both its key and its label. See
//!     `session::Redacted` for why this is a type and not a code-review rule.

use serde::{Deserialize, Serialize};

use crate::session::Redacted;

// ==========================================================================
// GET /api/prep/bootstrap
// ==========================================================================

/// Everything the app knows, for the life of one session.
///
/// Re-fetched at every sign-in and never persisted. A compartment absent from
/// this payload does not exist as far as this app is concerned: it is never
/// rendered, never logged, never autocompleted, never written anywhere.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Bootstrap {
    pub user: User,
    pub clearance: Classification,
    /// The customer's full relabelled ladder, for display.
    pub labels: Vec<Classification>,
    /// The scoped assignable set. Computed by the appliance; the app displays
    /// it and computes nothing of its own.
    pub assignable_classifications: Vec<Classification>,
    /// Contract v3 (WP-AC4a): the labels this user may assign — many per
    /// document. Empty when the user holds no labelling capability — in which
    /// case the UI renders no picker at all, not a disabled one. A disabled
    /// picker would itself disclose that labels exist on this appliance.
    pub assignable_labels: Vec<Label>,
    /// Contract v4 (WP-AC5a/b): the open restricted cases this user is an
    /// active member of, for "Restrict to…". Display only: the appliance
    /// re-checks the case at token and submit.
    #[serde(default)]
    pub member_cases: Vec<MemberCase>,
    /// Contract v4: whether "New restricted case…" is offered.
    #[serde(default)]
    pub may_create_case: bool,
    pub defaults: Defaults,
    pub capabilities: Vec<String>,
    pub policy: Policy,
    pub extraction_profile: ExtractionProfile,
    pub client_policy: ClientPolicy,
}

/// A restricted case the user is a member of (contract v4).
///
/// The case NAME is `Redacted`, like a label: it names an investigation and
/// must never reach a log line. The handle is a random code and carries no
/// meaning of its own.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MemberCase {
    pub handle: String,
    pub name: Redacted<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct User {
    pub id: String,
    pub username: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Classification {
    pub rank: i32,
    pub label: String,
}

/// A label (was: compartment) the appliance said this user may assign.
///
/// `key` and `label` are `Redacted`: SR-4 / rule D4 makes a need-to-know
/// label's *name* classified in itself, because it discloses the existence of
/// an operation. `Redacted` has no `Display` and a `Debug` that prints
/// `<redacted>`, so a label cannot reach a log line — including through the
/// `Debug` of a struct that contains one. Open labels get the same treatment:
/// the app does not branch on `visibility` to decide what may be logged.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Label {
    pub key: Redacted<String>,
    pub label: Redacted<String>,
    /// `open` | `need_to_know`. Carried for fidelity; never rendered on the
    /// review screen (δ-8: the upload screen does not show it) and never
    /// used to decide anything — the appliance decides.
    #[serde(default)]
    pub visibility: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Defaults {
    pub classification_rank: i32,
    /// Empty by default (rule D8) — the app never pre-selects a label.
    #[serde(default)]
    pub label_keys: Vec<Redacted<String>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Policy {
    /// Retained in the contract but inert for this app: nothing is ever staged
    /// to disk, so there is no folder for the flag to govern. Kept because the
    /// appliance's policy store still carries it and dropping a field is a
    /// breaking change.
    #[serde(default)]
    pub allow_network_staging: bool,
    pub idle_timeout_minutes: u32,
    /// `None` = the appliance enforces no size ceiling (the real one, WP-P1,
    /// has none anywhere — Caddy, compose or API). A client that invented a
    /// limit would refuse files the appliance accepts.
    #[serde(default)]
    pub max_file_bytes: Option<u64>,
    pub accepted_types: Vec<String>,
    /// Types the appliance expands rather than ingests.
    ///
    /// A subset of `accepted_types`: the client may SELECT one of these, and
    /// may not SUBMIT one. Each member of a container arrives at the appliance
    /// as its own document, with its own token and its own human-chosen
    /// classification — never the container's, because a container does not
    /// have one.
    ///
    /// `#[serde(default)]` so an older appliance that does not publish the
    /// field yields an empty list, which means "nothing is a container" and
    /// behaves exactly as this client did before containers existed.
    #[serde(default)]
    pub container_types: Vec<String>,
}

/// The exact Docling version and options the appliance runs.
///
/// Applied verbatim or not at all. `options` is passed to the sidecar as an
/// opaque JSON value — this struct deliberately does not model its fields,
/// because modelling them would mean silently dropping any the appliance
/// adds. An unknown option changes `profile_hash`, the handshake fails, and
/// the user is told to update. Silence is the failure mode we are buying out
/// of.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExtractionProfile {
    pub docling_version: String,
    pub options: serde_json::Value,
    pub profile_hash: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ClientPolicy {
    pub min_build: String,
    pub accepted_docling_versions: Vec<String>,
}

// ==========================================================================
// POST /api/prep/handshake
// ==========================================================================

#[derive(Debug, Clone, Serialize)]
pub struct HandshakeRequest {
    pub build_id: String,
    pub docling_version: String,
    pub profile_hash: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HandshakeResponse {
    pub status: HandshakeStatus,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HandshakeStatus {
    Ok,
    /// Advisory. Processing continues.
    UpdateAvailable,
    /// Processing and sending are disabled entirely. The app does not
    /// silently degrade to fallback: a user who does not know their client is
    /// stale will not understand why everything suddenly got slow.
    Unsupported,
}

// ==========================================================================
// POST /api/prep/token
// ==========================================================================

/// Ask the appliance to bind a user, a file, and a classification choice.
///
/// The picker the user chose from was populated by `bootstrap` and is a
/// display artefact, not a permission. This is where the appliance re-applies
/// exactly the rules it would apply to the same choice made through the web
/// upload form.
#[derive(Debug, Clone, Serialize)]
pub struct TokenRequest {
    pub source_sha256: String,
    pub filename: String,
    pub classification_rank: i32,
    /// Contract v3 (WP-AC4a): the label keys chosen. Empty = "No compartment
    /// change" (a new document gets no label; a replace keeps its labels).
    pub label_keys: Vec<Redacted<String>>,
    /// WP-AC2 (contract v2, identity half): the IDENTITY of a visible
    /// document this file replaces, as `register-lookup` returned it. Absent
    /// = a new document, which the appliance gives its own identity at
    /// submit. `filename` above stays the bare file name (the display name).
    ///
    /// The appliance re-checks the target here and again at submit: hidden or
    /// missing is a uniform 404, a held target 409, another file type 422.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replace: Option<String>,
    /// Contract v4 (WP-AC5a/b): the restricted case this document goes into.
    /// Absent = "Not restricted" (the key is omitted, never null).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub case_handle: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TokenResponse {
    pub token: Redacted<String>,
    pub expires_at: i64,
}

// ==========================================================================
// POST /api/prep/submit
// ==========================================================================

/// The package manifest. Travels as the `manifest` part of the multipart body.
///
/// Note what is NOT here: no label (compartment) *name*, ever. Only the key the
/// appliance itself issued this session, and only because the appliance needs
/// it back. Also no classification label — `classification_rank` is the wire
/// identity.
#[derive(Debug, Clone, Serialize)]
pub struct Manifest {
    pub schema: &'static str,
    pub job_id: String,
    pub filename: String,
    pub source_sha256: String,
    pub extraction_sha256: Option<String>,
    pub docling_version: Option<String>,
    pub profile_hash: Option<String>,
    /// WP-P1: whether the extraction came from an OCR-enabled pass. The
    /// appliance's chunker treats such a result as final even when short;
    /// without it, a short first-pass result falls back (truthfully).
    pub ocr_pass: Option<bool>,
    pub build_id: String,
    pub token: Redacted<String>,
    /// Contract v3 (WP-AC4a): the label keys the token was issued for. The
    /// appliance decides from the token's own claims; this is the record.
    pub label_keys: Vec<Redacted<String>>,
    pub classification_rank: i32,
    pub prepared_at: String,
    /// WP-V4a: the operator's capture context for a photo — case number,
    /// camera or location label, timezone, camera-clock correction. Sent for
    /// photos only, and omitted entirely when empty, so every other document's
    /// manifest is byte-identical to before. Descriptive, never a security
    /// claim: the appliance parses it fail-open and reads the photo's own
    /// EXIF from the bytes it receives rather than trusting this client.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<MediaContext>,
    /// WP-OR1: where this workstation read the file from (a mapped drive as
    /// its network path), so people can find the original when the appliance
    /// doesn't keep it. Descriptive; the appliance checks it fail-open. Absent
    /// for a member of a container (it has no path of its own).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_kind: Option<&'static str>,
}

/// Operator-entered context for a batch of photos (WP-V4a).
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
pub struct MediaContext {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub case_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera_label: Option<String>,
    /// IANA name ("America/Toronto") or a fixed offset ("-04:00").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
    /// Seconds to ADD to the camera's clock to get the true time.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clock_offset_s: Option<i32>,
}

impl MediaContext {
    /// Blank strings become absent; `None` when nothing is left to send.
    pub fn normalised(self) -> Option<MediaContext> {
        fn keep(v: Option<String>) -> Option<String> {
            v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
        }
        let ctx = MediaContext {
            case_number: keep(self.case_number),
            camera_label: keep(self.camera_label),
            timezone: keep(self.timezone),
            clock_offset_s: self.clock_offset_s.filter(|s| *s != 0),
        };
        (ctx != MediaContext::default()).then_some(ctx)
    }
}

/// The photo types the appliance reads capture context from. Mirrors the
/// server's `MEDIA_IMAGE_EXTENSIONS`; anything else never carries `media`.
pub fn is_photo(filename: &str) -> bool {
    let lower = filename.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg"].iter().any(|ext| lower.ends_with(ext))
}

pub const MANIFEST_SCHEMA: &str = "kprep/1";

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SubmitResponse {
    pub document_id: String,
    pub outcome: Outcome,
    pub reason: Option<String>,
}

/// The appliance's verdict on a prepared package.
///
/// Two of these three are successes. `AcceptedFallback` means the appliance
/// chose to re-parse the document itself — the document is still ingested,
/// and the UI shows it as a success with the reason. The only failure is
/// `Rejected`, which is reserved for genuine refusals: an expired session, a
/// classification the appliance will not grant, a replayed token.
///
/// A client-side problem is never a rejection (G-3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Outcome {
    AcceptedBypass,
    AcceptedFallback,
    Rejected,
}

impl Outcome {
    pub fn is_success(self) -> bool {
        matches!(self, Self::AcceptedBypass | Self::AcceptedFallback)
    }
}

// ==========================================================================
// GET /api/prep/status/{document_id}
// ==========================================================================

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct StatusResponse {
    pub status: IngestStatus,
    pub outcome: Outcome,
    pub fallback_reason: Option<String>,
    /// A video still with the appliance's video worker: `"queued"` (waiting
    /// its turn, one video at a time) or `"preparing"`. Absent otherwise,
    /// and from an appliance that predates it. A state, never a count of
    /// other people's videos (D4).
    #[serde(default)]
    pub video: Option<String>,
}

/// Where a submitted document actually is in the appliance's pipeline.
///
/// The submit response means the appliance took custody of the bytes.
/// Chunking, embedding and the write into the classification's collection all
/// happen afterwards and can still fail. "Sent" and "Ingested" are different
/// states and the UI must make them look different — an app that shows "Done"
/// on the submit response is lying to a user who may then delete their only
/// copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IngestStatus {
    /// The only non-terminal state.
    Accumulating,
    Finalized,
    /// The appliance's judgement that the document yielded no usable text.
    /// The app never makes this determination itself — it submits an empty
    /// extraction like any other and reports what comes back (G-4).
    SkippedEmpty,
    Failed,
    Stalled,
}

impl IngestStatus {
    pub fn is_terminal(self) -> bool {
        !matches!(self, Self::Accumulating)
    }
}

// ==========================================================================
// GET /api/prep/register-lookup
// ==========================================================================

/// Contract v2 (WP-AC2, API level 4): every document THIS USER can see whose
/// display name equals the one asked about. Was `{"exists": bool}`.
///
/// A document above the user's clearance or in a compartment they cannot see
/// is simply absent, so "none you can see" and "none at all" are the same
/// empty list. The app must present an empty list as "no document of this
/// name" and must never hint that the answer could be incomplete, because the
/// hint is the leak.
#[derive(Debug, Clone, Deserialize)]
pub struct RegisterLookup {
    pub matches: Vec<RegisterMatch>,
}

/// One visible document with the same display name: a "Replace it" target.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct RegisterMatch {
    /// The identity (`<stem>__<12 hex>.<ext>`, or a legacy document's own
    /// name). What `TokenRequest::replace` carries back.
    pub document: String,
    pub display_name: String,
    pub level: MatchLevel,
    /// ISO 8601, or `None` when the appliance does not know.
    pub added_at: Option<String>,
    pub added_by: Option<String>,
}

/// The target's current classification. `rank` is the wire identity the
/// review dialog matches against `assignable_classifications`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct MatchLevel {
    pub rank: i32,
    pub code: String,
    pub label: String,
}

// ---------------------------------------------------------------------------
// WP-RT1 — the workstation runtime the appliance serves
// ---------------------------------------------------------------------------

/// `GET /api/prep/runtime/manifest`. When `available` is false, `reason` says
/// why (nothing published, a different Docling, a piece still being copied)
/// and the rest is empty.
#[derive(Debug, Clone, Deserialize)]
pub struct RuntimeManifest {
    pub available: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub runtime_id: String,
    #[serde(default)]
    pub docling_version: String,
    #[serde(default)]
    pub pieces: Vec<RuntimePiece>,
}

/// `GET /api/installer` (routers/installer.py): the desktop installer an
/// administrator uploaded. `build` is the commit in its file name, when the
/// build script put one there.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct InstallerInfo {
    pub available: bool,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub build: Option<String>,
    #[serde(default)]
    pub uploaded_at: Option<String>,
}

/// One downloadable piece. `role` is `python`, `docling` or `media`; `name`
/// is `<role>-<first 16 hex of sha256>.zip`, so it never changes content.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct RuntimePiece {
    pub role: String,
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}

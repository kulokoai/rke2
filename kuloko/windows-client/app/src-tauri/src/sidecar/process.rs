//! Spawn and drive the Docling sidecar.
//!
//! Descended from MyButler's `content/document/subprocess.rs`, which exists
//! for a reason worth restating: parsers are memory-unsafe in practice, not
//! via `unsafe` but by allocating wildly on malformed input. A corrupt `.xls`
//! once asked MyButler's spreadsheet parser for ~592 GB and the global
//! allocator ABORTED the whole process. An abort is uncatchable in-process,
//! so the only robust containment is a child process the OS can reclaim.
//!
//! Three differences from the MyButler original, each deliberate:
//!
//!   1. **The child is Python, not this executable re-invoked.** Docling has
//!      no Rust binding. Phase 2 swaps the interpreter for a packaged
//!      single-file executable; nothing above this module knows which.
//!
//!   2. **The protocol is request/response, not one-shot.** Phase 1 sends one
//!      `convert` per process, but the ~7 s interpreter and model-load cost
//!      means Phase 2 must pool and recycle these. Framing it now costs
//!      nothing; retrofitting it later would change every call site.
//!
//!   3. **A failure here is NOT silently swallowed.** MyButler returned an
//!      empty string so the indexer treated a failed parse as "no text". This
//!      app must not: an empty extraction and a failed extraction mean
//!      completely different things to the appliance, and pretending a crash
//!      produced an empty document would submit a lie. A failure propagates,
//!      the file is marked `extraction failed`, and the user sends the source
//!      alone for the appliance to parse (G-3). Fallback is never failure, but
//!      it must be an *honest* fallback.
//!
//! ## The two deadlocks
//!
//! Both were hit for real while building this, and both are silent:
//!
//!   * **stdout read-ahead.** Reading a `BufReader` line-wise is fine, but the
//!     child must not iterate its own stdin with read-ahead buffering or it
//!     blocks until EOF. Fixed on the Python side.
//!
//!   * **stderr backpressure.** The sidecar redirects its fd 1 to stderr so
//!     library chatter cannot corrupt the framing — which means every line
//!     Docling, torch and transformers print lands on stderr. A conversion
//!     easily exceeds the pipe buffer, and a child blocked writing stderr
//!     never answers on stdout. **stderr must be drained continuously, on its
//!     own task, for the entire life of the child.** See `spawn_stderr_pump`.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout};

/// Protocol version this parent speaks. The sidecar reports its own in
/// `probe`; a mismatch is a hard error rather than a best-effort guess,
/// because a misframed payload is indistinguishable from a corrupt document.
pub const EXPECTED_PROTOCOL_VERSION: u32 = 2;

/// Floor for a single `convert` before killing the child.
///
/// Generous: the spike measured 26-29 s for a 2-page PDF with large embedded
/// images, and a 200-page scanned document is far worse. A timeout that fires
/// on a legitimately slow document turns into an unnecessary fallback, which
/// costs the appliance exactly the CPU this product exists to save.
pub const CONVERT_TIMEOUT: Duration = Duration::from_secs(20 * 60);

/// Ceiling, whatever the input size. A parse still running after this is
/// wedged, not slow.
pub const CONVERT_TIMEOUT_MAX: Duration = Duration::from_secs(6 * 60 * 60);

/// Extra budget per megabyte, for a document.
///
/// A flat 20 minutes was right while every input was a document, and it still
/// is for one. This only keeps a very large PDF from being killed for being
/// large.
const DOCUMENT_TIMEOUT_PER_MB: Duration = Duration::from_secs(30);

/// Extra budget per megabyte, for audio.
///
/// Eight times the document rate, and measured rather than guessed:
/// `turbo` transcribed a 237 s clip in 192 s on this workstation — **1.24x
/// realtime**, CPU-only, through openai-whisper's fp32 torch path. (The
/// CTranslate2 int8 backend is several times faster, but it is not what
/// `InlineAsrNativeWhisperOptions` runs.)
///
/// Size is a poor proxy for audio duration and the error runs the WRONG WAY.
/// Bitrate sets megabytes-per-minute, so the lower the bitrate the more audio
/// arrives per megabyte — and low bitrate is exactly what voice recordings
/// are. At 189 kbit/s an hour is ~85 MB; at 32 kbit/s mono the same hour is
/// ~14 MB. A per-MB budget tuned on the first silently under-funds the
/// second by a factor of six, which would kill precisely the long interview
/// recordings that most need the bypass.
///
/// So this is sized against the worst realistic case: 32 kbit/s mono, where
/// 1 MB is ~4.2 minutes of audio and therefore ~200 s of compute at the
/// measured rate. 240 s/MB leaves ~20% headroom there and is merely generous
/// at ordinary bitrates, where `CONVERT_TIMEOUT_MAX` caps it anyway.
const AUDIO_TIMEOUT_PER_MB: Duration = Duration::from_secs(240);

/// Extra budget per megabyte, for video (WP-PV1).
///
/// A video is its soundtrack's transcription (the same ~1.24x realtime as
/// audio) plus frame sampling, one ffmpeg seek per frame. Its bitrate is set
/// by the PICTURE, so far more megabytes arrive per minute than for audio and
/// the audio rate would hand any real video the ceiling. Sized against the
/// lean end of evidence video instead: a 480p body-worn or screen recording
/// at ~0.5 Mbit/s is ~3.75 MB a minute, ~75 s of compute at the measured rate
/// — 30 s/MB leaves headroom there. A 1080p file reaches
/// `CONVERT_TIMEOUT_MAX` (6 h) within ~700 MB, which a 6-hour video would
/// need anyway; anything longer is wedged or belongs to the appliance.
const VIDEO_TIMEOUT_PER_MB: Duration = Duration::from_secs(30);

/// What kind of work one `convert` is, for budgeting purposes.
///
/// Deliberately coarse. This is not a second format registry — the sidecar
/// owns that — it is the parent's answer to "how long is too long", and the
/// only distinction that has ever mattered is transcription versus everything
/// else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Document,
    Audio,
    /// WP-PV1: transcription of the soundtrack plus frame sampling.
    Video,
}

impl MediaKind {
    /// Classify by extension, matching the sidecar's AUDIO and VIDEO formats.
    ///
    /// A miss is harmless in one direction only: an audio or video file
    /// misread as a document gets the shorter budget and may fall back. It
    /// cannot cause a spill, and the appliance still ingests the file.
    pub fn of(path: &Path) -> Self {
        const AUDIO: [&str; 6] = ["wav", "mp3", "m4a", "aac", "ogg", "flac"];
        const VIDEO: [&str; 5] = ["mp4", "avi", "mov", "mkv", "webm"];
        let extension = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        match extension.as_deref() {
            Some(e) if AUDIO.contains(&e) => Self::Audio,
            Some(e) if VIDEO.contains(&e) => Self::Video,
            _ => Self::Document,
        }
    }

    fn per_megabyte(self) -> Duration {
        match self {
            Self::Document => DOCUMENT_TIMEOUT_PER_MB,
            Self::Audio => AUDIO_TIMEOUT_PER_MB,
            Self::Video => VIDEO_TIMEOUT_PER_MB,
        }
    }
}

/// How long to allow for one document, given its size on disk and its kind.
pub fn convert_timeout_for(source_len: u64, kind: MediaKind) -> Duration {
    let megabytes = source_len / (1024 * 1024);
    CONVERT_TIMEOUT
        .saturating_add(
            kind.per_megabyte()
                .saturating_mul(megabytes.min(u32::MAX as u64) as u32),
        )
        .min(CONVERT_TIMEOUT_MAX)
}

/// `probe` only loads the settings module, not the models — it should answer
/// in well under a second.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(60);
/// A cold model load (first run after boot, antivirus scanning every DLL)
/// can take minutes on a slow disk; the warm-up is in the background, so a
/// generous limit costs nothing.
pub const WARM_TIMEOUT: Duration = Duration::from_secs(600);

/// `expand` reads a zip's central directory or walks a PST's node tree. It
/// decodes no member, so it is bounded by structure rather than by content —
/// but a mailbox with tens of thousands of items is a real walk.
pub const EXPAND_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// A response header from the sidecar, plus its payload if it had one.
#[derive(Debug)]
pub struct Response {
    pub header: ResponseHeader,
    pub payload: Option<Vec<u8>>,
}

#[derive(Debug, Default, Deserialize)]
pub struct ResponseHeader {
    pub id: Option<String>,
    /// Deliberately NOT `#[serde(default)]`. A result that does not say
    /// whether it succeeded is malformed, and treating a missing `ok` as
    /// `false` would turn a framing bug into a silent parse failure — which
    /// for this app means a document falling back with no explanation.
    ///
    /// Progress frames legitimately have no `ok` and are parsed separately;
    /// see `read_response`.
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub error_kind: Option<String>,
    #[serde(default)]
    pub payload_bytes: Option<usize>,
    #[serde(default)]
    pub protocol_version: Option<u32>,
    #[serde(default)]
    pub docling_version: Option<String>,
    #[serde(default)]
    pub python_version: Option<String>,
    #[serde(default)]
    pub profile_hash: Option<String>,
    #[serde(default)]
    pub profile_refusal: Option<ProfileRefusal>,
    #[serde(default)]
    pub hardening: Vec<String>,
    /// What the sidecar computes on: torch build, GPU visible or not, and the
    /// device Whisper ran on. Hardware and versions only (sidecar/compute.py),
    /// logged at INFO - release builds drop the sidecar's stderr, so this is
    /// the only way a log can show whether transcription used the GPU.
    #[serde(default)]
    pub compute: Option<Value>,
    /// WP-P1: what the extraction payload is (`text/markdown` under the
    /// appliance's docling-serve profile, `application/json` for the legacy
    /// DoclingDocument profile) and whether it came from an OCR-enabled pass.
    #[serde(default)]
    pub payload_media_type: Option<String>,
    #[serde(default)]
    pub ocr_pass: Option<bool>,
    /// A sentence written for the end user, on a refusal this client made
    /// deliberately — a format it will not decode, a container it will not
    /// expand. Absent on a Docling failure, whose text names a failure mode
    /// rather than something a user can act on.
    #[serde(default)]
    pub user_message: Option<String>,
    #[serde(default)]
    pub member_count: Option<usize>,
    /// True on a progress frame — an operation still in flight, not a result.
    #[serde(default)]
    pub progress: bool,
    #[serde(default)]
    pub done: Option<u64>,
    #[serde(default)]
    pub total: Option<u64>,
    #[serde(default)]
    pub stage: Option<String>,
    /// WP-GPU1: on a prepared video, Whisper's device and seconds per phase.
    #[serde(default)]
    pub timing: Option<VideoTiming>,
}

/// WP-GPU1: how a video was prepared, for the support log. Device names, a GPU
/// model and seconds only: nothing from the video, no filename.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct VideoTiming {
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub gpu: Option<String>,
    #[serde(default)]
    pub cpu_fallback: Option<String>,
    #[serde(default)]
    pub phase_seconds: std::collections::BTreeMap<String, f64>,
}

impl VideoTiming {
    /// One log line's worth: `transcribing=12.3s scenes=1.0s ...`, in the
    /// order the phases run.
    pub fn phases_line(&self) -> String {
        const ORDER: [&str; 5] = ["transcribing", "scenes", "scanning", "reading-text", "describing"];
        ORDER
            .iter()
            .filter_map(|p| self.phase_seconds.get(*p).map(|s| format!("{p}={s:.1}s")))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

impl ResponseHeader {
    /// Wrap a progress frame so it can travel the same path as a response.
    ///
    /// `ok: false` because a frame is not a result and must never read as a
    /// successful one. It never reaches a caller anyway — `request_reporting`
    /// consumes it — but a frame that leaked through claiming success would be
    /// the worst possible shape for this bug to take.
    fn progress(progress: Progress) -> Self {
        Self {
            ok: false,
            progress: true,
            done: Some(progress.done),
            total: progress.total,
            stage: Some(progress.stage),
            ..Default::default()
        }
    }

    fn progress_frame(&self) -> Option<Progress> {
        if !self.progress {
            return None;
        }
        Some(Progress {
            done: self.done.unwrap_or(0),
            total: self.total,
            stage: self.stage.clone().unwrap_or_default(),
        })
    }
}

/// How far through a long operation the sidecar is.
///
/// COUNTS ONLY, and that is a rule rather than a convenience: this crosses the
/// same boundary a response does and is forwarded to the frontend and the log,
/// so it is held to the same standard as stderr. No subject, no filename, no
/// folder name, no sender.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Progress {
    pub done: u64,
    /// `None` while the total is not yet known. A PST's item count only exists
    /// after a pass over its folders, so that phase is genuinely
    /// indeterminate — and says so rather than inventing a denominator.
    pub total: Option<u64>,
    pub stage: String,
}

/// What a container held, and what could not be read out of it.
#[derive(Debug, Deserialize)]
pub struct MemberListing {
    pub members: Vec<ContainerMember>,
    /// Ways this listing is INCOMPLETE, worded for the end user.
    ///
    /// Never empty for a container that partly failed, and never swallowed.
    /// A member list that silently omitted what the reader could not see
    /// would tell an investigator the container held less than it does, and
    /// they would have no way to know — a false negative in evidence rather
    /// than a missing feature. Measured on a real 38 MB mailbox: 1,443 of
    /// 2,556 messages would have lost their attachments this way.
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// One document inside a container.
///
/// `entry` is an opaque handle the sidecar's reader understands — a zip name,
/// a PST node identifier. It is NEVER a filesystem path and must never be
/// joined onto one.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ContainerMember {
    pub entry: String,
    /// Sanitised to a leaf, for display and for the filename claim.
    pub name: String,
    /// What the container actually said, including folder path. Provenance —
    /// "Inbox" and "Deleted Items" are not the same finding.
    pub raw_name: String,
    pub size_bytes: u64,
    /// Why this member cannot be prepared locally, or `None`.
    ///
    /// Blocked is not dropped: the member still goes to the appliance and the
    /// appliance parses it.
    pub blocked: Option<String>,
    /// Something incomplete about THIS member the user must be told — an
    /// attachment list the reader could not resolve, say. Nothing failed and
    /// the member is sent normally; what is missing is part of what the
    /// container holds.
    #[serde(default)]
    pub note: Option<String>,
}

/// The sidecar's report that it will not run this extraction profile.
///
/// Not an error: `probe` still succeeds and still returns the profile hash,
/// because the parent needs both to explain the handshake result. See
/// `docs/ADR-003-profile-refusal.md`.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ProfileRefusal {
    /// Diagnostic, for the log. Names the option, never the document.
    pub reason: String,
    /// Written for the end user, shown verbatim.
    pub message: String,
}

/// Where the sidecar lives and what environment it needs.
#[derive(Debug, Clone)]
pub struct SidecarConfig {
    /// Phase 1: the venv's `python.exe`. Phase 2: the packaged executable,
    /// at which point `script` becomes `None`.
    pub program: PathBuf,
    pub script: Option<PathBuf>,
    /// A private, per-run, ACL-restricted directory. Created by the parent;
    /// `TEMP`, `TMP` and `TMPDIR` are all pointed at it before spawn, because
    /// Python resolves them in that order and stops at the first one set.
    pub temp_dir: PathBuf,
    /// Where the installer pre-seeded the model weights. Read-only to the
    /// sidecar, and nothing document-derived is ever written here.
    pub models_dir: PathBuf,
    /// The appliance-matched Docling weights (`KULOKO_PREP_DOCLING_ARTIFACTS`
    /// for the sidecar). `None` leaves the variable to the parent environment,
    /// which is how the developer launchers supply it.
    pub docling_artifacts: Option<PathBuf>,
    /// Video profile v3: the runtime's vision piece (`KULOKO_PREP_VISION`),
    /// so the sidecar describes a video's frames here. `None`: the appliance
    /// describes them, as before.
    pub vision_dir: Option<PathBuf>,
}

/// A live sidecar process.
pub struct Sidecar {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl Sidecar {
    /// Spawn a sidecar and wait for it to report readiness.
    ///
    /// Fails if the child cannot start, or if it refuses to start because a
    /// containment precondition is not met — which is the correct outcome: a
    /// sidecar running without the temp redirect and the offline flags is a
    /// sidecar that can write classified page images to the user's disk and
    /// reach the network for models.
    pub async fn spawn(config: &SidecarConfig) -> Result<Self> {
        let mut command = tokio::process::Command::new(&config.program);
        if let Some(script) = &config.script {
            command.arg(script);
        }

        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // Run from the private temp directory. This is where
            // `<cwd>/debug/` would land if Docling's visualisation settings
            // were ever tripped — the spike found they write fully rendered,
            // legible page images there, with the source filename in the
            // directory name.
            .current_dir(&config.temp_dir)
            .env("KULOKO_PREP_TEMP", &config.temp_dir)
            .env("TEMP", &config.temp_dir)
            .env("TMP", &config.temp_dir)
            .env("TMPDIR", &config.temp_dir)
            // Constraint 4. Docling fetches layout/table models from Hugging
            // Face and RapidOCR fetches OCR weights from modelscope.cn on
            // first use. Models are pre-seeded by the installer; these make a
            // missing model a loud failure rather than a silent download.
            .env("HF_HUB_OFFLINE", "1")
            .env("TRANSFORMERS_OFFLINE", "1")
            .env("HF_DATASETS_OFFLINE", "1")
            // Where the installer pre-seeded the Whisper checkpoints.
            //
            // The offline flags above do NOT cover this: openai-whisper
            // fetches from openaipublic.azureedge.net, not Hugging Face, and
            // `whisper.load_model` has no `local_files_only` on the non-distil
            // path — given a missing checkpoint it downloads. The sidecar
            // therefore asserts the file is present before building the
            // converter and refuses the profile if it is not. This variable
            // only tells it where to look.
            .env("KULOKO_PREP_MODELS", &config.models_dir)
            // Cap the numeric libraries' thread pools.
            //
            // OpenBLAS, MKL and OMP each size a pool from the CPU count and
            // each reserves a per-thread arena, so on a many-core machine one
            // sidecar can reserve hundreds of megabytes before doing any work.
            // Phase 2 runs 2-3 of these at once, which multiplies it.
            //
            // Observed as `OpenBLAS error: Memory allocation still failed
            // after 10 retries` during a full test run — a container walk that
            // touches no numeric code at all, killed by pools allocated at
            // import. `efficiency.rs` already decides how many WORKERS to run;
            // this stops each one quietly claiming the whole machine.
            .env("OPENBLAS_NUM_THREADS", "4")
            .env("OMP_NUM_THREADS", "4")
            .env("MKL_NUM_THREADS", "4")
            .env("PYTHONIOENCODING", "utf-8")
            // Unbuffered, so a response is not sitting in the child's buffer
            // while the parent waits for it.
            .env("PYTHONUNBUFFERED", "1")
            // Isolation from whatever other Python the machine has. A
            // workstation's own PYTHONPATH / PYTHONHOME, or packages in the
            // user's site directory, must never be imported in place of the
            // runtime's - the extraction has to match the appliance exactly.
            .env_remove("PYTHONPATH")
            .env_remove("PYTHONHOME")
            .env_remove("PYTHONSTARTUP")
            .env("PYTHONNOUSERSITE", "1");
        if let Some(artifacts) = &config.docling_artifacts {
            command.env("KULOKO_PREP_DOCLING_ARTIFACTS", artifacts);
        }
        // Set or removed, never inherited: only the runtime's own vision
        // piece may describe frames (frame_captions.py).
        match &config.vision_dir {
            Some(vision) => command.env("KULOKO_PREP_VISION", vision),
            None => command.env_remove("KULOKO_PREP_VISION"),
        };

        // No console window flashing up per document. `tokio::process::Command`
        // exposes `creation_flags` directly on Windows — the `CommandExt`
        // import the std version needs is not required here.
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);

        // Backstop: a Sidecar dropped without `shutdown()` (an aborted
        // warm-up, a panicking task) takes its process with it, rather than
        // leaving a Python with document state and a handle on the session's
        // private temp directory running after the session is gone.
        command.kill_on_drop(true);

        let mut child = command
            .spawn()
            .with_context(|| format!("failed to spawn sidecar: {}", config.program.display()))?;

        let stdin = child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?;
        let stderr = child.stderr.take().ok_or_else(|| anyhow!("no stderr"))?;

        // MUST happen before the first request. See the module docs.
        spawn_stderr_pump(stderr);

        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
        })
    }

    /// Send a request and read its response, killing the child on timeout.
    async fn request(&mut self, request: Value, timeout: Duration) -> Result<Response> {
        self.request_reporting(request, timeout, |_| {}).await
    }

    /// Send a request, forwarding any progress frames that arrive before the
    /// response.
    ///
    /// The timeout covers the WHOLE operation, not the gap between frames —
    /// deliberately. A sidecar that keeps reporting progress while making none
    /// is exactly as wedged as a silent one, and a per-frame timeout would let
    /// it hold a worker slot forever by saying "still working" on a loop.
    async fn request_reporting(
        &mut self,
        request: Value,
        timeout: Duration,
        mut on_progress: impl FnMut(Progress),
    ) -> Result<Response> {
        let mut line = serde_json::to_vec(&request)?;
        line.push(b'\n');
        self.stdin
            .write_all(&line)
            .await
            .context("failed to write request to sidecar")?;
        self.stdin.flush().await.context("failed to flush sidecar stdin")?;

        let read = async {
            loop {
                let response = self.read_response().await?;
                match response.header.progress_frame() {
                    // A progress frame is consumed here and never reaches the
                    // caller, so every existing call site is unaffected by the
                    // protocol addition.
                    Some(progress) => on_progress(progress),
                    None => return Ok(response),
                }
            }
        };

        match tokio::time::timeout(timeout, read).await {
            Ok(result) => result,
            Err(_) => {
                // A wedged child holds a worker slot forever. Kill it; the
                // caller marks the file `extraction failed` and the user sends
                // the source alone for the appliance to parse.
                tracing::warn!(
                    timeout_secs = timeout.as_secs(),
                    "sidecar did not respond in time — killing"
                );
                let _ = self.child.kill().await;
                bail!("sidecar timed out after {}s", timeout.as_secs())
            }
        }
    }

    /// Read one header line, then exactly `payload_bytes` raw bytes.
    ///
    /// Length-prefixed framing is what makes a multi-megabyte extraction safe:
    /// the parent never scans for a delimiter inside content, so a payload
    /// containing newlines (all of them do — it is JSON) cannot desynchronise
    /// the stream.
    async fn read_response(&mut self) -> Result<Response> {
        let mut header_line = String::new();
        let read = self
            .stdout
            .read_line(&mut header_line)
            .await
            .context("failed to read sidecar response header")?;
        if read == 0 {
            bail!("sidecar closed stdout without responding (did it crash?)");
        }

        // Parsed as a Value first, then into the right shape.
        //
        // Not a flourish — it is the fix for a real defect. `ResponseHeader`
        // requires `ok`, correctly: a RESULT that does not say whether it
        // succeeded is malformed, and that requirement is load-bearing. But a
        // progress frame is not a result and carries no `ok`, so deserialising
        // every line as a `ResponseHeader` made the first progress frame of
        // every expansion fail with "sidecar sent a malformed response
        // header".
        //
        // The Python test harness could not catch it: `json.loads` is
        // schemaless and accepted frames this struct rejects, so the framing
        // test passed while the Rust path was broken. `a_progress_frame_is_
        // not_mistaken_for_a_response` tests this side of the boundary.
        let value: serde_json::Value = serde_json::from_str(header_line.trim())
            .with_context(|| "sidecar sent a malformed response header")?;

        if value.get("progress").and_then(|p| p.as_bool()) == Some(true) {
            let progress: Progress = serde_json::from_value(value)
                .with_context(|| "sidecar sent a malformed progress frame")?;
            return Ok(Response {
                header: ResponseHeader::progress(progress),
                payload: None,
            });
        }

        let header: ResponseHeader = serde_json::from_value(value)
            .with_context(|| "sidecar sent a malformed response header")?;

        let payload = match header.payload_bytes {
            Some(n) if n > 0 => {
                let mut buffer = vec![0u8; n];
                self.stdout
                    .read_exact(&mut buffer)
                    .await
                    .context("sidecar payload was shorter than its declared length")?;
                Some(buffer)
            }
            _ => None,
        };

        Ok(Response { header, payload })
    }

    /// Ask the sidecar what it is and whether it will run this profile.
    ///
    /// The answer feeds the version handshake. Note that the sidecar reports
    /// facts and refusals — it does not decide whether the client is
    /// acceptable. The appliance decides.
    /// Load docling and the profile's models now, so the first document
    /// parsed by this sidecar does not wait for them. Reads no document.
    /// Warm up, and return what this sidecar computes on (`compute`): torch
    /// build, whether a GPU is usable and which. `None` from an older sidecar.
    pub async fn warm(&mut self, profile: &Value) -> Result<Option<Value>> {
        let response = self
            .request(
                serde_json::json!({ "id": "warm", "op": "warm", "profile": profile }),
                WARM_TIMEOUT,
            )
            .await?;
        if !response.header.ok {
            bail!(
                "sidecar warm-up failed ({}): {}",
                response.header.error_kind.unwrap_or_default(),
                response.header.error.unwrap_or_default()
            );
        }
        Ok(response.header.compute)
    }

    pub async fn probe(&mut self, profile: &Value) -> Result<ProbeResult> {
        let response = self
            .request(
                serde_json::json!({ "id": "probe", "op": "probe", "profile": profile }),
                PROBE_TIMEOUT,
            )
            .await?;

        let header = response.header;
        if !header.ok {
            bail!(
                "sidecar probe failed ({}): {}",
                header.error_kind.unwrap_or_default(),
                header.error.unwrap_or_default()
            );
        }

        let protocol = header.protocol_version.unwrap_or(0);
        if protocol != EXPECTED_PROTOCOL_VERSION {
            bail!(
                "sidecar speaks protocol v{protocol}, this build expects v{EXPECTED_PROTOCOL_VERSION}"
            );
        }

        Ok(ProbeResult {
            docling_version: header
                .docling_version
                .ok_or_else(|| anyhow!("sidecar probe omitted docling_version"))?,
            python_version: header.python_version.unwrap_or_default(),
            profile_hash: header
                .profile_hash
                .ok_or_else(|| anyhow!("sidecar probe omitted profile_hash"))?,
            profile_refusal: header.profile_refusal,
            hardening: header.hardening,
            compute: header.compute,
        })
    }

    /// Parse one document. Returns Docling's native output, unmodified.
    ///
    /// The bytes returned here are the bytes uploaded and the bytes hashed.
    /// Nothing between this function and the multipart body may touch them —
    /// no trimming, no re-serialising, no normalising. The appliance's
    /// structural check and hash comparison both assume byte-for-byte
    /// fidelity, and so does the parity bar (client-bypassed chunks must be
    /// identical to web-upload chunks).
    pub async fn convert(
        &mut self,
        path: &Path,
        profile: &Value,
        source_len: u64,
        on_progress: impl FnMut(Progress),
    ) -> Result<Extraction> {
        let response = self
            .request_reporting(
                serde_json::json!({
                    "id": "convert",
                    "op": "convert",
                    "path": path,
                    "profile": profile,
                }),
                convert_timeout_for(source_len, MediaKind::of(path)),
                on_progress,
            )
            .await?;

        Self::extraction_from(response)
    }

    /// Turn one conversion response into an `Extraction`, or an error.
    ///
    /// Shared by `convert` and `convert_member` so a member and a loose file
    /// are handled identically on this side too — the sidecar already
    /// guarantees they produce identical bytes.
    fn extraction_from(response: Response) -> Result<Extraction> {
        let header = response.header;
        if !header.ok {
            // Deliberately does NOT include the path. The error text comes
            // from Docling and names the failure mode, not the content.
            bail!(
                "{}: {}",
                header.error_kind.unwrap_or_else(|| "parse_failed".into()),
                header.error.unwrap_or_default()
            );
        }

        if let Some(compute) = &header.compute {
            // Only a video's response carries it. No file name: hardware only.
            tracing::info!(target: "compute", %compute, "video prepared on this computer");
        }

        let bytes = response
            .payload
            .ok_or_else(|| anyhow!("sidecar reported success but sent no extraction"))?;

        // WP-GPU1: whether the workstation's GPU did the transcription, and
        // where the time went. Shipped log (info), so no filename here.
        if let Some(t) = &header.timing {
            let total: f64 = t.phase_seconds.values().sum();
            tracing::info!(
                device = %t.device,
                gpu = %t.gpu.as_deref().unwrap_or("-"),
                cpu_fallback = %t.cpu_fallback.as_deref().unwrap_or("-"),
                total_seconds = format!("{total:.1}"),
                phases = %t.phases_line(),
                "video prepared"
            );
        }

        Ok(Extraction {
            docling_version: header.docling_version.unwrap_or_default(),
            profile_hash: header.profile_hash.unwrap_or_default(),
            media_type: header
                .payload_media_type
                .unwrap_or_else(|| "application/json".into()),
            ocr_pass: header.ocr_pass.unwrap_or(false),
            bytes,
        })
    }

    /// Ask the child to exit, then make sure it has.
    /// List what is inside a container. Decodes no member's content.
    ///
    /// Expanding is not parsing and not ingesting: the result is a list of
    /// rows a human still classifies one by one. The container itself never
    /// acquires a classification, because a container does not have one.
    pub async fn expand(
        &mut self,
        path: &Path,
        on_progress: impl FnMut(Progress),
    ) -> Result<MemberListing> {
        let response = self
            .request_reporting(
                serde_json::json!({"id": "expand", "op": "expand", "path": path}),
                EXPAND_TIMEOUT,
                on_progress,
            )
            .await?;
        if !response.header.ok {
            // Deliberately does NOT include the path — same rule as `convert`.
            bail!(response
                .header
                .user_message
                .or(response.header.error)
                .unwrap_or_else(|| "this container could not be opened".into()));
        }
        let payload = response
            .payload
            .ok_or_else(|| anyhow!("expand returned no member list"))?;
        serde_json::from_slice(&payload)
            .context("expand returned a member list this build cannot read")
    }

    /// Read one member's bytes.
    ///
    /// The parent needs these for the source hash and for the upload; the
    /// sidecar needs them to parse. They are read twice rather than shared,
    /// which costs a re-parse of the zip central directory or the PST node
    /// tree — bounded, and cheaper than inventing a way to hand a buffer
    /// across the pipe twice.
    pub async fn read_member(&mut self, path: &Path, entry: &str) -> Result<Vec<u8>> {
        let response = self
            .request(
                serde_json::json!({
                    "id": "read-member", "op": "read-member",
                    "path": path, "entry": entry,
                }),
                CONVERT_TIMEOUT,
            )
            .await?;
        if !response.header.ok {
            bail!(response
                .header
                .user_message
                .or(response.header.error)
                .unwrap_or_else(|| "this item could not be read".into()));
        }
        response
            .payload
            .ok_or_else(|| anyhow!("read-member returned no bytes"))
    }

    /// Parse one member of a container, from memory.
    pub async fn convert_member(
        &mut self,
        path: &Path,
        entry: &str,
        profile: &Value,
        member_len: u64,
    ) -> Result<Extraction> {
        let response = self
            .request(
                serde_json::json!({
                    "id": "convert-member", "op": "convert-member",
                    "path": path, "entry": entry, "profile": profile,
                }),
                // A member is a document, never audio — audio members are
                // refused before they reach here — so the document budget is
                // the right one.
                convert_timeout_for(member_len, MediaKind::Document),
            )
            .await?;
        Self::extraction_from(response)
    }

    pub async fn shutdown(mut self) {
        let _ = self
            .request(serde_json::json!({ "id": "bye", "op": "shutdown" }), Duration::from_secs(10))
            .await;
        // `shutdown` is best-effort; the kill is not. A leaked Python process
        // holding a Docling model is hundreds of megabytes of resident memory.
        let _ = self.child.kill().await;
    }
}

#[derive(Debug, Clone)]
pub struct ProbeResult {
    pub docling_version: String,
    pub python_version: String,
    pub profile_hash: String,
    pub profile_refusal: Option<ProfileRefusal>,
    pub hardening: Vec<String>,
    pub compute: Option<Value>,
}

/// One document's extraction, and the engine that produced it.
///
/// Under the real appliance's `docling-serve` profile (WP-P1) `bytes` is the
/// Markdown docling-serve itself would produce — the appliance's chunker
/// consumes `md_content`, so that is what parity means. Under the legacy
/// per-option profile it is the serialised `DoclingDocument`. `media_type`
/// says which; `ocr_pass` says whether the pass ran with OCR enabled, which the
/// appliance's chunker needs to treat a short result as final.
#[derive(Debug)]
pub struct Extraction {
    pub docling_version: String,
    pub profile_hash: String,
    pub media_type: String,
    pub ocr_pass: bool,
    pub bytes: Vec<u8>,
}

/// Continuously drain the child's stderr for its entire life.
///
/// Not optional. See the module docs — the sidecar redirects fd 1 here, so
/// this carries every line Docling and its dependencies print. If nobody
/// reads it, the pipe fills, the child blocks mid-write, and it never answers
/// on stdout. The parent then waits for a response the child cannot send.
///
/// Logged at `debug!`, which `release_max_level_info` compiles out of release
/// builds entirely — so sidecar chatter cannot reach a shipped log file even
/// if a future Docling version starts printing something it should not.
fn spawn_stderr_pump(stderr: ChildStderr) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            tracing::debug!(target: "sidecar", "{line}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::path::PathBuf;

    const MB: u64 = 1024 * 1024;

    /// WP-GPU1: the sidecar's `timing` parses, phases log in run order, and a
    /// header without it (a CPU runtime's older sidecar) still parses.
    #[test]
    fn video_timing_parses_and_logs_in_phase_order() {
        let h: ResponseHeader = serde_json::from_str(
            r#"{"ok":true,"timing":{"device":"cuda:0","gpu":"NVIDIA RTX A2000","cpu_fallback":null,
                "phase_seconds":{"reading-text":2.5,"transcribing":40.0,"scanning":3.0,"scenes":1.25}}}"#,
        )
        .unwrap();
        let t = h.timing.unwrap();
        assert_eq!(t.device, "cuda:0");
        assert_eq!(t.phases_line(), "transcribing=40.0s scenes=1.2s scanning=3.0s reading-text=2.5s");
        let old: ResponseHeader = serde_json::from_str(r#"{"ok":true}"#).unwrap();
        assert!(old.timing.is_none());
    }

    /// Measured on this workstation: `turbo` transcribed 237 s of audio in
    /// 192 s, CPU-only, through openai-whisper's fp32 torch path. Every
    /// audio budget below is checked against this rather than against a
    /// vendor claim.
    const REALTIME_FACTOR: f64 = 237.0 / 192.0;

    /// Seconds of compute a recording of `minutes` at `kbits` will need.
    fn compute_needed(minutes: f64) -> Duration {
        Duration::from_secs_f64(minutes * 60.0 / REALTIME_FACTOR)
    }

    /// Megabytes a recording of `minutes` at `kbits` occupies.
    fn size_of(minutes: f64, kbits: f64) -> u64 {
        (minutes * 60.0 * kbits * 1000.0 / 8.0) as u64
    }

    /// The defect that broke every expansion, on the side that had it.
    ///
    /// A progress frame carries no `ok` — it is not a result. `ResponseHeader`
    /// requires `ok`, correctly. Deserialising every line as a
    /// `ResponseHeader` therefore failed on the FIRST progress frame of every
    /// expansion, with "sidecar sent a malformed response header".
    ///
    /// The Python harness could not catch this: `json.loads` is schemaless and
    /// accepted frames this struct rejects, so the framing test passed while
    /// the Rust path was broken end to end. A cross-language protocol needs a
    /// test on BOTH sides of the wire; one side proves only its own half.
    ///
    /// The bytes below are copied from a real frame emitted while expanding a
    /// 2,556-message mailbox.
    #[test]
    fn a_progress_frame_is_not_mistaken_for_a_response() {
        for line in [
            r#"{"id":"expand","progress":true,"done":0,"total":2556,"stage":"listing"}"#,
            r#"{"id":"expand","progress":true,"done":25,"total":2556,"stage":"listing"}"#,
            // Indeterminate phase: a PST's total is unknown until its folders
            // have been walked, so `total` is null and must stay parseable.
            r#"{"id":"expand","progress":true,"done":0,"total":null,"stage":"counting"}"#,
        ] {
            let value: serde_json::Value = serde_json::from_str(line).expect("valid JSON");
            assert_eq!(
                value.get("progress").and_then(|p| p.as_bool()),
                Some(true),
                "the frame must be recognisable as progress BEFORE typed parsing"
            );
            let progress: Progress =
                serde_json::from_value(value).expect("a progress frame must parse");
            assert_eq!(progress.stage.is_empty(), false);
        }
    }

    /// The other half of the same rule: a real response still must declare
    /// `ok`, and a response that omits it is still malformed.
    #[test]
    fn a_response_without_ok_is_still_malformed() {
        let header = r#"{"id":"convert","payload_bytes":41238}"#;
        let value: serde_json::Value = serde_json::from_str(header).unwrap();
        assert!(value.get("progress").is_none());
        assert!(
            serde_json::from_value::<ResponseHeader>(value).is_err(),
            "a result that does not say whether it succeeded is malformed"
        );
    }

    /// A real response parses, progress frame handling notwithstanding.
    #[test]
    fn an_ordinary_response_still_parses() {
        let line = r#"{"id":"convert","ok":true,"payload_bytes":41238,"docling_version":"2.127.0"}"#;
        let value: serde_json::Value = serde_json::from_str(line).unwrap();
        assert_ne!(value.get("progress").and_then(|p| p.as_bool()), Some(true));
        let header: ResponseHeader = serde_json::from_value(value).expect("parses");
        assert!(header.ok);
        assert!(!header.progress);
        assert_eq!(header.payload_bytes, Some(41238));
    }

    /// A small document gets the flat budget the spike sized.
    #[test]
    fn a_small_document_keeps_the_original_budget() {
        assert_eq!(convert_timeout_for(0, MediaKind::Document), CONVERT_TIMEOUT);
        assert_eq!(
            convert_timeout_for(512 * 1024, MediaKind::Document),
            CONVERT_TIMEOUT
        );
    }

    #[test]
    fn audio_is_recognised_by_extension() {
        for name in ["interview.mp3", "CALL.WAV", "clip.m4a", "x.flac"] {
            assert_eq!(MediaKind::of(&PathBuf::from(name)), MediaKind::Audio, "{name}");
        }
        for name in ["bodycam.mp4", "CCTV.MOV", "a.avi", "b.mkv", "c.webm"] {
            assert_eq!(MediaKind::of(&PathBuf::from(name)), MediaKind::Video, "{name}");
        }
        for name in ["warrant.pdf", "notes.docx", "scan.tiff", "noext"] {
            assert_eq!(
                MediaKind::of(&PathBuf::from(name)),
                MediaKind::Document,
                "{name}"
            );
        }
    }

    /// The case the flat 20 minutes got wrong: an hour of interview audio
    /// needs ~48 minutes of Whisper, and the old constant killed it at 20.
    #[test]
    fn an_hour_of_audio_outlives_the_flat_budget() {
        let size = size_of(60.0, 189.0);
        let budget = convert_timeout_for(size, MediaKind::Audio);
        assert!(budget > CONVERT_TIMEOUT);
        assert!(
            budget > compute_needed(60.0),
            "an hour at 189 kbit/s needs {:?}, budget was {budget:?}",
            compute_needed(60.0)
        );
    }

    /// The trap a per-MB budget sets, and the reason `AUDIO_TIMEOUT_PER_MB`
    /// is eight times the document rate.
    ///
    /// Bitrate sets megabytes-per-minute, so LOWER bitrate means MORE audio
    /// per megabyte and more compute per megabyte. Voice recordings are the
    /// low-bitrate case, so a rate tuned on music under-funds exactly the
    /// long interview recordings that most need the bypass.
    #[test]
    fn a_long_low_bitrate_voice_recording_is_not_killed_early() {
        for (minutes, kbits) in [(60.0, 32.0), (60.0, 64.0), (90.0, 48.0), (30.0, 32.0)] {
            let budget = convert_timeout_for(size_of(minutes, kbits), MediaKind::Audio);
            let needed = compute_needed(minutes);
            assert!(
                budget > needed,
                "{minutes} min at {kbits} kbit/s needs {needed:?} but was budgeted {budget:?}"
            );
        }
    }

    /// WP-PV1: a lean evidence video — 480p at ~0.5 Mbit/s, where a megabyte
    /// is the most minutes of soundtrack a video realistically carries — is
    /// funded for its transcription, which dominates the work.
    #[test]
    fn a_lean_evidence_video_is_not_killed_early() {
        for minutes in [10.0, 60.0, 120.0] {
            let budget = convert_timeout_for(size_of(minutes, 500.0), MediaKind::Video);
            let needed = compute_needed(minutes);
            assert!(
                budget > needed,
                "{minutes} min at 500 kbit/s needs {needed:?} but was budgeted {budget:?}"
            );
        }
    }

    /// Slow is not the same as wedged. A child still running after the ceiling
    /// holds a worker slot forever, which is what the kill exists to prevent.
    #[test]
    fn the_budget_is_capped_however_large_the_input() {
        for kind in [MediaKind::Document, MediaKind::Audio, MediaKind::Video] {
            assert_eq!(convert_timeout_for(u64::MAX, kind), CONVERT_TIMEOUT_MAX);
            assert_eq!(convert_timeout_for(100_000 * MB, kind), CONVERT_TIMEOUT_MAX);
        }
    }

    /// Guards the `as u32` narrowing in `convert_timeout_for`. An overflow
    /// there would wrap to a tiny timeout and kill every large file instantly.
    #[test]
    fn a_pathological_size_does_not_wrap_to_a_short_timeout() {
        for size in [u64::MAX, u64::MAX - 1, (u32::MAX as u64) * MB] {
            for kind in [MediaKind::Document, MediaKind::Audio, MediaKind::Video] {
                assert!(
                    convert_timeout_for(size, kind) >= CONVERT_TIMEOUT,
                    "size {size} produced a shorter budget than the floor"
                );
            }
        }
    }
}

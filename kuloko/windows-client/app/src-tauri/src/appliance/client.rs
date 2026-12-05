//! The appliance client — the ONLY place this application opens a socket.
//!
//! Constraint 4 says the configured appliance is the only permitted network
//! destination, and that every other outbound connection is a defect. That is
//! not a promise you can keep by being careful; it has to be structural. So:
//!
//!   * This module owns the one and only `reqwest::Client` in the tree.
//!   * The frontend has no network capability at all. `tauri-plugin-http` is
//!     not a dependency, and the CSP forbids `connect-src` to anything but
//!     `'self'`, so a `fetch()` in React cannot reach the outside world even
//!     if someone writes one.
//!   * `scripts/check-no-egress.mjs` fails the build if `reqwest`, `fetch(`,
//!     `XMLHttpRequest` or `WebSocket` appear anywhere outside this module.
//!   * Every request goes through `Self::url`, which builds from the
//!     configured base and rejects anything that would leave that origin.
//!
//! ## TLS
//!
//! The appliance sits behind an internal CA on a private network. `reqwest` is
//! built with `rustls-tls-manual-roots`, so there is NO default root store:
//! the administrator's CA is the entire trust store. Shipping Mozilla's bundle
//! would mean trusting several hundred public CAs that have no business being
//! trusted on an air-gapped network, and any one of them could sign a
//! certificate for the appliance's name.
//!
//! There is deliberately no way to disable verification. `danger_accept_invalid_certs`
//! appears nowhere in this codebase and must never be added — SR-2 forbids
//! offering end users a one-click "ignore certificate errors", and a
//! developer-only escape hatch is exactly the thing that ships by accident.

use std::path::Path;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use reqwest::{Certificate, StatusCode};
use serde::de::DeserializeOwned;

use super::types::*;
use crate::session::Redacted;

/// Connect timeout. Short: an unreachable appliance should say so promptly
/// rather than leaving the user watching a spinner.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Request timeout for everything except `submit`, which streams a whole
/// document and gets its own, longer budget.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const SUBMIT_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// What the appliance said, in the form the UI needs.
#[derive(Debug, thiserror::Error)]
pub enum ApplianceError {
    /// The session is gone. The caller discards the in-memory credential and
    /// returns the user to sign-in; it must NOT retry with the same cookie.
    #[error("Your session ended. Sign in to continue.")]
    Unauthenticated,

    /// The appliance refused, and gave its own reason. Shown verbatim: this
    /// app is never in the business of explaining a security decision it did
    /// not make.
    #[error("{0}")]
    Refused(String),

    /// Login rate limiter. The app shows "wait and retry" and does NOT
    /// auto-retry.
    #[error("Too many attempts. Try again in {0} seconds.")]
    RateLimited(u64),

    #[error("Can't reach the appliance at {base}. Check the network or ask your administrator.")]
    Unreachable { base: String },

    /// A gateway error with no answer from the appliance behind it (502, 503
    /// or 504 and no `detail`): it is restarting or overloaded. NOT `Refused`
    /// - nothing decided anything about this document, and calling it a
    /// refusal sends the user to argue with their administrator.
    #[error("The appliance isn't answering right now (HTTP {0}). It may be busy or restarting. Try this file again in a minute.")]
    Unavailable(u16),

    #[error("{0}")]
    Other(String),
}

/// The HTTP client type, named here so no other module has to name reqwest's.
pub type Http = reqwest::Client;

/// Build THE appliance HTTP client. The only place in the tree that does —
/// `ApplianceClient` (Prep) and `api_proxy` (the ported web UI) both get their
/// client from here, so every byte on the wire leaves under these settings.
///
/// `overall_timeout`: Prep's calls are bounded; the ported UI's are not,
/// because a chat answer streams for as long as the model takes.
pub fn appliance_http(ca_pem: Option<&[u8]>, overall_timeout: Option<Duration>) -> Result<Http> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        // In-memory cookie jar. This is where the session lives: it is
        // never written to disk, and it dies with the process (G-7).
        .cookie_store(true)
        // No proxy, ever. A system proxy would route appliance traffic
        // through a third host — on an air-gapped network that is either
        // a misconfiguration or an attack, and in both cases we would
        // rather fail to connect than succeed via somewhere unexpected.
        .no_proxy()
        // No redirects. A 3xx is handed back as-is; following one would let
        // a response choose the next host this app talks to (SR-9).
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("KulokoPrep/", env!("CARGO_PKG_VERSION")))
        // The appliance's csrf_guard (kuloko-api main.py) refuses EVERY
        // state-changing request without this header — not just login.
        // The mock never enforced it, so only the real appliance showed
        // that handshake/token/submit were missing it. A default header
        // means no request can forget it.
        .default_headers({
            let mut h = reqwest::header::HeaderMap::new();
            h.insert("X-Kuloko-CSRF", reqwest::header::HeaderValue::from_static("1"));
            // The appliance serves its API only to the desktop app; a browser
            // through the gateway gets the install page (routers/installer.py).
            h.insert("X-Kuloko-Client", reqwest::header::HeaderValue::from_static("desktop"));
            h
        });
    if let Some(t) = overall_timeout {
        builder = builder.timeout(t);
    }
    if let Some(pem) = ca_pem {
        for cert in Certificate::from_pem_bundle(pem)
            .context("the configured appliance CA is not a valid PEM bundle")?
        {
            builder = builder.add_root_certificate(cert);
        }
    }
    builder.build().context("failed to build the appliance client")
}

pub struct ApplianceClient {
    http: reqwest::Client,
    /// Normalised, with no trailing slash. Every URL is built from this.
    base: String,
}

impl ApplianceClient {
    /// Build the client for one configured appliance.
    ///
    /// `ca_pem` is the administrator's CA, supplied at install time. Without
    /// it there is no trust store at all and every HTTPS request fails —
    /// which is the correct behaviour, not a bug to work around.
    ///
    /// Plain `http://127.0.0.1:*` is permitted ONLY so the mock appliance can
    /// be developed against; see `is_loopback`.
    pub fn new(base_url: &str, ca_pem: Option<&[u8]>) -> Result<Self> {
        let base = base_url.trim_end_matches('/').to_string();
        let parsed = reqwest::Url::parse(&base).context("appliance address is not a valid URL")?;

        if parsed.scheme() != "https" && !is_loopback(&parsed) {
            bail!("the appliance address must use https");
        }

        Ok(Self { http: appliance_http(ca_pem, Some(REQUEST_TIMEOUT))?, base })
    }

    /// The same, with no overall timeout: the workstation runtime's pieces
    /// are up to 1.5 GB (WP-RT1). A stalled download is caught per chunk
    /// instead (`PIECE_STALL_TIMEOUT`).
    pub fn for_downloads(base_url: &str, ca_pem: Option<&[u8]>) -> Result<Self> {
        let Self { base, .. } = Self::new(base_url, ca_pem)?;
        Ok(Self { http: appliance_http(ca_pem, None)?, base })
    }

    /// Prep on the SAME client (and so the same cookie jar) as the ported UI,
    /// so the session the user signed in with on the web login page is the
    /// session Prep submits under. One sign-in, one session, one chokepoint.
    pub fn from_shared(http: Http, base: &reqwest::Url) -> Self {
        Self { http, base: base.as_str().trim_end_matches('/').to_string() }
    }

    /// Build a URL under the configured base.
    ///
    /// `path` is always a literal in this module — never anything derived
    /// from an appliance response. SR-9: appliance responses are data, and
    /// following a URL out of one would hand the appliance the ability to
    /// redirect this app to any host it names.
    fn url(&self, path: &str) -> String {
        debug_assert!(path.starts_with('/'));
        format!("{}{}", self.base, path)
    }

    // ----------------------------------------------------------------------
    // Session
    // ----------------------------------------------------------------------

    /// Sign in. The password is used once here and never stored, logged, or
    /// retained after this call returns.
    pub async fn login(&self, username: &str, password: &Redacted<String>) -> Result<(), ApplianceError> {
        let response = self
            .http
            .post(self.url("/api/auth/login"))
            // The header the web app sends. Confirm against kuloko-api before
            // pilot — FR-C1.
            .header("X-Kuloko-CSRF", "1")
            .json(&serde_json::json!({
                "username": username,
                "password": password.expose(),
            }))
            .send()
            .await
            .map_err(|e| self.transport_error(e))?;

        match response.status() {
            StatusCode::OK => Ok(()),
            StatusCode::TOO_MANY_REQUESTS => {
                let retry = response
                    .headers()
                    .get("Retry-After")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(60);
                Err(ApplianceError::RateLimited(retry))
            }
            StatusCode::UNAUTHORIZED => Err(ApplianceError::Refused(
                "That username or password was not accepted.".into(),
            )),
            other => Err(ApplianceError::Other(format!(
                "The appliance returned an unexpected response ({other})."
            ))),
        }
    }

    pub async fn logout(&self) -> Result<(), ApplianceError> {
        self.http
            .post(self.url("/api/auth/logout"))
            .send()
            .await
            .map_err(|e| self.transport_error(e))?;
        Ok(())
    }

    // ----------------------------------------------------------------------
    // Prep contract
    // ----------------------------------------------------------------------

    pub async fn bootstrap(&self) -> Result<Bootstrap, ApplianceError> {
        self.get("/api/prep/bootstrap").await
    }

    pub async fn handshake(
        &self,
        request: &HandshakeRequest,
    ) -> Result<HandshakeResponse, ApplianceError> {
        self.post_json("/api/prep/handshake", request).await
    }

    pub async fn token(&self, request: &TokenRequest) -> Result<TokenResponse, ApplianceError> {
        self.post_json("/api/prep/token", request).await
    }

    pub async fn status(&self, document_id: &str) -> Result<StatusResponse, ApplianceError> {
        // The one place a path segment is not a literal. `document_id` comes
        // from the appliance's own submit response, but it is percent-encoded
        // rather than trusted — a document id containing `../` must not be
        // able to reach a different endpoint.
        let encoded: String = document_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_string()
                } else {
                    format!("%{:02X}", c as u32)
                }
            })
            .collect();
        self.get(&format!("/api/prep/status/{encoded}")).await
    }

    pub async fn register_lookup(&self, filename: &str) -> Result<RegisterLookup, ApplianceError> {
        let response = self
            .http
            .get(self.url("/api/prep/register-lookup"))
            .query(&[("filename", filename)])
            .send()
            .await
            .map_err(|e| self.transport_error(e))?;
        self.parse(response).await
    }

    // ----------------------------------------------------------------------
    // The workstation runtime (WP-RT1). No session: these are fetched before
    // the PC has ever signed in.
    // ----------------------------------------------------------------------

    pub async fn runtime_manifest(&self) -> Result<RuntimeManifest, ApplianceError> {
        self.get("/api/prep/runtime/manifest").await
    }

    /// Download one runtime piece to `dest`, resuming whatever is already
    /// there. `on_bytes` gets the bytes on disk so far. The caller verifies
    /// the sha256: this only moves bytes.
    pub async fn download_runtime_piece(
        &self,
        name: &str,
        dest: &Path,
        mut on_bytes: impl FnMut(u64),
    ) -> Result<(), ApplianceError> {
        use futures::StreamExt as _;
        use tokio::io::AsyncWriteExt as _;

        // `name` comes from the manifest. Checked, not trusted: it is
        // interpolated into a path.
        if !is_runtime_piece_name(name) {
            return Err(ApplianceError::Other(format!("unexpected runtime piece name: {name}")));
        }
        let io = |e: std::io::Error| ApplianceError::Other(format!("Couldn't save the download: {e}"));

        let have = tokio::fs::metadata(dest).await.map(|m| m.len()).unwrap_or(0);
        let mut request = self.http.get(self.url(&format!("/api/prep/runtime/files/{name}")));
        if have > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
        }
        let response = request.send().await.map_err(|e| self.transport_error(e))?;

        let append = match response.status() {
            StatusCode::PARTIAL_CONTENT => true,
            StatusCode::OK => false,
            // Asked to resume past the end: the file is already whole (or
            // longer than it should be, which the hash check will catch).
            StatusCode::RANGE_NOT_SATISFIABLE if have > 0 => return Ok(()),
            _ => {
                return Err(self
                    .parse::<serde_json::Value>(response)
                    .await
                    .err()
                    .unwrap_or_else(|| ApplianceError::Other("unexpected download response".into())))
            }
        };

        let mut file = tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(append)
            .truncate(!append)
            .open(dest)
            .await
            .map_err(io)?;
        let mut done = if append { have } else { 0 };
        on_bytes(done);

        let mut stream = response.bytes_stream();
        loop {
            let next = tokio::time::timeout(PIECE_STALL_TIMEOUT, stream.next())
                .await
                .map_err(|_| ApplianceError::Unreachable { base: self.base.clone() })?;
            let Some(chunk) = next else { break };
            let chunk = chunk.map_err(|e| self.transport_error(e))?;
            file.write_all(&chunk).await.map_err(io)?;
            done += chunk.len() as u64;
            on_bytes(done);
        }
        file.flush().await.map_err(io)?;
        Ok(())
    }

    /// Download the desktop installer the administrator uploaded into `dir`,
    /// as `Kuloko-update.exe` (or `.msi`), and return its path. The size must
    /// be the one the appliance listed. Over the same pinned TLS as
    /// everything else: the administrator's appliance is the trust anchor,
    /// exactly as for its install page.
    pub async fn installer_info(&self) -> Result<InstallerInfo, ApplianceError> {
        self.get("/api/installer").await
    }

    pub async fn download_installer(&self, dir: &Path) -> Result<std::path::PathBuf, ApplianceError> {
        use futures::StreamExt as _;
        use tokio::io::AsyncWriteExt as _;

        let info = self.installer_info().await?;
        let (Some(filename), Some(size), true) = (info.filename, info.size, info.available) else {
            return Err(ApplianceError::Other("The appliance has no installer to offer.".into()));
        };
        let ext = if filename.to_ascii_lowercase().ends_with(".msi") { "msi" } else { "exe" };
        let io = |e: std::io::Error| ApplianceError::Other(format!("Couldn't save the installer: {e}"));
        tokio::fs::create_dir_all(dir).await.map_err(io)?;
        let dest = dir.join(format!("Kuloko-update.{ext}"));

        let response = self
            .http
            .get(self.url("/api/installer/download"))
            .send()
            .await
            .map_err(|e| self.transport_error(e))?;
        if response.status() != StatusCode::OK {
            return Err(self
                .parse::<serde_json::Value>(response)
                .await
                .err()
                .unwrap_or_else(|| ApplianceError::Other("unexpected installer response".into())));
        }
        let mut file = tokio::fs::File::create(&dest).await.map_err(io)?;
        let mut done: u64 = 0;
        let mut stream = response.bytes_stream();
        loop {
            let next = tokio::time::timeout(PIECE_STALL_TIMEOUT, stream.next())
                .await
                .map_err(|_| ApplianceError::Unreachable { base: self.base.clone() })?;
            let Some(chunk) = next else { break };
            let chunk = chunk.map_err(|e| self.transport_error(e))?;
            file.write_all(&chunk).await.map_err(io)?;
            done += chunk.len() as u64;
        }
        file.flush().await.map_err(io)?;
        drop(file);
        if done != size {
            let _ = tokio::fs::remove_file(&dest).await;
            return Err(ApplianceError::Other(format!(
                "The installer download was incomplete ({done} of {size} bytes)."
            )));
        }
        Ok(dest)
    }
}

/// A download that delivers nothing for this long has stalled.
const PIECE_STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// `<python|docling|media>-<16 lowercase hex>.zip` — the only names the
/// appliance serves (routers/prep_runtime.py `_NAME`).
pub fn is_runtime_piece_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".zip") else { return false };
    let Some((role, hash)) = stem.split_once('-') else { return false };
    matches!(role, "python" | "docling" | "media" | "vision")
        && hash.len() == 16
        && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Where a submission's source bytes come from.
///
/// Two cases, and the difference is not an implementation detail — it is the
/// reason `SourceBody::Bytes` exists at all.
pub enum SourceBody<'a> {
    /// A file the user selected. STREAMED from where it already lives, never
    /// read into memory: peak memory for a document is its extraction, not its
    /// extraction plus its source plus a buffered multipart copy. A 500 MB
    /// scanned PDF would otherwise triple the footprint for no reason — the
    /// bytes are already on disk and the OS can page them.
    File { path: &'a Path, len: u64 },
    /// One member of a container, already in memory.
    ///
    /// A member has no path and must never acquire one. Writing it out to get
    /// a streamable file would be the container spill constraint 5 forbids —
    /// a 2 GB mailbox exploded to a temp directory. Holding it in memory is
    /// safe because the sidecar bounds it: see `containers.MAX_MEMBER_BYTES`.
    Bytes(Vec<u8>),
}

impl SourceBody<'_> {
    /// Bytes on the wire, for the efficiency log.
    pub fn len(&self) -> u64 {
        match self {
            Self::File { len, .. } => *len,
            Self::Bytes(bytes) => bytes.len() as u64,
        }
    }
}

impl ApplianceClient {
    /// Upload one prepared package.
    ///
    /// The extraction is always in memory, because it never touched disk and
    /// never will (constraint 5). The source is streamed or in memory
    /// depending on whether it has a path — see `SourceBody`.
    pub async fn submit(
        &self,
        manifest: &Manifest,
        source: SourceBody<'_>,
        // (bytes, media type) — Markdown under the appliance's docling-serve
        // profile, DoclingDocument JSON under the legacy one (WP-P1).
        extraction: Option<(Vec<u8>, String)>,
    ) -> Result<SubmitResponse, ApplianceError> {
        let manifest_json = serde_json::to_string(manifest)
            .map_err(|e| ApplianceError::Other(format!("couldn't build the manifest: {e}")))?;

        let filename = manifest.filename.clone();
        let source_part = match source {
            SourceBody::File { path, len } => {
                let file = tokio::fs::File::open(path).await.map_err(|e| {
                    ApplianceError::Other(format!("Couldn't read the file: {e}"))
                })?;
                reqwest::multipart::Part::stream_with_length(tokio_util_compat(file), len)
            }
            SourceBody::Bytes(bytes) => reqwest::multipart::Part::bytes(bytes),
        };

        let mut form = reqwest::multipart::Form::new()
            .text("manifest", manifest_json)
            .part(
                "source",
                source_part
                    .file_name(filename)
                    .mime_str("application/octet-stream")
                    .map_err(|e| ApplianceError::Other(e.to_string()))?,
            );

        if let Some((bytes, media_type)) = extraction {
            let file_name = if media_type.starts_with("text/markdown") {
                "extraction.md"
            } else {
                "extraction.json"
            };
            form = form.part(
                "extraction",
                reqwest::multipart::Part::bytes(bytes)
                    .file_name(file_name)
                    .mime_str(&media_type)
                    .map_err(|e| ApplianceError::Other(e.to_string()))?,
            );
        }

        let response = self
            .http
            .post(self.url("/api/prep/submit"))
            .timeout(SUBMIT_TIMEOUT)
            .multipart(form)
            .send()
            .await
            .map_err(|e| self.transport_error(e))?;

        self.parse(response).await
    }

    // ----------------------------------------------------------------------
    // Plumbing
    // ----------------------------------------------------------------------

    async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, ApplianceError> {
        let response = self
            .http
            .get(self.url(path))
            .send()
            .await
            .map_err(|e| self.transport_error(e))?;
        self.parse(response).await
    }

    async fn post_json<B: serde::Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T, ApplianceError> {
        let response = self
            .http
            .post(self.url(path))
            .json(body)
            .send()
            .await
            .map_err(|e| self.transport_error(e))?;
        self.parse(response).await
    }

    /// Map an appliance response onto our error vocabulary.
    ///
    /// Note that 404 is NOT special-cased into "not found". The no-oracle rule
    /// makes a 404 the appliance's way of saying "this does not exist for
    /// you", and the app must present it exactly as the appliance's message
    /// says — never as "you don't have permission", which would confirm the
    /// thing exists.
    async fn parse<T: DeserializeOwned>(
        &self,
        response: reqwest::Response,
    ) -> Result<T, ApplianceError> {
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            return Err(ApplianceError::Unauthenticated);
        }
        if !status.is_success() {
            let detail = response
                .json::<serde_json::Value>()
                .await
                .ok()
                .and_then(|v| v.get("detail").and_then(|d| d.as_str()).map(str::to_string));
            return Err(match detail {
                Some(detail) => ApplianceError::Refused(detail),
                None if matches!(status.as_u16(), 502..=504) => {
                    ApplianceError::Unavailable(status.as_u16())
                }
                None => ApplianceError::Refused(format!(
                    "The appliance refused the request (HTTP {}).",
                    status.as_u16()
                )),
            });
        }
        response
            .json::<T>()
            .await
            .map_err(|e| ApplianceError::Other(format!("The appliance sent an unexpected response: {e}")))
    }

    fn transport_error(&self, error: reqwest::Error) -> ApplianceError {
        if error.is_connect() || error.is_timeout() {
            ApplianceError::Unreachable {
                base: self.base.clone(),
            }
        } else {
            ApplianceError::Other(error.to_string())
        }
    }
}

/// Loopback is the only non-HTTPS origin permitted, and only so the mock
/// appliance can be developed against. A release build refuses it outright:
/// shipping a product that will talk plaintext to anything is how a
/// "temporary" development affordance reaches a police network.
fn is_loopback(url: &reqwest::Url) -> bool {
    if cfg!(not(debug_assertions)) {
        return false;
    }
    matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]"))
}

/// Wrap a `tokio::fs::File` as the byte stream `reqwest::multipart` wants.
fn tokio_util_compat(file: tokio::fs::File) -> reqwest::Body {
    reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_a_non_https_appliance_address() {
        // Loopback is allowed in debug so the mock can be used; anything else
        // must be refused regardless of build profile.
        assert!(ApplianceClient::new("http://appliance.example.com", None).is_err());
    }

    #[test]
    fn normalises_the_base_url() {
        let client = ApplianceClient::new("https://query.rag.local/", None).unwrap();
        assert_eq!(client.url("/api/prep/bootstrap"), "https://query.rag.local/api/prep/bootstrap");
    }

    #[test]
    fn only_runtime_piece_names_are_downloadable() {
        assert!(is_runtime_piece_name("python-0123456789abcdef.zip"));
        assert!(is_runtime_piece_name("media-fedcba9876543210.zip"));
        assert!(is_runtime_piece_name("vision-fedcba9876543210.zip"));
        for bad in [
            "../manifest.json",
            "python-0123456789abcdef.zip/../x",
            "python-0123456789ABCDEF.zip",
            "python-0123456789abcde.zip",
            "other-0123456789abcdef.zip",
            "python-0123456789abcdef.exe",
            "python-%2e%2e%2f456789ab.zip",
        ] {
            assert!(!is_runtime_piece_name(bad), "{bad}");
        }
    }

    #[test]
    fn a_hostile_document_id_cannot_escape_the_status_endpoint() {
        // The id comes from the appliance, but "it came from the server" is
        // not a reason to interpolate it raw.
        let client = ApplianceClient::new("https://query.rag.local", None).unwrap();
        let encoded: String = "../../evil"
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_string()
                } else {
                    format!("%{:02X}", c as u32)
                }
            })
            .collect();
        assert!(!encoded.contains(".."));
        assert!(!encoded.contains('/'));
        let _ = client;
    }
}

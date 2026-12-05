//! The appliance API, for the ported web UI.
//!
//! The app's frontend is the appliance's own web UI (`ui/src`, imported, not
//! copied). In a browser its components call `fetch("/api/...")` and Caddy
//! routes that to kuloko-api on the same origin. Inside this app the page's
//! origin is the app itself, so those relative calls are intercepted by a
//! `fetch` shim (`src/shell/apiFetch.ts`) and sent here.
//!
//! This is the single network chokepoint the no-egress guarantee rests on:
//!
//!   * ONLY `/api/...` paths, ONLY on the configured appliance. The page can
//!     name a path; it can never name a host. There is no way to address
//!     anything else from the frontend.
//!   * No redirects are followed — a 3xx is returned to the page as-is.
//!   * Request headers are an allow-list; the page cannot set Cookie, Host,
//!     Origin or anything the appliance would treat as identity.
//!   * The session cookie lives in this process's in-memory jar (G-7). The
//!     page never sees it — it is HttpOnly on the wire and absent here too.
//!   * Responses pass through UNCHANGED — status, body bytes, content type.
//!     The appliance's no-oracle behaviour (identical refusal bodies) depends
//!     on nothing in between rewriting a response.
//!
//! Responses STREAM over a Tauri channel, because the chat answer is a
//! server-sent stream and must render as it arrives.

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};

/// Where the appliance is. The administrator's installer writes
/// `%PROGRAMDATA%\Kuloko\Prep\appliance-url.txt`; `KULOKO_PREP_APPLIANCE_URL`
/// overrides it for development (dev-appliance.bat).
pub fn configured_appliance_url() -> Option<String> {
    if let Ok(v) = std::env::var("KULOKO_PREP_APPLIANCE_URL") {
        if !v.trim().is_empty() {
            return Some(v.trim().trim_end_matches('/').to_string());
        }
    }
    let path = programdata_file("appliance-url.txt")?;
    let text = std::fs::read_to_string(path).ok()?;
    let v = text.trim().trim_end_matches('/').to_string();
    (!v.is_empty()).then_some(v)
}

/// The administrator's CA for the appliance, configured at install.
pub fn configured_ca() -> Option<Vec<u8>> {
    std::fs::read(programdata_file("appliance-ca.pem")?).ok()
}

fn programdata_file(name: &str) -> Option<PathBuf> {
    Some(
        std::env::var_os("PROGRAMDATA")
            .map(PathBuf::from)?
            .join("Kuloko")
            .join("Prep")
            .join(name),
    )
}

/// The one HTTP client the app uses for the appliance: the ported UI's calls
/// AND Prep's (`ApplianceClient::from_shared`), so both share one session.
pub struct ApiProxy {
    pub http: crate::appliance::client::Http,
    pub base: reqwest::Url,
}

impl ApiProxy {
    pub fn new(base: &str, ca_pem: Option<&[u8]>) -> Result<Self> {
        let base = reqwest::Url::parse(base).context("appliance address is not a valid URL")?;
        if base.scheme() != "https" && !(cfg!(debug_assertions) && is_loopback(&base)) {
            bail!("the appliance address must use https");
        }
        let http = crate::appliance::client::appliance_http(ca_pem, None)?;
        Ok(Self { http, base })
    }

    pub(crate) fn url_for(&self, path: &str) -> Result<reqwest::Url> {
        // A PATH, never a URL: "/api/" prefix, no scheme, no authority, no
        // traversal, no backslashes. Anything else is refused outright.
        if !path.starts_with("/api/")
            || path.contains("://")
            || path.starts_with("//")
            || path.contains('\\')
            || path.split(['?', '#']).next().unwrap_or("").split('/').any(|s| s == "..")
        {
            bail!("refused: not an appliance API path");
        }
        let url = self.base.join(path).context("bad API path")?;
        // Checked AFTER resolution too: the URL parser treats `%2e%2e` as
        // `..`, so "/api/%2e%2e/x" passes the string test and resolves to "/x".
        if url.origin() != self.base.origin() || !url.path().starts_with("/api/") {
            bail!("refused: path resolved off the appliance API");
        }
        Ok(url)
    }
}

fn is_loopback(url: &reqwest::Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]"))
}

/// Request headers the page may set. Everything else is dropped.
const FORWARDED_HEADERS: &[&str] = &["accept", "content-type", "x-kuloko-csrf", "cache-control"];
/// Response headers handed back. Set-Cookie is NEVER among them.
const RETURNED_HEADERS: &[&str] = &[
    "content-type", "content-disposition", "content-length", "cache-control",
    "retry-after", "x-request-id",
];

#[derive(Debug, Deserialize)]
pub struct ApiRequest {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    /// Request body, base64. JSON args cannot carry bytes; uploads arrive as
    /// a multipart body the page serialised itself.
    #[serde(default)]
    pub body_b64: Option<String>,
    /// A LARGE body, instead: the id from `api_upload_open`. The page then
    /// sends the bytes in pieces (`api_upload_chunk`) and they stream to the
    /// appliance as they arrive. Base64 of one string cannot carry them: a
    /// 707 MB runtime piece is ~943 million characters, past the WebView's
    /// longest string, and the upload failed in the page before anything was
    /// sent.
    #[serde(default)]
    pub body_upload: Option<u64>,
    /// The streamed body's exact length, sent as Content-Length.
    #[serde(default)]
    pub body_length: Option<u64>,
}

type Piece = std::result::Result<Vec<u8>, std::io::Error>;

/// Streamed request bodies in flight, by id. Opened by `api_upload_open`;
/// `api_fetch` takes the receiving end, `api_upload_chunk` feeds the other.
#[derive(Default)]
pub struct Uploads {
    next: std::sync::atomic::AtomicU64,
    open: std::sync::Mutex<
        std::collections::HashMap<
            u64,
            (tokio::sync::mpsc::Sender<Piece>, Option<tokio::sync::mpsc::Receiver<Piece>>),
        >,
    >,
}

/// Pieces buffered between the page and the wire. Small, so a slow appliance
/// slows the page down instead of the app holding the file in memory.
const UPLOAD_BUFFER: usize = 2;

impl Uploads {
    fn open(&self) -> u64 {
        let id = self.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let (tx, rx) = tokio::sync::mpsc::channel(UPLOAD_BUFFER);
        self.open.lock().unwrap().insert(id, (tx, Some(rx)));
        id
    }

    fn take_receiver(&self, id: u64) -> Option<tokio::sync::mpsc::Receiver<Piece>> {
        self.open.lock().unwrap().get_mut(&id).and_then(|(_, rx)| rx.take())
    }

    fn sender(&self, id: u64) -> Option<tokio::sync::mpsc::Sender<Piece>> {
        self.open.lock().unwrap().get(&id).map(|(tx, _)| tx.clone())
    }

    /// The body is complete (or abandoned): dropping the last sender ends it.
    fn close(&self, id: u64) {
        self.open.lock().unwrap().remove(&id);
    }
}

/// The receiving end as a request body.
fn streamed_body(rx: tokio::sync::mpsc::Receiver<Piece>) -> reqwest::Body {
    reqwest::Body::wrap_stream(futures::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|piece| (piece, rx))
    }))
}

/// Start a streamed body. Returns the id `api_fetch` and the chunks name.
#[tauri::command]
pub fn api_upload_open(uploads: tauri::State<'_, Uploads>) -> u64 {
    uploads.open()
}

/// One piece of a streamed body: raw bytes (no JSON, no base64), with the
/// upload's id in `x-kuloko-upload`. `x-kuloko-upload-end: 1` ends the body;
/// `x-kuloko-upload-abort: 1` fails it. Waits while the wire is behind, so
/// the page sends no faster than the appliance receives. Errors once the
/// request is over (the appliance answered early, or the request failed):
/// the page stops sending, and the answer reaches it through `api_fetch`.
#[tauri::command]
pub async fn api_upload_chunk(
    request: tauri::ipc::Request<'_>,
    uploads: tauri::State<'_, Uploads>,
) -> Result<(), String> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok());
    let id: u64 = header("x-kuloko-upload")
        .and_then(|v| v.parse().ok())
        .ok_or("missing upload id")?;
    if header("x-kuloko-upload-abort") == Some("1") {
        if let Some(tx) = uploads.sender(id) {
            let _ = tx
                .send(Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "upload abandoned")))
                .await;
        }
        uploads.close(id);
        return Ok(());
    }
    if header("x-kuloko-upload-end") == Some("1") {
        uploads.close(id);
        return Ok(());
    }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("an upload piece must be raw bytes".into());
    };
    let tx = uploads.sender(id).ok_or("no such upload")?;
    if tx.send(Ok(bytes.clone())).await.is_err() {
        uploads.close(id);
        return Err("the request is no longer sending".into());
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Frame {
    Head { status: u16, headers: Vec<(&'static str, String)> },
    End,
    Error { message: String },
}

fn send_json(channel: &Channel<InvokeResponseBody>, frame: &Frame) {
    if let Ok(s) = serde_json::to_string(frame) {
        let _ = channel.send(InvokeResponseBody::Json(s));
    }
}

/// `fetch` for the ported UI: one call, one channel. Frames: a JSON `head`,
/// then raw body chunks, then a JSON `end` (or `error`).
#[tauri::command]
pub async fn api_fetch(
    proxy: tauri::State<'_, Option<Arc<ApiProxy>>>,
    uploads: tauri::State<'_, Uploads>,
    request: ApiRequest,
    on_event: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    // Taken FIRST, before anything can return: once this function is done the
    // receiver is dropped, so a page still sending pieces is told to stop
    // rather than waiting forever on a body nobody reads.
    let body = match request.body_upload {
        Some(id) => Some(streamed_body(uploads.take_receiver(id).ok_or("no such upload")?)),
        None => None,
    };
    let proxy = proxy
        .as_ref()
        .ok_or("No appliance is configured for this workstation.")?
        .clone();
    let result = forward_body(&proxy, request, body, |part| match part {
        Part::Head { status, headers } => {
            send_json(&on_event, &Frame::Head { status, headers });
            Ok(())
        }
        Part::Chunk(bytes) => on_event
            .send(InvokeResponseBody::Raw(bytes))
            .map_err(|e| anyhow!("ui channel closed: {e}")),
    })
    .await;
    match result {
        Ok(()) => send_json(&on_event, &Frame::End),
        Err(e) => send_json(&on_event, &Frame::Error { message: e.to_string() }),
    }
    Ok(())
}

/// What `forward` hands its sink: the head once, then body chunks in order.
pub enum Part {
    Head { status: u16, headers: Vec<(&'static str, String)> },
    Chunk(Vec<u8>),
}

/// The proxy itself, independent of the IPC channel so it can be exercised
/// against a real appliance in tests (tests/zz_real_proxy.rs).
pub async fn forward(
    proxy: &ApiProxy,
    req: ApiRequest,
    sink: impl FnMut(Part) -> Result<()>,
) -> Result<()> {
    forward_body(proxy, req, None, sink).await
}

/// `forward`, with a streamed body (`ApiRequest::body_upload`) when given.
pub async fn forward_body(
    proxy: &ApiProxy,
    req: ApiRequest,
    streamed: Option<reqwest::Body>,
    mut sink: impl FnMut(Part) -> Result<()>,
) -> Result<()> {
    use base64::Engine as _;
    let url = proxy.url_for(&req.path)?;
    let method = reqwest::Method::from_bytes(req.method.to_ascii_uppercase().as_bytes())
        .map_err(|_| anyhow!("bad method"))?;
    let mut builder = proxy.http.request(method, url);
    for (name, value) in &req.headers {
        if FORWARDED_HEADERS.contains(&name.to_ascii_lowercase().as_str()) {
            builder = builder.header(name.as_str(), value.as_str());
        }
    }
    if let Some(body) = streamed {
        // The length is the page's, from the file it is reading; a body that
        // comes up short or long fails the request rather than sending
        // something else.
        if let Some(len) = req.body_length {
            builder = builder.header(reqwest::header::CONTENT_LENGTH, len);
        }
        builder = builder.body(body);
    } else if let Some(b64) = &req.body_b64 {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .context("request body is not base64")?;
        builder = builder.body(bytes);
    }

    let response = builder.send().await.map_err(|e| {
        // reqwest's own Display is just "error sending request for url"; the
        // real reason (refused, DNS, certificate, timeout) is in the sources.
        let mut detail = e.to_string();
        let mut src = std::error::Error::source(&e);
        while let Some(s) = src {
            detail.push_str(": ");
            detail.push_str(&s.to_string());
            src = s.source();
        }
        if e.is_connect() || e.is_timeout() {
            anyhow!("Can't reach the appliance ({detail})")
        } else {
            anyhow!("request failed: {detail}")
        }
    })?;

    let headers = RETURNED_HEADERS
        .iter()
        .filter_map(|h| {
            response
                .headers()
                .get(*h)
                .and_then(|v| v.to_str().ok())
                .map(|v| (*h, v.to_string()))
        })
        .collect();
    sink(Part::Head { status: response.status().as_u16(), headers })?;

    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| anyhow!("response interrupted: {e}"))?;
        sink(Part::Chunk(chunk.to_vec()))?;
    }
    Ok(())
}

/// Save an appliance document the user chose to download, to the path they
/// chose in the save dialog. The same request the web app's download link
/// makes, through the same chokepoint; the bytes go straight to the user's
/// chosen file and nowhere else.
#[tauri::command]
pub async fn api_download(
    app: tauri::AppHandle,
    proxy: tauri::State<'_, Option<Arc<ApiProxy>>>,
    path: String,
) -> Result<SavedDownload, String> {
    use tauri::Manager as _;
    let proxy = proxy
        .as_ref()
        .ok_or("No appliance is configured for this workstation.")?
        .clone();
    // Resolved HERE, never taken from the UI: the page can say which document,
    // not where it goes.
    let downloads = app
        .path()
        .download_dir()
        .map_err(|_| "This workstation has no Downloads folder to save into.".to_string())?;
    let url = proxy.url_for(&path).map_err(|e| e.to_string())?;
    let response = proxy.http.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("The appliance refused the download ({}).", response.status().as_u16()));
    }
    let suggested = response
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .and_then(filename_from_content_disposition)
        .unwrap_or_else(|| {
            let last = path.split('?').next().unwrap_or("").rsplit('/').next().unwrap_or("");
            percent_decode(last)
        });
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    let saved = tokio::task::spawn_blocking(move || write_new_file(&downloads, &suggested, &bytes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Could not save the document to Downloads: {e}"))?;
    Ok(SavedDownload {
        file_name: saved
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
    })
}

/// What the UI is told after a download: the name it was saved under in the
/// user's Downloads folder (which may carry a " (n)" suffix).
#[derive(Debug, Serialize)]
pub struct SavedDownload {
    pub file_name: String,
}

// ── Downloads can never overwrite anything ─────────────────────────────────
//
// A downloaded case document lands in the user's Downloads folder, always, and
// is written with `create_new` — an exclusive create that the OS refuses if
// ANY file already has that name. An existing file, above all an original
// case file that was ingested, cannot be replaced by a download: not by a
// mis-click in a save dialog (there is no save dialog), not by a name clash
// (a clash becomes "name (1).ext"), and not by a race between the check and
// the write (there is no separate check — the create IS the check).

/// The filename an HTTP `Content-Disposition` header suggests, if any.
/// Handles `filename*=utf-8''…` (RFC 5987, what FastAPI sends for non-ASCII
/// names) in preference to plain `filename="…"`.
pub fn filename_from_content_disposition(header: &str) -> Option<String> {
    let mut plain = None;
    for part in header.split(';').map(str::trim) {
        let lower = part.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("filename*=") {
            let raw = &part[part.len() - v.len()..];
            // charset'language'value
            let value = raw.splitn(3, '\'').nth(2).unwrap_or(raw);
            let decoded = percent_decode(value.trim_matches('"'));
            if !decoded.is_empty() {
                return Some(decoded);
            }
        } else if let Some(v) = lower.strip_prefix("filename=") {
            let raw = &part[part.len() - v.len()..];
            plain = Some(raw.trim_matches('"').to_string());
        }
    }
    plain.filter(|s| !s.is_empty())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            // Bytes, not a str slice: a multi-byte char after '%' must not panic.
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Reduce a suggested name to a bare, Windows-safe filename. Whatever the
/// appliance or a URL suggests, the result has no directory part, so joining
/// it to the Downloads folder can only ever name a file directly inside it.
pub fn sanitize_file_name(suggested: &str) -> String {
    // Last path component only: "../../x", "C:\\cases\\x" and "/etc/x" all
    // become "x".
    let base = suggested.rsplit(['/', '\\']).next().unwrap_or("");
    let mut name: String = base
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    // Windows drops trailing dots/spaces, which would make two names collide.
    name = name.trim().trim_end_matches(['.', ' ']).trim_start_matches('.').to_string();
    if name.is_empty() {
        name = "document".to_string();
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem.as_str()) {
        name = format!("_{name}");
    }
    // Keep well under MAX_PATH once joined to a Downloads path.
    if name.chars().count() > 150 {
        let (stem, ext) = split_ext(&name);
        let keep: String = stem.chars().take(150 - ext.chars().count()).collect();
        name = format!("{keep}{ext}");
    }
    name
}

/// ("report", ".pdf") — the extension includes its dot; none -> "".
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

/// Write `bytes` as a NEW file in `dir`, named after `suggested`. Never
/// opens an existing file: on a clash it tries "name (1).ext", "name (2).ext"…
/// Returns the path written.
pub fn write_new_file(dir: &std::path::Path, suggested: &str, bytes: &[u8]) -> std::io::Result<PathBuf> {
    use std::io::Write as _;
    let name = sanitize_file_name(suggested);
    let (stem, ext) = split_ext(&name);
    for n in 0..1000u32 {
        let candidate = if n == 0 { name.clone() } else { format!("{stem} ({n}){ext}") };
        let path = dir.join(&candidate);
        // Belt and braces: the sanitised name has no directory part, so this
        // always holds — assert it rather than trust it.
        if path.parent() != Some(dir) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "unsafe file name"));
        }
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
                    drop(file);
                    // Ours alone (we just created it): don't leave a partial file.
                    let _ = std::fs::remove_file(&path);
                    return Err(e);
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "too many files with this name in Downloads",
    ))
}

/// Whether the app is running against a real appliance (the ported UI) or
/// not configured (Prep-only, against the mock).
#[tauri::command]
pub fn appliance_configured(proxy: tauri::State<'_, Option<Arc<ApiProxy>>>) -> bool {
    proxy.is_some()
}

/// The appliance this app talks to, for the About box and the sign-in screen
/// ("which box is this?" — QA's first question). An address, not a secret:
/// the administrator's installer wrote it in plain text.
#[tauri::command]
pub fn appliance_url(proxy: tauri::State<'_, Option<Arc<ApiProxy>>>) -> Option<String> {
    proxy
        .as_ref()
        .map(|p| p.base.as_str().trim_end_matches('/').to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proxy() -> ApiProxy {
        ApiProxy::new("https://query.rag.local", None).unwrap()
    }

    fn scratch_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "kuloko-dl-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// A one-request HTTP server on loopback: reads the request, answers
    /// with "<content-length header>/<body bytes received>/<sha-ish sum>".
    async fn counting_server() -> (String, tokio::task::JoinHandle<()>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 65536];
            let head_end = loop {
                let n = sock.read(&mut tmp).await.unwrap();
                buf.extend_from_slice(&tmp[..n]);
                if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break p + 4;
                }
            };
            let head = String::from_utf8_lossy(&buf[..head_end]).to_ascii_lowercase();
            let declared: usize = head
                .lines()
                .find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse().unwrap()))
                .unwrap_or(0);
            let mut body = buf[head_end..].to_vec();
            while body.len() < declared {
                let n = sock.read(&mut tmp).await.unwrap();
                if n == 0 {
                    break;
                }
                body.extend_from_slice(&tmp[..n]);
            }
            let sum: u64 = body.iter().map(|b| *b as u64).sum();
            let answer = format!("{declared}/{}/{sum}", body.len());
            let reply = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{answer}", answer.len());
            sock.write_all(reply.as_bytes()).await.unwrap();
        });
        (url, task)
    }

    fn put(path: &str, upload: u64, len: u64) -> ApiRequest {
        ApiRequest {
            method: "PUT".into(),
            path: path.into(),
            headers: vec![("content-type".into(), "application/zip".into())],
            body_b64: None,
            body_upload: Some(upload),
            body_length: Some(len),
        }
    }

    #[tokio::test]
    async fn a_large_body_streams_in_pieces_with_its_length() {
        let (url, server) = counting_server().await;
        let proxy = ApiProxy::new(&url, None).unwrap();
        let uploads = Uploads::default();
        let id = uploads.open();
        let rx = uploads.take_receiver(id).expect("receiver");
        // Positive control on the registry: the receiver can be taken once.
        assert!(uploads.take_receiver(id).is_none());

        // 40 pieces of 256 KiB: 10 MiB the page never holds as one string.
        let piece: Vec<u8> = (0..262_144u32).map(|i| (i % 251) as u8).collect();
        let total = (piece.len() * 40) as u64;
        let expected_sum: u64 = piece.iter().map(|b| *b as u64).sum::<u64>() * 40;
        let tx = uploads.sender(id).unwrap();
        let feeder = tokio::spawn(async move {
            for _ in 0..40 {
                tx.send(Ok(piece.clone())).await.unwrap();
            }
        });

        let mut got = Vec::new();
        forward_body(&proxy, put("/api/prep/runtime/files/x.zip", id, total), Some(streamed_body(rx)), |p| {
            if let Part::Chunk(c) = p {
                got.extend(c);
            }
            Ok(())
        })
        .await
        .unwrap_or_else(|e| panic!("forward: {e}"));
        feeder.await.unwrap();
        uploads.close(id);
        server.await.unwrap();
        assert_eq!(String::from_utf8(got).unwrap(), format!("{total}/{total}/{expected_sum}"));
    }

    #[tokio::test]
    async fn pieces_stop_when_the_request_is_over() {
        let uploads = Uploads::default();
        let id = uploads.open();
        drop(uploads.take_receiver(id)); // api_fetch returned (answered early, or failed)
        let tx = uploads.sender(id).unwrap();
        assert!(tx.send(Ok(vec![1, 2, 3])).await.is_err(), "the page must be told to stop");
        uploads.close(id);
        assert!(uploads.sender(id).is_none());
    }

    #[test]
    fn a_download_never_overwrites_an_existing_file() {
        let dir = scratch_dir("clash");
        let original = dir.join("case-114.pdf");
        std::fs::write(&original, b"ORIGINAL CASE FILE").unwrap();

        // Positive control: a fresh name is written as-is.
        let fresh = write_new_file(&dir, "other.pdf", b"x").unwrap();
        assert_eq!(fresh, dir.join("other.pdf"));

        let first = write_new_file(&dir, "case-114.pdf", b"DOWNLOADED").unwrap();
        let second = write_new_file(&dir, "case-114.pdf", b"DOWNLOADED AGAIN").unwrap();
        assert_eq!(first, dir.join("case-114 (1).pdf"));
        assert_eq!(second, dir.join("case-114 (2).pdf"));
        // The original is byte-for-byte untouched.
        assert_eq!(std::fs::read(&original).unwrap(), b"ORIGINAL CASE FILE");
        assert_eq!(std::fs::read(&first).unwrap(), b"DOWNLOADED");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_suggested_name_can_never_leave_the_downloads_folder() {
        let dir = scratch_dir("escape");
        for evil in [
            "../../evil.txt", r"..\..\evil.txt", r"C:\cases\evil.txt", "/etc/evil.txt",
            r"\\server\share\evil.txt",
        ] {
            let p = write_new_file(&dir, evil, b"x").unwrap();
            assert_eq!(p.parent(), Some(dir.as_path()), "{evil} escaped to {}", p.display());
            std::fs::remove_file(&p).unwrap();
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn suggested_names_are_made_safe_for_windows() {
        assert_eq!(sanitize_file_name(""), "document");
        assert_eq!(sanitize_file_name(".."), "document");
        assert_eq!(sanitize_file_name("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_file_name("a<b>c:d|e?.pdf"), "a_b_c_d_e_.pdf");
        assert_eq!(sanitize_file_name("report.pdf. "), "report.pdf");
        assert_eq!(sanitize_file_name("Rapport d'enquête.docx"), "Rapport d'enquête.docx");
    }

    #[test]
    fn content_disposition_names_are_read_rfc5987_first() {
        assert_eq!(
            filename_from_content_disposition(r#"attachment; filename="case-114.pdf""#).as_deref(),
            Some("case-114.pdf")
        );
        assert_eq!(
            filename_from_content_disposition(
                r#"attachment; filename="enqu?te.pdf"; filename*=utf-8''enqu%C3%AAte.pdf"#
            )
            .as_deref(),
            Some("enquête.pdf")
        );
        assert_eq!(filename_from_content_disposition("inline"), None);
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("%é9"), "%é9");
    }

    #[test]
    fn only_api_paths_on_the_appliance_are_reachable() {
        let p = proxy();
        assert_eq!(p.url_for("/api/auth/me").unwrap().as_str(), "https://query.rag.local/api/auth/me");
        assert!(p.url_for("/api/documents?q=x").is_ok());
        for bad in [
            "https://evil.example/api/x", "//evil.example/api/x", "/api/../../etc",
            "/apix/foo", "/login", "api/x", r"/api/x\..\y", "/api/%2e%2e/x", "/api/%2E%2E/login",
        ] {
            assert!(p.url_for(bad).is_err(), "{bad} should be refused");
        }
    }
}

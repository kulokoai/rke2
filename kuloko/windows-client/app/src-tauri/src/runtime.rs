//! WP-RT1 — the workstation runtime, downloaded from the appliance and kept
//! matched to it.
//!
//! Document preparation needs a Python, the appliance's Docling and its
//! models: about 3.5 GB, which no single Windows installer can carry, and
//! which an installer would pin to the day it was built. So the installer
//! carries only the app, and the app fetches the runtime from the appliance
//! it is configured for — the one network peer it has — and re-checks it at
//! every start. When the appliance moves to another Docling, the next start
//! follows it. Until a runtime is in place, "Send directly" works exactly as
//! it always has: no document waits on a download.
//!
//! Layout, under `%LOCALAPPDATA%\Kuloko\Prep\runtime`:
//!
//! ```text
//! pieces\<sha16>\        one unpacked piece, named by its hash
//! downloads\<name>.part  a download in progress (resumed next time)
//! current.json           which pieces make up the runtime in use
//! ```
//!
//! A piece is unpacked to a temporary folder and renamed into place only
//! after its sha256 matched, and `current.json` is replaced last. A crash at
//! any point leaves the previous runtime working.
//!
//! Unpacking uses Windows' own `tar.exe`. The `zip` crate is deliberately not
//! a dependency (Cargo.toml: no second parser in the binary).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::appliance::client::{is_runtime_piece_name, ApplianceClient};
use crate::appliance::types::{RuntimeManifest, RuntimePiece};

const ROLES: [&str; 3] = ["python", "docling", "media"];
/// Video profile v3: the frame-caption model and the Ollama that runs it.
/// Optional: a runtime without it prepares videos exactly as before, and the
/// appliance describes their frames.
const VISION: &str = "vision";

/// `%LOCALAPPDATA%\Kuloko\Prep\runtime`: per user, writable without admin.
/// `KULOKO_PREP_RUNTIME_DIR` moves it in a debug build only
/// (windows-client\test-runtime.bat, so a test never touches the real one).
pub fn root() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        if let Some(dir) = std::env::var_os("KULOKO_PREP_RUNTIME_DIR").filter(|d| !d.is_empty()) {
            return Some(PathBuf::from(dir));
        }
    }
    Some(
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)?
            .join("Kuloko")
            .join("Prep")
            .join("runtime"),
    )
}

/// `current.json`: the piece folder (its sha16) for each role.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Installed {
    runtime_id: String,
    docling_version: String,
    python: String,
    docling: String,
    media: String,
    /// Absent in a `current.json` written before v3, and in a runtime
    /// published without the piece.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vision: Option<String>,
}

/// Where the sidecar's parts are, in an installed runtime.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    pub python: PathBuf,
    pub script: PathBuf,
    pub models_dir: PathBuf,
    pub docling_artifacts: PathBuf,
    /// The vision piece (`ollama\`, `models\`), when the runtime has one.
    pub vision_dir: Option<PathBuf>,
}

fn read_installed(root: &Path) -> Option<Installed> {
    serde_json::from_slice(&std::fs::read(root.join("current.json")).ok()?).ok()
}

fn layout_of(root: &Path, i: &Installed) -> Layout {
    let pieces = root.join("pieces");
    let py = pieces.join(&i.python);
    Layout {
        python: py.join("python").join("python.exe"),
        script: py.join("sidecar").join("kuloko_prep_sidecar.py"),
        models_dir: pieces.join(&i.media).join("whisper"),
        docling_artifacts: pieces.join(&i.docling).join("docling"),
        vision_dir: i
            .vision
            .as_ref()
            .map(|v| pieces.join(v).join("vision"))
            .filter(|d| d.is_dir()),
    }
}

/// The runtime in use, if one is installed and whole.
pub fn installed_layout(root: &Path) -> Option<Layout> {
    let layout = layout_of(root, &read_installed(root)?);
    (layout.python.is_file() && layout.script.is_file()).then_some(layout)
}

/// What the UI is told. Sizes are bytes.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Status {
    Idle,
    Checking,
    Ready { docling_version: String, updated: bool, runtime_id: String },
    Downloading { docling_version: String, done: u64, total: u64 },
    Installing { docling_version: String },
    /// The appliance has nothing to offer (not published, another Docling,
    /// still being copied). `installed`: an earlier runtime is still in use.
    Unavailable { reason: String, installed: bool },
    Failed { error: String, installed: bool },
}

pub type SharedStatus = Arc<Mutex<Status>>;

fn piece_of<'a>(m: &'a RuntimeManifest, role: &str) -> Option<&'a RuntimePiece> {
    m.pieces.iter().find(|p| p.role == role)
}

fn dir_name(p: &RuntimePiece) -> &str {
    &p.sha256[..16]
}

/// The `current.json` the manifest describes, if the manifest is coherent.
fn wanted(m: &RuntimeManifest) -> Result<Installed, String> {
    let get = |role: &str| -> Result<String, String> {
        let p = piece_of(m, role).ok_or_else(|| format!("the appliance's runtime has no {role} piece"))?;
        let ok = is_runtime_piece_name(&p.name)
            && p.name.starts_with(&format!("{role}-"))
            && p.sha256.len() == 64
            && p.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            && p.name[role.len() + 1..role.len() + 17] == p.sha256[..16];
        if !ok {
            return Err(format!("the appliance's runtime lists an unexpected {role} piece"));
        }
        Ok(dir_name(p).to_string())
    };
    Ok(Installed {
        runtime_id: m.runtime_id.clone(),
        docling_version: m.docling_version.clone(),
        python: get("python")?,
        docling: get("docling")?,
        media: get("media")?,
        vision: match piece_of(m, VISION) {
            Some(_) => Some(get(VISION)?),
            None => None,
        },
    })
}

/// When a check runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Check {
    /// At app start, before any sidecar runs from the runtime. Pieces the
    /// runtime no longer uses are removed, and every step is reported.
    Start,
    /// While the app runs: every few minutes, and when its window comes to
    /// the front, so an administrator's new runtime reaches a workstation
    /// that is never restarted. A sidecar may be running from the current
    /// pieces, so nothing is removed (the next start does that), and the
    /// running session keeps the runtime it started with until the user
    /// restarts. Only news is reported: a download, and how it ended.
    /// "Still current" and "couldn't ask" go to the log alone.
    Recheck,
}

/// Bring the runtime under `root` in line with what `client`'s appliance
/// serves. `report` is called with every status change `check` reports.
pub async fn update(client: &ApplianceClient, root: &Path, check: Check, report: impl Fn(Status)) {
    let downloading = std::sync::atomic::AtomicBool::new(false);
    let report = |s: Status| {
        if check == Check::Recheck {
            use std::sync::atomic::Ordering::Relaxed;
            let quiet = match &s {
                Status::Checking | Status::Unavailable { .. } => true,
                Status::Ready { updated, .. } => !updated,
                Status::Failed { .. } => !downloading.load(Relaxed),
                Status::Downloading { .. } | Status::Installing { .. } => {
                    downloading.store(true, Relaxed);
                    false
                }
                Status::Idle => true,
            };
            if quiet {
                tracing::debug!(status = ?s, "workstation runtime: recheck");
                return;
            }
        }
        report(s)
    };
    report(Status::Checking);
    let installed_before = installed_layout(root).is_some();
    if let Err(error) = try_update(client, root, check, &report).await {
        if check == Check::Recheck {
            tracing::info!(%error, "workstation runtime: recheck failed");
        }
        report(Status::Failed { error, installed: installed_before });
    }
}

async fn try_update(
    client: &ApplianceClient,
    root: &Path,
    check: Check,
    report: &impl Fn(Status),
) -> Result<(), String> {
    let installed = read_installed(root);
    let manifest = client.runtime_manifest().await.map_err(|e| match e {
        // An appliance from before WP-RT1 has no such route.
        crate::appliance::client::ApplianceError::Refused(d) if d == "Not Found" => {
            "This appliance does not serve workstation runtimes yet: it needs updating.".to_string()
        }
        other => other.to_string(),
    })?;
    if !manifest.available {
        report(Status::Unavailable {
            reason: manifest.reason.unwrap_or_else(|| "No workstation runtime is available.".into()),
            installed: installed_layout(root).is_some(),
        });
        return Ok(());
    }
    let want = wanted(&manifest)?;
    let version = want.docling_version.clone();
    let pieces_dir = root.join("pieces");
    let downloads = root.join("downloads");

    if installed.as_ref() == Some(&want) && installed_layout(root).is_some() {
        // What a recheck left behind, the next start clears.
        if check == Check::Start {
            sweep(root, &want);
        }
        report(Status::Ready { docling_version: version, updated: false, runtime_id: want.runtime_id.clone() });
        return Ok(());
    }

    std::fs::create_dir_all(&pieces_dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&downloads).map_err(|e| e.to_string())?;

    // Only what is not already unpacked is downloaded: a sidecar fix moves
    // one piece, not 3.5 GB.
    let needed: Vec<&RuntimePiece> = ROLES
        .iter()
        .chain(std::iter::once(&VISION))
        .filter_map(|r| piece_of(&manifest, r))
        .filter(|p| !pieces_dir.join(dir_name(p)).is_dir())
        .collect();
    let total: u64 = needed.iter().map(|p| p.bytes).sum();
    let mut before: u64 = 0;

    for piece in needed {
        let part = downloads.join(format!("{}.part", piece.name));
        let last = std::sync::atomic::AtomicU64::new(0);
        client
            .download_runtime_piece(&piece.name, &part, |n| {
                // Throttled: one report per ~8 MB is plenty for a progress bar.
                let prev = last.load(std::sync::atomic::Ordering::Relaxed);
                if n >= prev + 8 * 1024 * 1024 || n == piece.bytes {
                    last.store(n, std::sync::atomic::Ordering::Relaxed);
                    report(Status::Downloading {
                        docling_version: version.clone(),
                        done: before + n.min(piece.bytes),
                        total,
                    });
                }
            })
            .await
            .map_err(|e| e.to_string())?;

        report(Status::Installing { docling_version: version.clone() });
        let sha = sha256_file(part.clone()).await?;
        if sha != piece.sha256 {
            // Never unpacked. Deleted so the next attempt starts clean.
            let _ = std::fs::remove_file(&part);
            return Err(format!(
                "A downloaded piece ({}) did not match the appliance's checksum. It was discarded; \
                 the next start tries again.",
                piece.role
            ));
        }
        unpack(&part, &pieces_dir, dir_name(piece)).await?;
        let _ = std::fs::remove_file(&part);
        before += piece.bytes;
    }

    // The switch: current.json replaced last, atomically.
    let tmp = root.join("current.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(&want).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, root.join("current.json")).map_err(|e| e.to_string())?;
    if installed_layout(root).is_none() {
        return Err("The downloaded runtime is incomplete (no Python in it).".into());
    }

    // A recheck leaves the previous pieces: the running session's sidecars
    // use them until the user restarts.
    if check == Check::Start {
        sweep(root, &want);
    }
    report(Status::Ready { docling_version: version, updated: true, runtime_id: want.runtime_id.clone() });
    Ok(())
}

async fn sha256_file(path: PathBuf) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use std::io::Read as _;
        let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
        let mut h = Sha256::new();
        let mut buf = vec![0u8; 4 * 1024 * 1024];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
        }
        Ok(hex::encode(h.finalize()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Unpack `zip` to `pieces/<name>`: into `<name>.tmp`, then renamed, so a
/// half-unpacked piece is never mistaken for a whole one.
async fn unpack(zip: &Path, pieces: &Path, name: &str) -> Result<(), String> {
    let tmp = pieces.join(format!("{name}.tmp"));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;

    // Windows' own bsdtar (System32, Windows 10 1803+) reads zip.
    let tar = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
        .join("tar.exe");
    let mut command = tokio::process::Command::new(&tar);
    command.arg("-xf").arg(zip).arg("-C").arg(&tmp);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = command
        .output()
        .await
        .map_err(|e| format!("Couldn't run {}: {e}", tar.display()))?;
    if !out.status.success() {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(format!(
            "Couldn't unpack a downloaded piece: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    rename_when_released(&tmp, &pieces.join(name)).await
}

/// Rename a freshly unpacked folder. Windows refuses ("Access is denied") to
/// rename a folder while anything holds a file inside it open, and the virus
/// scanner opens every file tar has just written, so the first tries can fail
/// for a few seconds. Retried for about a minute before it is an error.
async fn rename_when_released(from: &Path, to: &Path) -> Result<(), String> {
    let mut delay = std::time::Duration::from_millis(250);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied
                && std::time::Instant::now() < deadline =>
            {
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(std::time::Duration::from_secs(4));
            }
            Err(e) => {
                return Err(format!(
                    "Couldn't move an unpacked piece into place ({e}). Something, \
                     often a virus scanner, kept its files open; the next start tries again."
                ))
            }
        }
    }
}

/// Remove pieces and partial downloads the current runtime does not use.
/// Best effort: a piece a running sidecar still holds open stays until the
/// next start.
fn sweep(root: &Path, keep: &Installed) {
    let keep_dirs: Vec<&String> = [&keep.python, &keep.docling, &keep.media]
        .into_iter()
        .chain(keep.vision.as_ref())
        .collect();
    if let Ok(entries) = std::fs::read_dir(root.join("pieces")) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !keep_dirs.iter().any(|k| **k == name) {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(root.join("downloads")) {
        for e in entries.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "kuloko-runtime-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn piece(role: &str, sha: &str) -> RuntimePiece {
        RuntimePiece {
            role: role.into(),
            name: format!("{role}-{}.zip", &sha[..16]),
            bytes: 10,
            sha256: sha.into(),
        }
    }

    fn manifest() -> RuntimeManifest {
        RuntimeManifest {
            available: true,
            reason: None,
            runtime_id: "r1".into(),
            docling_version: "2.127.0".into(),
            pieces: vec![
                piece("python", &"a".repeat(64)),
                piece("docling", &"b".repeat(64)),
                piece("media", &"c".repeat(64)),
            ],
        }
    }

    #[test]
    fn a_coherent_manifest_names_one_folder_per_role() {
        let w = wanted(&manifest()).unwrap();
        assert_eq!(w.python, "a".repeat(16));
        assert_eq!(w.docling, "b".repeat(16));
        assert_eq!(w.media, "c".repeat(16));
    }

    #[test]
    fn a_manifest_whose_name_is_not_its_hash_is_refused() {
        let mut m = manifest();
        m.pieces[1].name = format!("docling-{}.zip", "f".repeat(16));
        assert!(wanted(&m).is_err());
    }

    #[test]
    fn the_vision_piece_is_optional_and_checked_like_the_others() {
        // Without it: as before v3.
        assert_eq!(wanted(&manifest()).unwrap().vision, None);
        let mut m = manifest();
        m.pieces.push(piece("vision", &"d".repeat(64)));
        assert_eq!(wanted(&m).unwrap().vision, Some("d".repeat(16)));
        m.pieces[3].name = format!("vision-{}.zip", "f".repeat(16));
        assert!(wanted(&m).is_err(), "a vision piece whose name is not its hash");
    }

    #[test]
    fn a_current_json_from_before_v3_still_reads_and_finds_no_vision() {
        let root = tmp();
        let old = r#"{"runtime_id":"r0","docling_version":"2.127.0","python":"aaaa","docling":"bbbb","media":"cccc"}"#;
        std::fs::write(root.join("current.json"), old).unwrap();
        let i = read_installed(&root).unwrap();
        assert_eq!(i.vision, None);
        assert_eq!(layout_of(&root, &i).vision_dir, None);
        // With the piece unpacked, the layout points the sidecar at it.
        let with = Installed { vision: Some("dddd".into()), ..i };
        std::fs::create_dir_all(root.join("pieces").join("dddd").join("vision")).unwrap();
        assert_eq!(
            layout_of(&root, &with).vision_dir,
            Some(root.join("pieces").join("dddd").join("vision"))
        );
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_manifest_missing_a_role_is_refused() {
        let mut m = manifest();
        m.pieces.pop();
        assert!(wanted(&m).is_err());
    }

    #[test]
    fn an_installed_runtime_is_used_only_when_whole() {
        let root = tmp();
        let i = wanted(&manifest()).unwrap();
        std::fs::write(root.join("current.json"), serde_json::to_vec(&i).unwrap()).unwrap();
        assert!(installed_layout(&root).is_none(), "no Python yet");

        let l = layout_of(&root, &i);
        std::fs::create_dir_all(l.python.parent().unwrap()).unwrap();
        std::fs::create_dir_all(l.script.parent().unwrap()).unwrap();
        std::fs::write(&l.python, b"").unwrap();
        std::fs::write(&l.script, b"").unwrap();
        let got = installed_layout(&root).unwrap();
        assert_eq!(got.models_dir, root.join("pieces").join("c".repeat(16)).join("whisper"));
        assert_eq!(got.docling_artifacts, root.join("pieces").join("b".repeat(16)).join("docling"));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn the_sweep_keeps_the_runtime_in_use_and_nothing_else() {
        let root = tmp();
        let i = wanted(&manifest()).unwrap();
        for d in [&i.python, &i.docling, &i.media, &"d".repeat(16)] {
            std::fs::create_dir_all(root.join("pieces").join(d)).unwrap();
        }
        std::fs::create_dir_all(root.join("downloads")).unwrap();
        std::fs::write(root.join("downloads").join("old.part"), b"x").unwrap();
        sweep(&root, &i);
        assert!(root.join("pieces").join(&i.media).is_dir());
        assert!(!root.join("pieces").join("d".repeat(16)).exists());
        assert!(!root.join("downloads").join("old.part").exists());
        std::fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn tar_unpacks_a_zip_into_place() {
        // A real zip, made by Windows' own tar (bsdtar writes zip with -a).
        let root = tmp();
        let src = root.join("src");
        std::fs::create_dir_all(src.join("python")).unwrap();
        std::fs::write(src.join("python").join("python.exe"), b"py").unwrap();
        let zip = root.join("p.zip");
        let ok = std::process::Command::new("tar")
            .arg("-a").arg("-cf").arg(&zip).arg("-C").arg(&src).arg("python")
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !ok {
            eprintln!("tar not available; skipping");
            return;
        }
        let pieces = root.join("pieces");
        std::fs::create_dir_all(&pieces).unwrap();
        unpack(&zip, &pieces, "abc").await.unwrap();
        assert_eq!(std::fs::read(pieces.join("abc").join("python").join("python.exe")).unwrap(), b"py");
        assert!(!pieces.join("abc.tmp").exists());
        std::fs::remove_dir_all(&root).ok();
    }

    /// A zip of `files` (path, bytes), made by Windows' own tar. None when
    /// tar can't (the test then skips, as `tar_unpacks_a_zip_into_place`).
    fn zip_of(dir: &Path, name: &str, files: &[(&str, &[u8])]) -> Option<Vec<u8>> {
        let src = dir.join(format!("{name}-src"));
        for (path, bytes) in files {
            let p = src.join(path);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, bytes).unwrap();
        }
        let top: std::collections::BTreeSet<&str> =
            files.iter().map(|(p, _)| p.split('/').next().unwrap()).collect();
        let zip = dir.join(format!("{name}.zip"));
        let ok = std::process::Command::new("tar")
            .arg("-a").arg("-cf").arg(&zip).arg("-C").arg(&src)
            .args(top)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        ok.then(|| std::fs::read(&zip).unwrap())
    }

    /// An appliance on loopback that serves `manifest` and `files` as
    /// routers/prep_runtime.py does, one request per connection.
    async fn runtime_server(
        manifest: Arc<Mutex<String>>,
        files: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>>,
    ) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                let manifest = manifest.clone();
                let files = files.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 8192];
                    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                        let n = sock.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let head = String::from_utf8_lossy(&buf).to_string();
                    let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                    let (status, body, kind) = if path == "/api/prep/runtime/manifest" {
                        ("200 OK", manifest.lock().unwrap().clone().into_bytes(), "application/json")
                    } else if let Some(name) = path.strip_prefix("/api/prep/runtime/files/") {
                        match files.lock().unwrap().get(name) {
                            Some(b) => ("200 OK", b.clone(), "application/zip"),
                            None => ("404 Not Found", br#"{"detail":"Not Found"}"#.to_vec(), "application/json"),
                        }
                    } else {
                        ("404 Not Found", br#"{"detail":"Not Found"}"#.to_vec(), "application/json")
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = sock.write_all(reply.as_bytes()).await;
                    let _ = sock.write_all(&body).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        url
    }

    /// The manifest naming these pieces, plus the files map entries for them.
    fn publish(
        pieces: &[(&str, &Vec<u8>)],
        runtime_id: &str,
        files: &mut std::collections::HashMap<String, Vec<u8>>,
    ) -> String {
        let listed: Vec<serde_json::Value> = pieces
            .iter()
            .map(|(role, bytes)| {
                let sha = hex::encode(Sha256::digest(bytes));
                let name = format!("{role}-{}.zip", &sha[..16]);
                files.insert(name.clone(), (*bytes).clone());
                serde_json::json!({"role": role, "name": name, "bytes": bytes.len(), "sha256": sha})
            })
            .collect();
        serde_json::json!({
            "available": true, "runtime_id": runtime_id, "docling_version": "2.127.0", "pieces": listed
        })
        .to_string()
    }

    /// The point of `Check::Recheck`: an administrator's new runtime reaches
    /// an app that is never restarted, without pulling the running session's
    /// pieces out from under it, and a check that finds nothing says nothing.
    #[tokio::test]
    async fn a_recheck_while_the_app_runs_installs_the_new_runtime_and_keeps_the_old_pieces() {
        let root = tmp();
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let python = |tag: &'static [u8]| {
            zip_of(&work, std::str::from_utf8(tag).unwrap(), &[
                ("python/python.exe", tag),
                ("sidecar/kuloko_prep_sidecar.py", tag),
            ])
        };
        let (Some(py_a), Some(py_b), Some(docling), Some(media)) = (
            python(b"py-a"),
            python(b"py-b"),
            zip_of(&work, "docling", &[("docling/model", b"d")]),
            zip_of(&work, "media", &[("whisper/model", b"m")]),
        ) else {
            eprintln!("tar not available; skipping");
            return;
        };
        let files = Arc::new(Mutex::new(std::collections::HashMap::new()));
        let first = publish(
            &[("python", &py_a), ("docling", &docling), ("media", &media)],
            "r-a",
            &mut files.lock().unwrap(),
        );
        let manifest = Arc::new(Mutex::new(first));
        let url = runtime_server(manifest.clone(), files.clone()).await;
        let client = ApplianceClient::for_downloads(&url, None).unwrap();
        let rt = root.join("runtime");

        let run = |check: Check| {
            let seen = Arc::new(Mutex::new(Vec::<Status>::new()));
            let s2 = seen.clone();
            let client = &client;
            let rt = rt.clone();
            async move {
                update(client, &rt, check, move |s| s2.lock().unwrap().push(s)).await;
                let got = seen.lock().unwrap().clone();
                got
            }
        };
        let ready = |seen: &[Status]| seen.last().cloned();

        // 1. At start: the whole runtime, every step reported.
        let seen = run(Check::Start).await;
        assert_eq!(seen.first(), Some(&Status::Checking), "positive control: the start check reports");
        assert!(matches!(ready(&seen), Some(Status::Ready { updated: true, .. })), "{seen:?}");
        let a = read_installed(&rt).unwrap();
        let a_python = rt.join("pieces").join(&a.python);
        assert_eq!(std::fs::read(installed_layout(&rt).unwrap().python).unwrap(), b"py-a");

        // 2. The administrator publishes a new Python piece while the app runs.
        let second = publish(
            &[("python", &py_b), ("docling", &docling), ("media", &media)],
            "r-b",
            &mut files.lock().unwrap(),
        );
        *manifest.lock().unwrap() = second;
        let seen = run(Check::Recheck).await;
        assert!(!seen.contains(&Status::Checking), "a recheck does not announce itself: {seen:?}");
        assert!(matches!(ready(&seen), Some(Status::Ready { updated: true, ref runtime_id, .. }) if runtime_id == "r-b"), "{seen:?}");
        assert_eq!(std::fs::read(installed_layout(&rt).unwrap().python).unwrap(), b"py-b");
        assert!(a_python.join("python").join("python.exe").is_file(),
            "the running session's pieces stay until the next start");

        // 3. Nothing new: nothing reported.
        assert_eq!(run(Check::Recheck).await, Vec::<Status>::new());

        // 4. The next start: current, and what the recheck left is cleared.
        let seen = run(Check::Start).await;
        assert!(matches!(ready(&seen), Some(Status::Ready { updated: false, .. })), "{seen:?}");
        assert!(!a_python.exists(), "the next start sweeps the previous pieces");

        // 5. The appliance gone: a recheck stays quiet; a start says so.
        let gone = ApplianceClient::for_downloads("http://127.0.0.1:9", None).unwrap();
        let quiet = Arc::new(Mutex::new(Vec::<Status>::new()));
        let q2 = quiet.clone();
        update(&gone, &rt, Check::Recheck, move |s| q2.lock().unwrap().push(s)).await;
        assert!(quiet.lock().unwrap().is_empty(), "{:?}", quiet.lock().unwrap());
        let loud = Arc::new(Mutex::new(Vec::<Status>::new()));
        let l2 = loud.clone();
        update(&gone, &rt, Check::Start, move |s| l2.lock().unwrap().push(s)).await;
        assert!(matches!(loud.lock().unwrap().last(), Some(Status::Failed { installed: true, .. })));

        std::fs::remove_dir_all(&root).ok();
    }

    // What the installed app hit: a file inside the unpacked folder held open
    // (as a virus scanner does) makes the rename fail with Access is denied.
    #[cfg(windows)]
    #[tokio::test]
    async fn an_unpacked_piece_moves_into_place_once_a_scanner_lets_go() {
        use std::os::windows::fs::OpenOptionsExt as _;
        let root = tmp();
        let from = root.join("abc.tmp");
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join("f"), b"x").unwrap();
        // FILE_SHARE_READ only: no FILE_SHARE_DELETE, so the folder can't be renamed.
        let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(from.join("f")).unwrap();
        assert_eq!(
            std::fs::rename(&from, root.join("probe")).unwrap_err().kind(),
            std::io::ErrorKind::PermissionDenied,
            "positive control: a held file blocks the rename"
        );
        let release = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            drop(held);
        });
        rename_when_released(&from, &root.join("abc")).await.unwrap();
        release.await.unwrap();
        assert!(root.join("abc").join("f").exists());
        std::fs::remove_dir_all(&root).ok();
    }
}

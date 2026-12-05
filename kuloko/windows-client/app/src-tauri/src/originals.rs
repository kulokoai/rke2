//! WP-OR1 — originals stay home (docs/WP-OR1_OriginalsStayHome_Kickoff.md).
//!
//! The appliance may not keep a document's original ("Keep original files"
//! off). This app is how a person reaches it instead:
//!
//!   * **Picking.** The Windows dialog, opened HERE, so the real path of each
//!     chosen file is known and sent with the upload as its location (a mapped
//!     drive becomes its network path: a drive letter means nothing on a
//!     colleague's machine). The page gets each file's bytes once, by a token
//!     this module issued, never by a path.
//!
//!   * **Opening.** The page names a DOCUMENT, never a path. This asks the
//!     appliance (through the one chokepoint, the user's own session and the
//!     document's own gate) where that document's original lives and what its
//!     SHA-256 was at upload, reads the file, hashes it while reading, and
//!     hands the page the bytes to play or show. A changed file is shown with
//!     a warning; a missing one is reported as missing. A page cannot make
//!     the app read an arbitrary file: the only path ever read is the one the
//!     appliance recorded for a document this user may see.
//!
//! The frontend still has no `fs` capability. Every read is here.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::Response;

use crate::api_proxy::ApiProxy;

/// The upload ceiling for one picked file. The page serialises the upload in
/// memory (shell/apiFetch.ts), so a larger file is refused here, kindly.
pub const MAX_PICK_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Shown in place up to this size, as the appliance's own viewer does
/// (ui/src/lib/media/applianceVideo.ts); above it, the Windows program.
pub const MAX_IN_PLACE_BYTES: u64 = 512 * 1024 * 1024;

/// Played or shown in the app.
pub fn in_place_type(path: &Path) -> Option<(&'static str, &'static str)> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "mp4" | "m4v" => ("video", "video/mp4"),
        "mov" => ("video", "video/quicktime"),
        "webm" => ("video", "video/webm"),
        "png" => ("image", "image/png"),
        "jpg" | "jpeg" => ("image", "image/jpeg"),
        _ => return None,
    })
}

/// Handed to its Windows program. Document and media types the appliance
/// ingests, nothing that runs: an original is never executed from here.
pub fn opens_externally(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp"
            | "rtf" | "txt" | "md" | "csv" | "json" | "png" | "jpg" | "jpeg" | "mp4" | "m4v"
            | "mov" | "webm" | "avi" | "mkv"
    )
}

// ── Picking ────────────────────────────────────────────────────────────────

/// Files picked in the dialog, by the token the page was given.
#[derive(Default)]
pub struct PickedFiles(pub Mutex<HashMap<String, PathBuf>>);

/// Bytes of an original read for the page, by token, taken once.
#[derive(Default)]
pub struct OpenedOriginals(pub Mutex<HashMap<String, Vec<u8>>>);

#[derive(Debug, Serialize)]
pub struct Picked {
    pub token: String,
    pub name: String,
    pub size: u64,
    pub media_type: String,
    pub location: String,
    pub location_kind: &'static str,
}

/// A path as it should be recorded: a mapped drive as its network path.
pub fn recorded_location(path: &Path) -> (String, &'static str) {
    let shown = universal_name(path).unwrap_or_else(|| path.to_string_lossy().into_owned());
    // `\\?\UNC\server\share` is how Windows spells a long network path.
    let shown = match shown.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => shown.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(shown),
    };
    let kind = if shown.starts_with(r"\\") { "network" } else { "local" };
    (shown, kind)
}

#[cfg(windows)]
fn universal_name(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt as _;
    use windows::core::PCWSTR;
    use windows::Win32::NetworkManagement::WNet::{
        WNetGetUniversalNameW, UNIVERSAL_NAME_INFOW, UNIVERSAL_NAME_INFO_LEVEL,
    };

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // UNIVERSAL_NAME_INFOW is a pointer followed by the string it points at.
    let mut buffer = vec![0u8; 4096];
    let mut size = buffer.len() as u32;
    // SAFETY: `wide` is NUL-terminated and outlives the call; `buffer` is
    // `size` bytes, which the call is told and does not exceed.
    let status = unsafe {
        WNetGetUniversalNameW(
            PCWSTR(wide.as_ptr()),
            UNIVERSAL_NAME_INFO_LEVEL,
            buffer.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status.0 != 0 {
        return None; // not a mapped network drive: the path is the path
    }
    // SAFETY: on success the buffer starts with a UNIVERSAL_NAME_INFOW whose
    // pointer refers to a NUL-terminated string inside the same buffer.
    let info = unsafe { &*(buffer.as_ptr() as *const UNIVERSAL_NAME_INFOW) };
    let name = unsafe { info.lpUniversalName.to_string() }.ok()?;
    (!name.is_empty()).then_some(name)
}

#[cfg(not(windows))]
fn universal_name(_path: &Path) -> Option<String> {
    None
}

fn media_type_of(path: &Path) -> String {
    in_place_type(path)
        .map(|(_, t)| t.to_string())
        .unwrap_or_else(|| "application/octet-stream".into())
}

/// Describe picked paths for the page and remember them under fresh tokens.
pub fn remember_picked(state: &PickedFiles, paths: Vec<PathBuf>) -> Result<Vec<Picked>, String> {
    let mut out = Vec::new();
    let mut held = state.0.lock().map_err(|_| "Couldn't read the chosen files.".to_string())?;
    for path in paths {
        let meta = std::fs::metadata(&path).map_err(|_| "Couldn't read a chosen file.".to_string())?;
        if !meta.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "file".into());
        if meta.len() > MAX_PICK_BYTES {
            return Err(format!("{name} is too large to upload from here."));
        }
        let (location, location_kind) = recorded_location(&path);
        let token = uuid::Uuid::new_v4().to_string();
        out.push(Picked {
            token: token.clone(),
            name,
            size: meta.len(),
            media_type: media_type_of(&path),
            location,
            location_kind,
        });
        held.insert(token, path);
    }
    Ok(out)
}

/// The Windows dialog. An empty list when the person cancels.
#[tauri::command]
pub async fn pick_originals(
    app: tauri::AppHandle,
    state: tauri::State<'_, PickedFiles>,
    photos_only: bool,
) -> Result<Vec<Picked>, String> {
    use tauri_plugin_dialog::DialogExt as _;
    let mut dialog = app.dialog().file().set_title("Choose files to upload");
    if photos_only {
        dialog = dialog.add_filter("Photos", &["jpg", "jpeg", "png", "webp", "gif", "bmp"]);
    }
    let picked = tokio::task::spawn_blocking(move || dialog.blocking_pick_files())
        .await
        .map_err(|e| e.to_string())?;
    let paths: Vec<PathBuf> = picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .collect();
    remember_picked(&state, paths)
}

/// The bytes of a picked file, once, by its token.
#[tauri::command]
pub async fn picked_original(
    state: tauri::State<'_, PickedFiles>,
    token: String,
) -> Result<Response, String> {
    let path = state
        .0
        .lock()
        .map_err(|_| "Choose the file again.".to_string())?
        .remove(&token)
        .ok_or_else(|| "Choose the file again.".to_string())?;
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|_| "Couldn't read a chosen file.".to_string())?;
    Ok(Response::new(bytes))
}

// ── Opening ────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct Origin {
    pub recorded: bool,
    pub location: Option<String>,
    pub location_kind: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Opened {
    /// Bytes ready for the page under `token` (`opened_original_bytes`).
    Ready { kind: &'static str, media_type: &'static str, token: String, changed: bool },
    External { changed: bool },
    Missing,
    Refused { message: String },
}

/// The SHA-256 of a file, reading it once. Optionally keeps the bytes.
pub fn hash_file(path: &Path, keep: bool) -> std::io::Result<(String, Option<Vec<u8>>)> {
    use std::io::Read as _;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut kept = keep.then(Vec::new);
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        if let Some(k) = kept.as_mut() {
            k.extend_from_slice(&buf[..n]);
        }
    }
    Ok((hex::encode(hasher.finalize()), kept))
}

/// What to do with a document's recorded original. `open_external` hands a
/// file to its Windows program (injected so this is testable).
pub fn open_recorded(
    origin: &Origin,
    opened: &OpenedOriginals,
    open_external: impl FnOnce(&Path) -> Result<(), String>,
) -> Opened {
    let (Some(location), true) = (
        origin.location.as_deref(),
        origin.recorded && matches!(origin.location_kind.as_str(), "local" | "network"),
    ) else {
        return Opened::Refused {
            message: "No file path was recorded for this document. Copy where it's kept instead."
                .into(),
        };
    };
    let path = PathBuf::from(location);
    let meta = match std::fs::metadata(&path) {
        Ok(m) if m.is_file() => m,
        _ => return Opened::Missing,
    };
    let expected = origin.sha256.as_deref().unwrap_or("").to_ascii_lowercase();
    match in_place_type(&path) {
        Some((kind, media_type)) if meta.len() <= MAX_IN_PLACE_BYTES => {
            let Ok((hash, Some(bytes))) = hash_file(&path, true) else {
                return Opened::Missing;
            };
            let token = uuid::Uuid::new_v4().to_string();
            if let Ok(mut held) = opened.0.lock() {
                held.insert(token.clone(), bytes);
            }
            Opened::Ready { kind, media_type, token, changed: hash != expected }
        }
        _ if opens_externally(&path) => {
            let Ok((hash, _)) = hash_file(&path, false) else {
                return Opened::Missing;
            };
            match open_external(&path) {
                Ok(()) => Opened::External { changed: hash != expected },
                Err(message) => Opened::Refused { message },
            }
        }
        _ => Opened::Refused {
            message: "This kind of file isn't opened from here. Copy the path instead.".into(),
        },
    }
}

fn percent_encode_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Open a document's original from the location the appliance recorded.
#[tauri::command]
pub async fn open_original(
    app: tauri::AppHandle,
    proxy: tauri::State<'_, Option<Arc<ApiProxy>>>,
    opened: tauri::State<'_, OpenedOriginals>,
    document: String,
) -> Result<Opened, String> {
    let proxy = proxy
        .as_ref()
        .ok_or("No appliance is configured for this workstation.")?
        .clone();
    if document.is_empty() || document.contains(['/', '\\']) || document.starts_with('.') {
        return Err("No such document.".into());
    }
    let path = format!("/api/documents/{}/origin", percent_encode_segment(&document));
    let url = proxy.url_for(&path).map_err(|e| e.to_string())?;
    let response = proxy
        .http
        .get(url)
        .header("x-kuloko-csrf", "1")
        .send()
        .await
        .map_err(|_| "Can't reach the appliance.".to_string())?;
    if !response.status().is_success() {
        // The document's own gate: hidden and missing answer alike (D4).
        return Ok(Opened::Refused { message: "This document isn't available.".into() });
    }
    let origin: Origin = response.json().await.map_err(|_| "The appliance's answer was unreadable.".to_string())?;
    let app_handle = app.clone();
    let opened_state: &OpenedOriginals = &opened;
    // File reads are blocking; done on this task, which is already off the UI thread.
    Ok(open_recorded(&origin, opened_state, move |p| {
        use tauri_plugin_opener::OpenerExt as _;
        app_handle
            .opener()
            .open_path(p.to_string_lossy(), None::<&str>)
            .map_err(|_| "Windows couldn't open this file.".to_string())
    }))
}

/// The bytes `open_original` read, once, by its token.
#[tauri::command]
pub async fn opened_original_bytes(
    opened: tauri::State<'_, OpenedOriginals>,
    token: String,
) -> Result<Response, String> {
    let bytes = opened
        .0
        .lock()
        .map_err(|_| "Open the original again.".to_string())?
        .remove(&token)
        .ok_or_else(|| "Open the original again.".to_string())?;
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin(location: &Path, kind: &str, sha: &str) -> Origin {
        Origin {
            recorded: true,
            location: Some(location.to_string_lossy().into_owned()),
            location_kind: kind.into(),
            sha256: Some(sha.into()),
        }
    }

    fn sha(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }

    #[test]
    fn a_video_is_read_hashed_and_held_for_the_page() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("clip.mp4");
        std::fs::write(&p, b"\0\0\0\x18ftypmp42video").unwrap();
        let held = OpenedOriginals::default();
        let out = open_recorded(&origin(&p, "local", &sha(b"\0\0\0\x18ftypmp42video")), &held, |_| {
            panic!("a video plays in place")
        });
        let Opened::Ready { kind, media_type, token, changed } = out else { panic!("{out:?}") };
        assert_eq!((kind, media_type, changed), ("video", "video/mp4", false));
        assert_eq!(held.0.lock().unwrap().remove(&token).unwrap(), b"\0\0\0\x18ftypmp42video");
    }

    #[test]
    fn a_changed_file_is_still_shown_and_flagged() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("van.PNG");
        std::fs::write(&p, b"edited bytes").unwrap();
        let out = open_recorded(&origin(&p, "network", &sha(b"original bytes")), &OpenedOriginals::default(), |_| Ok(()));
        assert!(matches!(out, Opened::Ready { kind: "image", changed: true, .. }), "{out:?}");
    }

    #[test]
    fn a_missing_file_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let out = open_recorded(&origin(&dir.path().join("gone.mp4"), "local", "x"), &OpenedOriginals::default(), |_| Ok(()));
        assert_eq!(out, Opened::Missing);
    }

    #[test]
    fn a_typed_or_unrecorded_location_is_never_read() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("note.txt");
        std::fs::write(&p, b"x").unwrap();
        for kind in ["typed", "none"] {
            let out = open_recorded(&origin(&p, kind, &sha(b"x")), &OpenedOriginals::default(), |_| {
                panic!("never opened")
            });
            assert!(matches!(out, Opened::Refused { .. }), "{kind}: {out:?}");
        }
    }

    #[test]
    fn a_document_opens_in_its_program_and_a_program_never_runs() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("statement.pdf");
        std::fs::write(&pdf, b"%PDF-1.7").unwrap();
        let mut asked = None;
        let out = open_recorded(&origin(&pdf, "local", &sha(b"%PDF-1.7")), &OpenedOriginals::default(), |p| {
            asked = Some(p.to_path_buf());
            Ok(())
        });
        assert_eq!(out, Opened::External { changed: false });
        assert_eq!(asked.as_deref(), Some(pdf.as_path()));
        let exe = dir.path().join("setup.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        let out = open_recorded(&origin(&exe, "local", &sha(b"MZ")), &OpenedOriginals::default(), |_| {
            panic!("an executable is never handed to Windows")
        });
        assert!(matches!(out, Opened::Refused { .. }));
    }

    #[test]
    fn picked_files_get_tokens_and_their_location() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("van.jpg");
        std::fs::write(&p, b"\xff\xd8\xff").unwrap();
        let state = PickedFiles::default();
        let picked = remember_picked(&state, vec![p.clone(), dir.path().to_path_buf()]).unwrap();
        assert_eq!(picked.len(), 1, "a folder is not a file");
        assert_eq!(picked[0].name, "van.jpg");
        assert_eq!(picked[0].media_type, "image/jpeg");
        assert_eq!(picked[0].location_kind, "local");
        assert!(picked[0].location.ends_with("van.jpg"));
        assert_eq!(state.0.lock().unwrap().get(&picked[0].token), Some(&p));
    }

    #[test]
    fn long_network_paths_are_recorded_plainly() {
        let (loc, kind) = recorded_location(Path::new(r"\\?\UNC\fs01\evidence\van.png"));
        assert_eq!((loc.as_str(), kind), (r"\\fs01\evidence\van.png", "network"));
        let (loc, kind) = recorded_location(Path::new(r"\\fs01\evidence\van.png"));
        assert_eq!((loc.as_str(), kind), (r"\\fs01\evidence\van.png", "network"));
    }

    #[test]
    fn a_document_name_is_one_encoded_path_segment() {
        assert_eq!(percent_encode_segment("van photo#1.png"), "van%20photo%231.png");
    }
}

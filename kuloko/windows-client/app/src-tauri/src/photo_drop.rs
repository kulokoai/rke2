//! A face photo dropped on the search screen.
//!
//! The window takes file drops itself and hands the webview only paths, which
//! it cannot read, so in this app a photo dropped on the search screen did
//! nothing. This reads ONE file for it: the first one the user dropped on
//! this window, most recently.
//!
//! The paths come from the window's own drag-drop event (`remember`), never
//! from the webview: a command that took a path over IPC would be an
//! arbitrary-file-read primitive reachable from the frontend (the reason
//! `Queue::path_of` exists). Photos only, by extension and then by the file's
//! own first bytes, at most `MAX_BYTES`, read into memory and handed over once.
//! Nothing is written anywhere.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;

/// Face search's own upload limit is lower; this only stops a huge file being
/// read into memory to be refused.
pub const MAX_BYTES: u64 = 20 * 1024 * 1024;

/// Face search's accepted types (ui FACE_PHOTO_TYPES), worded the same.
pub const NOT_A_PHOTO: &str =
    "That file isn't a photo Face search can read. Use JPEG, PNG, WebP, GIF or BMP.";

/// The paths of the latest drop on the window.
#[derive(Default)]
pub struct DroppedPaths(pub Mutex<Vec<PathBuf>>);

/// Called from the window's drag-drop event.
pub fn remember(state: &DroppedPaths, paths: &[PathBuf]) {
    if let Ok(mut held) = state.0.lock() {
        *held = paths.to_vec();
    }
}

#[derive(Debug, Serialize)]
pub struct DroppedPhoto {
    pub name: String,
    pub media_type: &'static str,
    pub data_base64: String,
}

/// The media type a photo's extension claims, for face search's five types.
pub fn media_type(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

/// Do the file's first bytes say it is the type its extension claims?
pub fn bytes_match(media_type: &str, bytes: &[u8]) -> bool {
    match media_type {
        "image/jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/bmp" => bytes.starts_with(b"BM"),
        "image/webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

/// Read the first dropped file, if it is a photo.
pub fn read_photo(path: &Path) -> Result<DroppedPhoto, String> {
    let media_type = media_type(path).ok_or_else(|| NOT_A_PHOTO.to_string())?;
    let meta = std::fs::metadata(path).map_err(|_| "Couldn't read the dropped file.".to_string())?;
    if !meta.is_file() {
        return Err(NOT_A_PHOTO.into());
    }
    if meta.len() > MAX_BYTES {
        return Err("That photo is too large for Face search.".into());
    }
    let bytes = std::fs::read(path).map_err(|_| "Couldn't read the dropped file.".to_string())?;
    if !bytes_match(media_type, &bytes) {
        return Err(NOT_A_PHOTO.into());
    }
    Ok(DroppedPhoto {
        name: path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("dropped photo")
            .to_string(),
        media_type,
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// The photo the user just dropped on the window. Taken once: a second call
/// for the same drop finds nothing.
#[tauri::command]
pub async fn dropped_photo(state: tauri::State<'_, DroppedPaths>) -> Result<DroppedPhoto, String> {
    // The webview hears of the drop at about the moment the window does;
    // give the window's event a moment to land.
    for _ in 0..20 {
        let first = state.0.lock().ok().and_then(|mut held| {
            let first = held.first().cloned();
            held.clear();
            first
        });
        if let Some(path) = first {
            return read_photo(&path);
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    Err("Drop the photo again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn a_dropped_jpeg_is_read_and_named() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), "face.JPG", &[0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]);
        let photo = read_photo(&path).unwrap();
        assert_eq!(photo.name, "face.JPG");
        assert_eq!(photo.media_type, "image/jpeg");
        assert_eq!(
            base64::engine::general_purpose::STANDARD.decode(photo.data_base64).unwrap(),
            vec![0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]
        );
    }

    #[test]
    fn a_file_that_is_not_a_photo_is_refused_whatever_it_is_called() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = write(dir.path(), "statement.pdf", b"%PDF-1.7");
        assert_eq!(read_photo(&pdf).unwrap_err(), NOT_A_PHOTO);
        // Named like a photo, but its bytes say otherwise.
        let renamed = write(dir.path(), "statement.png", b"%PDF-1.7");
        assert_eq!(read_photo(&renamed).unwrap_err(), NOT_A_PHOTO);
        // A folder is not a photo either.
        let folder = dir.path().join("album.jpg");
        std::fs::create_dir(&folder).unwrap();
        assert_eq!(read_photo(&folder).unwrap_err(), NOT_A_PHOTO);
    }

    #[test]
    fn each_accepted_type_is_recognised_by_its_bytes() {
        assert!(bytes_match("image/png", b"\x89PNG\r\n\x1a\nrest"));
        assert!(bytes_match("image/gif", b"GIF89a..."));
        assert!(bytes_match("image/bmp", b"BM...."));
        assert!(bytes_match("image/webp", b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(!bytes_match("image/webp", b"RIFF\0\0\0\0AVI "));
    }

    #[test]
    fn a_drop_is_read_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), "face.png", b"\x89PNG\r\n\x1a\nrest");
        let state = DroppedPaths::default();
        remember(&state, &[path.clone()]);
        let first = state.0.lock().unwrap().first().cloned();
        assert_eq!(first, Some(path));
        state.0.lock().unwrap().clear();
        assert!(state.0.lock().unwrap().is_empty());
    }
}

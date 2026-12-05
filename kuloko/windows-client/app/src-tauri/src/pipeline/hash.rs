//! Streaming SHA-256 over a source document.
//!
//! Constant memory regardless of file size. The source is never read into a
//! buffer whole — not here, and not in `appliance::client::submit`, which
//! streams the same file again straight into the multipart body.
//!
//! Two passes over the file rather than one, deliberately. The alternative is
//! to hold the bytes in memory between hashing and upload, which for a 500 MB
//! scanned PDF costs 500 MB of resident memory to save one sequential read the
//! OS has almost certainly cached anyway. The brief's whole architecture is
//! "peak memory is one document"; making that one document's *extraction*
//! rather than its extraction plus its source is the difference between a
//! 5,000-file batch that runs and one that does not.
//!
//! ## The file can change between the two passes
//!
//! It can, and on a network share it will. This needs no client-side
//! handling: the appliance recomputes the source hash from the bytes it
//! actually received and compares against the token. A mismatch becomes
//! `accepted-fallback` — the appliance parses what it got rather than
//! trusting an extraction of something else, the document is still ingested,
//! and the user sees a success with the reason. That is the correct behaviour
//! and it is the appliance's decision to make, not ours.

use std::path::Path;

use anyhow::{Context, Result};
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

/// 1 MiB. Large enough that syscall overhead disappears, small enough that
/// the buffer is irrelevant next to a Docling model.
const CHUNK: usize = 1024 * 1024;

/// Hash a file, returning lowercase hex and the file's length.
///
/// The length is returned because `submit` needs it for the multipart
/// `Content-Length`, and taking it from the same read avoids a second `stat`
/// that could disagree with what was hashed.
pub async fn sha256_file(path: &Path) -> Result<(String, u64)> {
    let mut file = tokio::fs::File::open(path)
        .await
        .with_context(|| "could not open the file for hashing")?;

    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; CHUNK];
    let mut total: u64 = 0;

    loop {
        let read = file
            .read(&mut buffer)
            .await
            .with_context(|| "could not read the file for hashing")?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        total += read as u64;
    }

    Ok((hex::encode(hasher.finalize()), total))
}

/// Hash bytes already in memory — the extraction output.
pub fn sha256_bytes(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn hashes_a_file_in_constant_memory() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.bin");
        // Larger than the chunk, so the loop actually loops.
        let contents = vec![0xABu8; CHUNK * 2 + 12345];
        tokio::fs::write(&path, &contents).await.unwrap();

        let (digest, len) = sha256_file(&path).await.unwrap();
        assert_eq!(len, contents.len() as u64);
        assert_eq!(digest, sha256_bytes(&contents));
    }

    #[tokio::test]
    async fn hashes_an_empty_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("empty.bin");
        tokio::fs::write(&path, b"").await.unwrap();
        let (digest, len) = sha256_file(&path).await.unwrap();
        assert_eq!(len, 0);
        // The well-known SHA-256 of the empty string — a canary for a hasher
        // that silently did nothing.
        assert_eq!(
            digest,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn byte_hashing_is_lowercase_hex() {
        let digest = sha256_bytes(b"hello");
        assert_eq!(digest.len(), 64);
        assert!(digest.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }
}

//! Diagnostic logging — with a hard rule about what may never appear in it.
//!
//! FR-H2 allows a rotating local log so support has something to look at. The
//! rule (SR-4, D4) is that it must contain no document content, no
//! credentials, and **no compartment names**. A compartment's name discloses
//! the existence of an operation; a log file is durable, readable by anyone
//! who can read the user's profile, and routinely collected by support.
//!
//! Three defences, because one is not enough:
//!
//!   1. **`release_max_level_info`** (Cargo.toml) statically compiles every
//!      `debug!` and `trace!` out of release builds — macro body and format
//!      string alike, so the strings never reach the binary's `.rdata` either.
//!      Sidecar chatter is logged at `debug!` for exactly this reason.
//!
//!   2. **`session::Redacted`** makes it impossible to format a compartment
//!      into a log line by accident: no `Display`, and a `Debug` that prints
//!      `<redacted>` — including through the derived `Debug` of any struct
//!      that contains one.
//!
//!   3. **The log lives under `%LOCALAPPDATA%`**, not a shared location, and
//!      carries no filenames of source documents. A filename is often the most
//!      sensitive part of a classified document.
//!
//! What is deliberately absent: any remote sink. No crash reporter, no
//! telemetry, no log shipping. Constraint 4 permits exactly one network
//! destination and this is not it.

use std::path::PathBuf;

use tracing_subscriber::filter::EnvFilter;
use tracing_subscriber::prelude::*;

/// Keep a bounded amount of history. Rotating daily with a small retention
/// means a long-running install cannot quietly fill a user's profile.
const MAX_LOG_FILES: usize = 5;

pub fn init() {
    let directory = log_directory();
    let _ = std::fs::create_dir_all(&directory);

    let appender = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix("kuloko-prep")
        .filename_suffix("log")
        .max_log_files(MAX_LOG_FILES)
        .build(&directory);

    // `info` by default. Raising this to `debug` in a release build has no
    // effect — those call sites do not exist in the compiled binary.
    let filter = EnvFilter::try_from_env("KULOKO_PREP_LOG").unwrap_or_else(|_| EnvFilter::new("info"));

    let registry = tracing_subscriber::registry().with(filter);

    match appender {
        Ok(writer) => {
            registry
                .with(tracing_subscriber::fmt::layer().with_ansi(false).with_writer(writer))
                .init();
        }
        Err(_) => {
            // A log we cannot write is not a reason to refuse to run.
            registry.with(tracing_subscriber::fmt::layer()).init();
        }
    }

    tracing::info!(build = crate::BUILD_ID, "Kuloko Prep starting");
}

/// `%LOCALAPPDATA%\Kuloko\Prep\logs`. Also what the app's "open log folder"
/// affordance points at.
pub fn log_directory() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Kuloko")
        .join("Prep")
        .join("logs")
}

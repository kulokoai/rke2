//! A sidecar held across documents, and recycled before it can accumulate.
//!
//! ## Why this exists
//!
//! Phase 1 spawned one sidecar per document. That is the right containment
//! story — a parser handed malformed input can request an allocation so large
//! the global allocator ABORTS, and an abort is uncatchable in-process, so the
//! only robust answer is a child the OS can reclaim. But it pays the
//! interpreter import and the layout/table model load for every single file,
//! and that cost is not small. Measured on this workstation:
//!
//! ```text
//!   spawn + probe        :   0.3 s
//!   FIRST convert        :  13.4 s   (docling import + model load)
//!   warm converts (mean) :   3.2 s   (the actual parse)
//!   -> per-process overhead: 10.5 s, paid per file
//! ```
//!
//! On a folder of 22 real documents needing 287 s of genuine parsing, that was
//! 518 s of wall-clock — **more than half of it startup, paid over and over**.
//! The sidecar's own header has said so since it was written: "At one process
//! per file that is ~10 hours of pure startup on a 5,000-file batch."
//!
//! ## What is given up, and what is not
//!
//! Reuse weakens "one document, one process" — deliberately, and only this
//! far:
//!
//!   * **A runaway still kills only one worker.** The other workers and the
//!     app are untouched, because it is still a child process.
//!   * **At most the in-flight document is lost**, and lost here means falls
//!     back: the source goes to the appliance and the appliance parses it. No
//!     document is dropped because a worker died.
//!   * **Every worker is recycled after `RECYCLE_AFTER` documents**, so a slow
//!     leak or a wedged model cannot accumulate across a 5,000-file batch. The
//!     cost is one restart per N documents instead of one per document.
//!
//! A worker is also bound to a container while it is working through one, so
//! the container is opened once rather than per member — see `checkout`.

use std::path::{Path, PathBuf};

use anyhow::Result;

use super::process::{Sidecar, SidecarConfig};

/// Documents one sidecar handles before it is replaced.
///
/// A compromise, and the number is not precious. Low enough that a leak or a
/// wedged model cannot build up over a long batch; high enough that the 10.5 s
/// startup is amortised to well under a second per document. At 50 the
/// overhead is ~0.2 s per document rather than 10.5 s.
pub const RECYCLE_AFTER: usize = 50;

/// One parse worker: a sidecar, what it is bound to, and how much it has done.
pub struct Worker {
    config: SidecarConfig,
    sidecar: Option<Sidecar>,
    /// The container this sidecar has open, if any. A worker working through a
    /// container's members keeps it bound so the container is opened once.
    bound_to: Option<PathBuf>,
    handled: usize,
}

impl Worker {
    pub fn new(config: SidecarConfig) -> Self {
        Self {
            config,
            sidecar: None,
            bound_to: None,
            handled: 0,
        }
    }

    /// A worker that starts with an already-running (pre-warmed) sidecar, so
    /// its first document skips the docling import and model load.
    pub fn with_sidecar(config: SidecarConfig, sidecar: Sidecar) -> Self {
        Self {
            config,
            sidecar: Some(sidecar),
            bound_to: None,
            handled: 0,
        }
    }

    /// Borrow a sidecar ready to handle `container`.
    ///
    /// `container` is `Some` for a member of that container and `None` for an
    /// ordinary file. A sidecar is replaced when it has handled
    /// `RECYCLE_AFTER` documents, or when the container it holds open is not
    /// the one now wanted — a worker must not keep a mailbox locked while
    /// working on something else.
    pub async fn checkout(&mut self, container: Option<&Path>) -> Result<&mut Sidecar> {
        let wrong_container = match (&self.bound_to, container) {
            (Some(open), Some(wanted)) => open.as_path() != wanted,
            // Holding a container open while parsing a loose file would keep a
            // lock for no reason.
            (Some(_), None) => true,
            (None, _) => false,
        };

        if self.sidecar.is_some() && (self.handled >= RECYCLE_AFTER || wrong_container) {
            tracing::debug!(
                handled = self.handled,
                recycling_for_container = wrong_container,
                "recycling a parse worker"
            );
            self.retire().await;
        }

        if self.sidecar.is_none() {
            self.sidecar = Some(Sidecar::spawn(&self.config).await?);
            self.handled = 0;
            self.bound_to = None;
        }
        self.bound_to = container.map(|c| c.to_path_buf());
        self.handled += 1;
        Ok(self.sidecar.as_mut().expect("just spawned"))
    }

    /// Discard this worker's sidecar.
    ///
    /// Called when it has done its share, when a document killed it, and at
    /// the end of a batch. Shutting down releases any container the sidecar
    /// holds open — a PST left open keeps a lock on the user's mailbox and
    /// Outlook cannot reopen it until we let go.
    pub async fn retire(&mut self) {
        if let Some(sidecar) = self.sidecar.take() {
            sidecar.shutdown().await;
        }
        self.bound_to = None;
        self.handled = 0;
    }

    /// Throw away the sidecar without shutting it down cleanly.
    ///
    /// For when it is already gone — a broken pipe, a killed child. Asking a
    /// dead process to shut down politely just waits for a timeout.
    pub fn discard(&mut self) {
        self.sidecar = None;
        self.bound_to = None;
        self.handled = 0;
    }

    /// How many documents this sidecar has handled since it was spawned.
    pub fn handled(&self) -> usize {
        self.handled
    }

    /// The container currently held open, if any.
    pub fn bound_to(&self) -> Option<&Path> {
        self.bound_to.as_deref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> SidecarConfig {
        // Never spawned in these tests — they exercise the bookkeeping, which
        // is where the bugs would be. Spawning is covered end to end by
        // `tests/walking_skeleton.rs`.
        SidecarConfig {
            program: PathBuf::from("python.exe"),
            script: None,
            temp_dir: PathBuf::from("."),
            models_dir: PathBuf::from("."),
            docling_artifacts: None,
            vision_dir: None,
        }
    }

    #[test]
    fn a_fresh_worker_holds_nothing() {
        let worker = Worker::new(config());
        assert_eq!(worker.handled(), 0);
        assert!(worker.bound_to().is_none());
    }

    #[test]
    fn retiring_releases_the_container() {
        // A PST left open keeps a lock on the user's mailbox, so the binding
        // must not survive retirement.
        let mut worker = Worker::new(config());
        worker.bound_to = Some(PathBuf::from("mail.pst"));
        worker.handled = 7;
        worker.discard();
        assert!(worker.bound_to().is_none());
        assert_eq!(worker.handled(), 0);
    }

    /// The recycle threshold has to be a real compromise in both directions:
    /// 1 is the per-file spawning this replaces, and a huge number is a worker
    /// that accumulates across a 5,000-file batch.
    #[test]
    fn the_recycle_threshold_amortises_startup_without_being_unbounded() {
        assert!(RECYCLE_AFTER > 1, "recycling every document is what this replaces");
        assert!(RECYCLE_AFTER <= 200, "a worker must not live for a whole batch");

        // 10.5 s of measured startup, amortised, must be small next to the
        // ~3 s a real document takes to parse.
        let overhead_per_document = 10.5 / RECYCLE_AFTER as f64;
        assert!(
            overhead_per_document < 0.5,
            "startup still costs {overhead_per_document:.2}s per document"
        );
    }
}

//! The session — everything the appliance told us, held in memory only.
//!
//! Constraint 3 and G-7: no credential, session token, or classification
//! token is written to disk, the registry, or the Windows Credential Manager.
//! There is no "remember me". The `keyring` crate is deliberately absent from
//! Cargo.toml.
//!
//! This module is also where the "prepare now, send later" workflow is
//! consciously absent. Streaming memory-only means there is no gap between
//! processing and sending for anything to sit in, which is why the v1.1
//! requirement's preparation receipt (§5.4, §9.4) is not implemented: it
//! existed solely to detect tampering across that gap. See
//! `docs/ADR-001-streaming-memory-only.md`.
//!
//! The consequence, which the UI must state plainly: a crash or a sign-out
//! loses the queue. The queue is a list of paths, and it is deliberately not
//! persisted — on resume the user re-confirms their classification, because a
//! new session means freshly fetched permissions and reusing the old choice
//! would be the app making a security decision.

mod redacted;

pub use redacted::Redacted;

use crate::appliance::types::{Bootstrap, ExtractionProfile, HandshakeStatus};

/// A signed-in session. Dropped on sign-out, session expiry, any 401, and app
/// exit — at which point the cookie jar, the bootstrap payload and every
/// label the appliance disclosed go with it.
pub struct Session {
    pub bootstrap: Bootstrap,
    /// The handshake result. `Unsupported` disables Process and Send entirely.
    pub handshake: HandshakeStatus,
    pub handshake_message: String,
}

impl Session {
    /// Does the user hold the labelling capability (`documents.compartment`)
    /// and has the appliance offered at least one label?
    ///
    /// When false the UI renders NO label picker — not a disabled one. A
    /// disabled picker discloses that labels exist on this appliance, which
    /// is itself something a user without the capability should not learn.
    pub fn may_assign_labels(&self) -> bool {
        self.bootstrap
            .capabilities
            .iter()
            .any(|c| c == "documents.compartment")
            && !self.bootstrap.assignable_labels.is_empty()
    }

    /// May this app process documents at all?
    ///
    /// False when the appliance said `unsupported`. The app does not silently
    /// degrade to sending source-only in that case: a user who does not know
    /// their client is stale will not understand why everything got slow, and
    /// the appliance's whole reason for saying `unsupported` is that it wants
    /// the client updated.
    pub fn may_process(&self) -> bool {
        self.handshake != HandshakeStatus::Unsupported
    }

    pub fn extraction_profile(&self) -> &ExtractionProfile {
        &self.bootstrap.extraction_profile
    }

    /// Is this classification rank one the appliance said the user may assign?
    ///
    /// NOT a security check — the appliance re-validates every choice when it
    /// issues the classification token, and that is the decision that counts.
    /// This exists only to keep the UI from submitting something the user
    /// could not have picked, so they get a useful message instead of a
    /// refusal round-trip.
    pub fn offers_classification(&self, rank: i32) -> bool {
        self.bootstrap
            .assignable_classifications
            .iter()
            .any(|c| c.rank == rank)
    }

    /// Same caveat as above: a display-layer consistency check, not a
    /// permission. The appliance answers a label outside the user's scope
    /// with a 404 identical to one that does not exist, and that is the
    /// answer that matters. Contract v3 (WP-AC4a): every chosen key must be
    /// one the appliance offered this session.
    pub fn offers_labels<S: AsRef<str>>(&self, keys: &[S]) -> bool {
        keys.iter().all(|key| {
            self.bootstrap
                .assignable_labels
                .iter()
                .any(|c| c.key.expose() == key.as_ref())
        })
    }
}

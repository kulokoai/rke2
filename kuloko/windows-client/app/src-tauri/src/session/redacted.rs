//! `Redacted<T>` — a value that cannot be logged by accident.
//!
//! Two kinds of thing in this app must never reach a log file, a filename, a
//! crash dump, or the shipped binary's string table:
//!
//!   * **Session and classification tokens.** Constraint 3: credentials live
//!     in memory only.
//!   * **Compartment keys and labels.** SR-4 / rule D4: a compartment's *name*
//!     is itself classified. If the appliance did not supply it this session,
//!     it does not exist; and even when it did, writing it anywhere durable
//!     discloses the existence of an operation to whoever reads the log.
//!
//! `tracing`'s `release_max_level_info` (see Cargo.toml) compiles out every
//! `debug!` and `trace!`, which handles the careless-debugging case. It does
//! NOT help with an `info!`, `warn!` or `error!` — and the error paths are
//! exactly where someone reaches for "just include the value so we can see
//! what went wrong".
//!
//! So the defence is structural rather than procedural. A `Redacted<String>`
//! has no `Display`, and its `Debug` prints `<redacted>`. Both `tracing`'s
//! field capture (`%value` needs Display, `?value` needs Debug) and
//! `format!("{value}")` therefore either refuse to compile or print nothing
//! useful. Getting the real value out requires calling `.expose()`, which is
//! greppable, and which every reviewer is told to look at.
//!
//! The type also zeroizes on drop, so a token does not linger in a freed page
//! that might reach a crash dump.

use std::fmt;

use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

/// A value that must not be logged, serialised into a filename, or displayed
/// anywhere but the specific UI element that needs it.
///
/// Deliberately implements neither `Display` nor a useful `Debug`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Redacted<T: Zeroize>(T);

impl<T: Zeroize> Redacted<T> {
    pub fn new(value: T) -> Self {
        Self(value)
    }

    /// Get at the real value.
    ///
    /// Named to be conspicuous in review and easy to grep. Call it at the
    /// point of use — an HTTP header, a request body, the one UI field that
    /// renders it — and never bind the result to a long-lived variable.
    pub fn expose(&self) -> &T {
        &self.0
    }
}

/// Prints `<redacted>`. This is what makes `tracing`'s `?field` capture and
/// `{:?}` formatting safe: the compartment key is simply not in the output.
impl<T: Zeroize> fmt::Debug for Redacted<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("<redacted>")
    }
}

impl<T: Zeroize> Drop for Redacted<T> {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl<T: Zeroize> From<T> for Redacted<T> {
    fn from(value: T) -> Self {
        Self::new(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_never_reveals_the_value() {
        let secret = Redacted::new("op-northfield".to_string());
        assert_eq!(format!("{secret:?}"), "<redacted>");
        assert!(!format!("{secret:?}").contains("northfield"));
    }

    #[test]
    fn debug_of_a_containing_struct_is_also_safe() {
        // The realistic leak: someone derives Debug on a request struct and
        // logs the whole thing on an error path.
        #[derive(Debug)]
        #[allow(dead_code)] // constructed only to exercise the derived Debug
        struct TokenRequest {
            filename: String,
            compartment_key: Option<Redacted<String>>,
        }
        let request = TokenRequest {
            filename: "warrant.pdf".into(),
            compartment_key: Some(Redacted::new("op-selkirk".to_string())),
        };
        let rendered = format!("{request:?}");
        assert!(rendered.contains("warrant.pdf"));
        assert!(!rendered.contains("selkirk"));
    }

    #[test]
    fn expose_returns_the_real_value() {
        let secret = Redacted::new("op-quarry".to_string());
        assert_eq!(secret.expose(), "op-quarry");
    }

    #[test]
    fn serialises_transparently_for_the_wire() {
        // It must still go TO the appliance — that is the whole point of
        // having it. Only logging and display are blocked.
        let secret = Redacted::new("op-quarry".to_string());
        assert_eq!(serde_json::to_string(&secret).unwrap(), "\"op-quarry\"");
    }
}

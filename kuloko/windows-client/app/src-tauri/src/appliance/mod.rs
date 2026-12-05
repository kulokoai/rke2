//! The appliance — the only network peer this application has.
//!
//! `client` owns the single HTTP client in the tree; `types` is the contract.
//! Nothing outside `client` may construct a `reqwest::Client`, and
//! `scripts/check-no-egress.mjs` fails the build if anything tries.

pub mod client;
pub mod types;

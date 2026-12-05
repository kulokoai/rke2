//! The Docling sidecar boundary.
//!
//! Deliberately narrow and deliberately stable. Phase 1 invokes a virtual
//! environment's Python directly; Phase 2 swaps it for a packaged single
//! executable bundled into the installer. Nothing above this module knows or
//! cares which — the only thing that changes is `SidecarConfig::program` and
//! whether `script` is `Some`.

pub mod process;
pub mod worker;
pub mod temp;

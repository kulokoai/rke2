//! Kuloko Prep — the application root.
//!
//! CONFIDENTIAL. The mechanism is the subject of a patent application in
//! preparation. Not for external distribution.
//!
//! # What this app is
//!
//! The appliance's document-extraction stage is processor-bound and shared by
//! every user, so it queues badly under load. This app moves that ONE step
//! onto the user's workstation. It moves nothing else.
//!
//! # The governing rule
//!
//! **The appliance is the only place any security decision is made.**
//!
//! This app never decides who the user is, what they may classify, what
//! compartments exist, or whether its own output is trustworthy. It asks the
//! appliance, displays the answer, does the processor work, and hands the
//! result back for the appliance to verify.
//!
//! If anything in this codebase appears to conflict with that rule, the rule
//! wins and the code is wrong.
//!
//! # Where the hard constraints live
//!
//! | Constraint | Enforced in |
//! |---|---|
//! | Docling only, no other parser | `Cargo.toml` (no parser crates), `sidecar/` |
//! | Parse only — no chunking, embedding, classification logic | `pipeline/` |
//! | Nothing persisted that shouldn't be | `session/` (no `keyring` dep) |
//! | No egress, ever | `appliance/client.rs`, CSP, `scripts/check-no-egress.mjs` |
//! | No document content on disk | `pipeline/`, `sidecar/temp.rs`, the sidecar itself |
//! | Fallback is never failure | `appliance::types::Outcome::is_success` |
//! | Compartment names are classified | `session::Redacted` |

pub mod api_proxy;
pub mod appliance;
pub mod commands;
pub mod efficiency;
pub mod log;
pub mod originals;
pub mod photo_drop;
pub mod pipeline;
pub mod runtime;
pub mod session;
pub mod sidecar;

pub mod state;

/// Build identity reported in the version handshake and recorded in every
/// package manifest, so the appliance's audit trail can name the client that
/// produced an extraction.
pub const BUILD_ID: &str = env!("CARGO_PKG_VERSION");

pub fn run() {
    log::init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state::AppState::new())
        .manage(photo_drop::DroppedPaths::default())
        // WP-OR1: files picked with their real paths, and originals opened
        // from where the appliance recorded them (originals.rs).
        .manage(originals::PickedFiles::default())
        .manage(originals::OpenedOriginals::default())
        .manage(runtime::SharedStatus::new(std::sync::Mutex::new(runtime::Status::Idle)))
        // WP-RT1: match the workstation runtime to the appliance, once per
        // start, in the background. Prep's "Send directly" works throughout.
        .setup(|app| {
            commands::start_runtime_update(app.handle().clone());
            Ok(())
        })
        // A file dropped on the window: remembered here, from the window's own
        // event, so the search screen can ask for the photo without ever
        // handing a path over IPC (photo_drop.rs).
        .on_window_event(|window, event| {
            use tauri::Manager as _;
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if let Some(state) = window.try_state::<photo_drop::DroppedPaths>() {
                    photo_drop::remember(&state, paths);
                }
            }
        })
        // Large request bodies the page streams through api_fetch.
        .manage(api_proxy::Uploads::default())
        // The ported web UI's chokepoint. `None` when no appliance is
        // configured (Prep-only development against the mock).
        .manage(api_proxy::configured_appliance_url().and_then(|url| {
            match api_proxy::ApiProxy::new(&url, api_proxy::configured_ca().as_deref()) {
                Ok(p) => Some(std::sync::Arc::new(p)),
                Err(e) => {
                    tracing::error!(error = %e, "appliance address rejected");
                    None
                }
            }
        }))
        .invoke_handler(tauri::generate_handler![
            commands::sign_in,
            commands::sign_out,
            commands::session_snapshot,
            commands::inspect_files,
            commands::expand_container,
            commands::process_and_send,
            commands::prep_attach,
            commands::prep_detach,
            commands::prep_runtime_status,
            commands::check_runtime_update,
            commands::appliance_installer,
            commands::install_update,
            commands::restart_app,
            commands::prep_compute,
            commands::stop_documents,
            photo_drop::dropped_photo,
            originals::pick_originals,
            originals::picked_original,
            originals::open_original,
            originals::opened_original_bytes,
            api_proxy::api_fetch,
            api_proxy::api_upload_open,
            api_proxy::api_upload_chunk,
            api_proxy::api_download,
            api_proxy::appliance_configured,
            api_proxy::appliance_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kuloko Prep");
}

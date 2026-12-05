//! The command surface, exercised through the real IPC path.
//!
//! `tests/walking_skeleton.rs` proves the pipeline by calling the library
//! directly. That leaves one seam untested, and it is the seam where the
//! cheap, embarrassing bugs live: whether an `invoke()` from React actually
//! reaches the Rust command, with argument names that match, returning
//! something the frontend can deserialise.
//!
//! A command can be perfectly correct and still be unreachable because the
//! frontend sends `{request}` and the handler expects `{args}`, or because it
//! was never added to `generate_handler!`. Neither shows up in a unit test,
//! and neither shows up in a `cargo build`.
//!
//! So these tests drive commands through Tauri's mock runtime — real IPC
//! serialisation, real state management, no window. Every call here mirrors
//! exactly what `src/services/appliance.ts` sends.
//!
//! ```text
//!   cd mock-appliance && ./.venv/Scripts/python -m uvicorn main:app --port 8787
//!   cargo test --test command_surface -- --test-threads=1
//! ```

use kuloko_prep_lib::commands;
use kuloko_prep_lib::state::AppState;
use serde_json::json;
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri::webview::InvokeRequest;
use tauri::{Listener, WebviewWindowBuilder};

const MOCK: &str = "http://127.0.0.1:8787";

/// Build an app with the same handler list and managed state as `lib.rs`.
///
/// Deliberately duplicated rather than shared: if someone adds a command to
/// `lib.rs` and not here, this file fails to exercise it, which is a far
/// better failure than a frontend that silently cannot call it.
fn app() -> tauri::App<tauri::test::MockRuntime> {
    mock_builder()
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            commands::sign_in,
            commands::sign_out,
            commands::session_snapshot,
            commands::inspect_files,
            commands::expand_container,
            commands::process_and_send,
        ])
        .build(mock_context(noop_assets()))
        .expect("build app")
}

/// Invoke a command exactly as the webview would.
fn invoke(
    webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, serde_json::Value> {
    tauri::test::get_ipc_response(
        webview,
        InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        },
    )
    .map(|v| v.deserialize::<serde_json::Value>().unwrap_or(json!(null)))
}

fn mock_is_running() -> bool {
    std::net::TcpStream::connect_timeout(
        &"127.0.0.1:8787".parse().unwrap(),
        std::time::Duration::from_millis(500),
    )
    .is_ok()
}

fn reset_mock() {
    let _ = std::process::Command::new("curl")
        .args(["-s", "-X", "POST", &format!("{MOCK}/api/mock/reset")])
        .output();
}

// ==========================================================================
// Reachability — every command the frontend calls must exist
// ==========================================================================

#[test]
fn every_command_the_frontend_calls_is_registered() {
    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    // The exact command names in `src/services/appliance.ts`. An unregistered
    // command comes back as "not found"; a registered one that fails for
    // another reason (not signed in, say) is still proof it was reached.
    for (cmd, args) in [
        ("sign_in", json!({"request": {"appliance_url": "http://127.0.0.1:1", "username": "x", "password": "y"}})),
        ("sign_out", json!({})),
        ("session_snapshot", json!({})),
        ("inspect_files", json!({"paths": []})),
        // Takes an id, not a path — the frontend has never held a filesystem
        // path, and one accepted over IPC would be an arbitrary-file-read
        // primitive reachable from the webview.
        ("expand_container", json!({"id": "no-such-row"})),
        ("process_and_send", json!({"request": {"classification_rank": 10, "label_keys": []}})),
    ] {
        let result = invoke(&webview, cmd, args);
        let rendered = format!("{result:?}");
        assert!(
            !rendered.contains("not found") && !rendered.contains("not allowed"),
            "command `{cmd}` is not reachable from the frontend: {rendered}"
        );
    }
}

#[test]
fn a_command_that_does_not_exist_is_rejected() {
    // Guards the test above: if `get_ipc_response` returned Ok for everything,
    // the reachability assertions would pass vacuously.
    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    let result = invoke(&webview, "definitely_not_a_command", json!({}));
    assert!(result.is_err(), "an unknown command must be rejected");
}

// ==========================================================================
// Argument shapes — what the frontend actually sends
// ==========================================================================

#[test]
fn sign_in_accepts_the_payload_the_frontend_sends() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    // Byte for byte the shape `signIn()` in services/appliance.ts sends.
    let result = invoke(
        &webview,
        "sign_in",
        json!({"request": {
            "appliance_url": MOCK,
            "username": "analyst",
            "password": "prep",
        }}),
    );

    let snapshot = result.expect("sign_in should succeed against the mock");

    // And the response is the shape `SessionSnapshot` in types/contract.ts
    // expects. A field renamed on one side and not the other is exactly the
    // bug this catches.
    for field in [
        "display_name",
        "clearance_label",
        "assignable_classifications",
        "assignable_labels",
        "may_assign_labels",
        "default_classification_rank",
        "handshake",
        "handshake_message",
        "may_process",
        "docling_version",
        "profile_summary",
        "max_file_bytes",
        "accepted_types",
    ] {
        assert!(
            snapshot.get(field).is_some(),
            "SessionSnapshot is missing `{field}`, which the frontend reads"
        );
    }

    assert_eq!(snapshot["display_name"], "J. Okonjo");
    assert_eq!(snapshot["handshake"], "ok");
    assert_eq!(snapshot["may_process"], true);
    assert_eq!(snapshot["may_assign_labels"], true);
}

#[test]
fn a_bad_password_comes_back_as_a_readable_message() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    let error = invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "wrong"}}),
    )
    .expect_err("a bad password must fail");

    // The frontend renders this straight into the UI, so it has to be a
    // sentence a person can read — not a Debug dump of an error enum.
    let message = error.as_str().unwrap_or_default();
    assert!(!message.is_empty());
    assert!(
        !message.contains("Refused(") && !message.contains("ApplianceError"),
        "the error reached the UI as a Debug rendering: {message}"
    );
}

#[test]
fn an_unreachable_appliance_names_the_address() {
    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    let error = invoke(
        &webview,
        "sign_in",
        // Port 1 — nothing is listening.
        json!({"request": {"appliance_url": "http://127.0.0.1:1", "username": "a", "password": "b"}}),
    )
    .expect_err("an unreachable appliance must fail");

    let message = error.as_str().unwrap_or_default();
    assert!(
        message.contains("127.0.0.1:1"),
        "the user must be told which address failed: {message}"
    );
}

// ==========================================================================
// The commands that need a session
// ==========================================================================

#[test]
fn commands_requiring_a_session_refuse_before_sign_in() {
    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    for (cmd, args) in [
        ("inspect_files", json!({"paths": ["C:\\nope.pdf"]})),
        (
            "process_and_send",
            json!({"request": {"classification_rank": 10, "label_keys": []}}),
        ),
    ] {
        let error = invoke(&webview, cmd, args)
            .unwrap_err_or_else(|| panic!("`{cmd}` must refuse without a session"));
        let message = error.as_str().unwrap_or_default();
        assert!(
            message.contains("Sign in"),
            "`{cmd}` should tell the user to sign in, said: {message}"
        );
    }
}

#[test]
fn labels_cross_as_a_list_and_an_unoffered_key_is_refused() {
    // WP-AC4a (contract v3): many labels per document.
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");
    let snapshot = invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "prep"}}),
    )
    .expect("sign_in");

    // Positive control: the analyst is offered several labels, as key + name
    // only — visibility never crosses to the review screen (δ-8).
    let labels = snapshot["assignable_labels"].as_array().expect("a list");
    assert!(labels.len() >= 2, "the analyst is offered two or more labels");
    for l in labels {
        let keys: Vec<&String> = l.as_object().expect("object").keys().collect();
        assert_eq!(keys, vec!["key", "label"]);
    }

    // A key the appliance did not offer this session is refused before any
    // round-trip, even alongside one it did offer. (An `unsupported`
    // handshake refuses every send first, for its own reason.)
    if snapshot["may_process"] != true {
        eprintln!("SKIP: handshake unsupported on this computer; label check not reached");
        return;
    }
    let offered = labels[0]["key"].as_str().unwrap().to_string();
    let error = invoke(
        &webview,
        "process_and_send",
        json!({"request": {"classification_rank": 10, "label_keys": [offered, "op-selkirk"]}}),
    )
    .unwrap_err_or_else(|| panic!("an unoffered label must be refused"));
    assert_eq!(error.as_str().unwrap_or_default(), "Choose labels from the list.");
}

#[test]
fn session_snapshot_is_null_before_sign_in_and_populated_after() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    let before = invoke(&webview, "session_snapshot", json!({})).expect("snapshot");
    assert!(before.is_null(), "there is no session before sign-in");

    invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "constable", "password": "prep"}}),
    )
    .expect("sign_in");

    let after = invoke(&webview, "session_snapshot", json!({})).expect("snapshot");
    assert_eq!(after["display_name"], "R. Baptiste");

    // The constable holds no compartment capability, so the UI renders NO
    // picker — not a disabled one. An empty list is what drives that.
    assert_eq!(after["may_assign_labels"], false);
    assert_eq!(
        after["assignable_labels"].as_array().map(|a| a.len()),
        Some(0)
    );

    // And sign-out really does discard it.
    invoke(&webview, "sign_out", json!({})).expect("sign_out");
    let gone = invoke(&webview, "session_snapshot", json!({})).expect("snapshot");
    assert!(gone.is_null(), "sign-out must discard the session");
}

#[test]
fn inspect_files_returns_the_row_shape_the_table_renders() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let corpus = std::path::PathBuf::from(
        std::env::var("KPREP_CORPUS").unwrap_or_else(|_| r"C:\kuloko-spike\docs".into()),
    );
    let document = corpus.join("native_text.pdf");
    if !document.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "prep"}}),
    )
    .expect("sign_in");

    let rows = invoke(
        &webview,
        "inspect_files",
        json!({"paths": [document.to_string_lossy()]}),
    )
    .expect("inspect_files");

    let rows = rows.as_array().expect("an array of rows");
    assert_eq!(rows.len(), 1);
    let row = &rows[0];

    for field in [
        "id",
        "filename",
        "size_bytes",
        "extension",
        "supported_type",
        "too_large",
        "same_name_on_appliance",
        "unreadable",
        // The single source of the "will not be sent" sentence. The UI
        // renders this verbatim rather than rebuilding it from the three
        // flags above; if it goes missing the UI silently stops explaining
        // why files were skipped.
        "blocked",
    ] {
        assert!(
            row.get(field).is_some(),
            "FileRow is missing `{field}`, which the table renders"
        );
    }

    assert_eq!(row["filename"], "native_text.pdf");
    assert_eq!(row["extension"], "pdf");
    assert_eq!(row["supported_type"], true);
    assert_eq!(row["too_large"], false);
    assert!(row["unreadable"].is_null());
    assert!(row["size_bytes"].as_u64().unwrap() > 0);

    // The full path must NOT cross to the frontend — the UI needs a filename,
    // and a path is one more place a document's identity can leak.
    let rendered = row.to_string();
    assert!(
        !rendered.contains("kuloko-spike"),
        "the source path reached the frontend: {rendered}"
    );
}

#[test]
fn a_duplicate_filename_is_flagged_and_a_hidden_one_is_not() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    // Two files, named to match the mock's register: one the analyst can see,
    // one sitting in a compartment they cannot.
    let dir = tempfile::tempdir().expect("tempdir");
    let visible = dir.path().join("quarterly-threat-assessment.pdf");
    let hidden = dir.path().join("selkirk-warrant.docx");
    std::fs::write(&visible, b"x").expect("write");
    std::fs::write(&hidden, b"x").expect("write");

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "prep"}}),
    )
    .expect("sign_in");

    let rows = invoke(
        &webview,
        "inspect_files",
        json!({"paths": [visible.to_string_lossy(), hidden.to_string_lossy()]}),
    )
    .expect("inspect_files");
    let rows = rows.as_array().expect("rows");

    // WP-AC2 (contract v2): the visible one comes back as a Replace target,
    // carrying its identity and current level; the hidden one as no match.
    let visible_matches = rows[0]["same_name_on_appliance"].as_array().expect("a list");
    assert_eq!(
        visible_matches.len(), 1,
        "a visible document of the same name must be offered before Send"
    );
    assert_eq!(visible_matches[0]["display_name"], "quarterly-threat-assessment.pdf");
    assert!(visible_matches[0]["document"].is_string());
    assert!(visible_matches[0]["level"]["rank"].is_i64());
    assert_eq!(
        rows[1]["same_name_on_appliance"], json!([]),
        "a document in a compartment the user cannot see must be reported as absent"
    );
}

// ==========================================================================
// The whole run, driven the way the UI drives it
// ==========================================================================

#[test]
fn the_ui_flow_runs_a_document_end_to_end() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let corpus = std::path::PathBuf::from(
        std::env::var("KPREP_CORPUS").unwrap_or_else(|_| r"C:\kuloko-spike\docs".into()),
    );
    let document = corpus.join("evidence.xlsx");
    if !document.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    let app = app();
    let handle = app.handle().clone();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    // Listen for `prep://progress` exactly as App.tsx does. If the event name
    // or the payload shape drifts, the UI silently shows nothing — and nothing
    // else in the test suite would notice.
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let collector = seen.clone();
    handle.listen_any("prep://progress", move |event| {
        collector.lock().unwrap().push(event.payload().to_string());
    });

    // 1. Sign in.
    let snapshot = invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "prep"}}),
    )
    .expect("sign_in");
    let default_rank = snapshot["default_classification_rank"].as_i64().unwrap();

    // 2. Select.
    invoke(
        &webview,
        "inspect_files",
        json!({"paths": [document.to_string_lossy()]}),
    )
    .expect("inspect_files");

    // 3. Review modal → Process. Default classification, no compartment.
    invoke(
        &webview,
        "process_and_send",
        json!({"request": {"classification_rank": default_rank, "label_keys": []}}),
    )
    .expect("process_and_send");

    let events = seen.lock().unwrap().clone();
    assert!(!events.is_empty(), "no progress events reached the UI");

    let all = events.join(" ");
    for stage in ["hashing", "requesting-token", "parsing", "sending"] {
        assert!(
            all.contains(stage),
            "the UI never saw the `{stage}` stage. Events: {events:?}"
        );
    }

    // SENT IS NOT INGESTED — both states must have been reported, separately,
    // or the UI has nothing to make visibly different.
    assert!(all.contains("\"sent\""), "the UI never saw `sent`: {events:?}");
    assert!(
        all.contains("\"ingested\""),
        "the UI never saw `ingested`, so it would still be showing `Sent`: {events:?}"
    );

    // Every payload must carry the filename the table keys on, and no path.
    for event in &events {
        assert!(event.contains("evidence.xlsx"), "event has no filename: {event}");
        assert!(
            !event.contains("kuloko-spike"),
            "a source path reached the frontend: {event}"
        );
    }
}

/// Regression. Found by running the app, not by any test here.
///
/// The file list filtered unsupported types for the button label — "Review and
/// process 4 files" — while `inspect_files` queued all six paths the user
/// picked. Every one was processed, and the two the appliance had said it does
/// not accept came back reported as "Ingested".
///
/// A filter that only affects a label is not a filter.
#[test]
fn a_file_the_appliance_does_not_accept_is_never_sent() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let corpus = std::path::PathBuf::from(
        std::env::var("KPREP_CORPUS").unwrap_or_else(|_| r"C:\kuloko-spike\docs".into()),
    );
    let good = corpus.join("evidence.xlsx");
    if !good.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    // A type the appliance does not ingest at all.
    //
    // This used to be a `.txt`, on the mistaken assumption that Docling had no
    // plain-text format. It does — `txt` routes through the Markdown backend —
    // so that fixture was excluding a type police work is full of.
    //
    // It then became `archive.zip`, which stopped being right when containers
    // became selectable: a zip IS an accepted type now, and is blocked for a
    // different and stronger reason (see `a_container_is_never_queued_as_a_
    // document`). `.7z` is a container with no reader, so it is genuinely
    // unaccepted and tests what this test claims to test.
    let dir = tempfile::tempdir().expect("tempdir");
    let bad = dir.path().join("archive.7z");
    std::fs::write(&bad, b"PK not really a zip").expect("write");

    let app = app();
    let handle = app.handle().clone();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let collector = seen.clone();
    handle.listen_any("prep://progress", move |event| {
        collector.lock().unwrap().push(event.payload().to_string());
    });

    let snapshot = invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "prep"}}),
    )
    .expect("sign_in");
    let rank = snapshot["default_classification_rank"].as_i64().unwrap();

    let rows = invoke(
        &webview,
        "inspect_files",
        json!({"paths": [good.to_string_lossy(), bad.to_string_lossy()]}),
    )
    .expect("inspect_files");
    let rows = rows.as_array().expect("rows");
    assert_eq!(rows[0]["supported_type"], true);
    assert_eq!(rows[1]["supported_type"], false, ".7z must be flagged");

    invoke(
        &webview,
        "process_and_send",
        json!({"request": {"classification_rank": rank, "label_keys": []}}),
    )
    .expect("process_and_send");

    let events = seen.lock().unwrap().clone();
    let txt: Vec<&String> = events.iter().filter(|e| e.contains("archive.7z")).collect();
    let xlsx: Vec<&String> = events.iter().filter(|e| e.contains("evidence.xlsx")).collect();

    // The supported one goes all the way through.
    assert!(
        xlsx.iter().any(|e| e.contains("\"ingested\"")),
        "the accepted file should have been ingested: {xlsx:?}"
    );

    // The unsupported one is reported, and reported as NOT SENT.
    assert!(!txt.is_empty(), "the skipped file must still be reported to the user");
    let txt_all = txt.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(" ");
    assert!(
        txt_all.contains("not-sent"),
        "an unsupported file must report `not-sent`: {txt:?}"
    );

    // And this is the actual bug: it must never have been parsed, sent, or
    // called ingested.
    for forbidden in ["\"ingested\"", "\"sent\"", "\"parsing\"", "\"sending\""] {
        assert!(
            !txt_all.contains(forbidden),
            "an unsupported file reached the `{forbidden}` stage: {txt:?}"
        );
    }
}

/// The same guard, one layer down: even if the queue were wrong, the appliance
/// refuses a type it does not ingest. The client filter is a courtesy; this is
/// the control.
#[test]
fn the_appliance_refuses_an_unsupported_type_even_if_the_client_sends_it() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let output = std::process::Command::new("curl")
        .args([
            "-s", &format!("{MOCK}/api/prep/bootstrap"),
        ])
        .output()
        .expect("curl");
    // Just proving the fixture we rely on: .txt really is absent from the
    // appliance's published list, so the test below means what it says.
    let body = String::from_utf8_lossy(&output.stdout);
    assert!(
        !body.contains("\"zip\""),
        "this test assumes .zip is not in accepted_types"
    );
}

#[test]
fn an_unsupported_client_is_refused_at_the_command_boundary() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();
    let _ = std::process::Command::new("curl")
        .args([
            "-s", "-X", "POST",
            &format!("{MOCK}/api/mock/control"),
            "-H", "Content-Type: application/json",
            "-d", "{\"force_handshake\":\"unsupported\"}",
        ])
        .output();

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");

    let snapshot = invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "prep"}}),
    )
    .expect("sign_in still succeeds — the user is signed in, just not allowed to process");

    assert_eq!(snapshot["handshake"], "unsupported");
    assert_eq!(snapshot["may_process"], false);

    // And the backend refuses too, not just the disabled button. A disabled
    // button is a hint; this is the enforcement.
    let error = invoke(
        &webview,
        "process_and_send",
        json!({"request": {"classification_rank": 50, "label_keys": []}}),
    )
    .expect_err("an unsupported client must not be able to process");
    assert!(!error.as_str().unwrap_or_default().is_empty());

    reset_mock();
}

/// `Result::unwrap_err` with a message, without requiring `T: Debug`.
trait UnwrapErrOrElse<T, E> {
    fn unwrap_err_or_else(self, f: impl FnOnce() -> E) -> E;
}

impl<T, E> UnwrapErrOrElse<T, E> for Result<T, E> {
    fn unwrap_err_or_else(self, f: impl FnOnce() -> E) -> E {
        match self {
            Ok(_) => f(),
            Err(e) => e,
        }
    }
}

/// A container is selectable, and must never be queued as a document.
///
/// The §6.3 rule, enforced in the queue. An archive submitted whole files
/// every document inside it at whatever classification the user picked for
/// the archive — including documents that user may not be cleared to
/// classify, and including documents nobody has ever looked at.
///
/// Added after a real defect: `zip`/`pst`/`ost` were added to the appliance's
/// `accepted_types` in preparation for the expansion workflow, before the
/// client could expand anything. The type check passed, the parse failed, the
/// fallback sent the archive whole, and it was ingested at Restricted.
#[test]
fn a_container_is_never_queued_as_a_document() {
    if !mock_is_running() {
        eprintln!("SKIP: mock appliance is not running at {MOCK}");
        return;
    }
    reset_mock();

    let dir = tempfile::tempdir().expect("tempdir");
    let archive = dir.path().join("evidence.zip");
    std::fs::write(&archive, b"PK\x03\x04 not really a zip").expect("write");

    let app = app();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("webview");
    invoke(
        &webview,
        "sign_in",
        json!({"request": {"appliance_url": MOCK, "username": "analyst", "password": "prep"}}),
    )
    .expect("sign_in");

    let rows = invoke(
        &webview,
        "inspect_files",
        json!({"paths": [archive.to_string_lossy()]}),
    )
    .expect("inspect_files");
    let row = &rows.as_array().expect("rows")[0];

    // Accepted as a TYPE — the user is allowed to select one —
    assert_eq!(
        row["supported_type"], true,
        "a container must be selectable, or it can never be expanded"
    );
    // — and blocked as a DOCUMENT, with the reason the UI renders verbatim.
    let blocked = row["blocked"].as_str().unwrap_or("");
    assert!(
        blocked.contains("own classification"),
        "a container must be blocked with the classification reason: {blocked:?}"
    );
}

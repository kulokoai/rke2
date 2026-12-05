//! The walking skeleton: one document, end to end, through every stage.
//!
//! This is Phase 1's acceptance test. It drives the real `ApplianceClient`
//! against the real mock appliance and the real Docling sidecar — no fakes on
//! either side of the boundary — and asserts the behaviour the product is
//! judged on:
//!
//!   sign in → bootstrap → version handshake → token → parse → submit →
//!   outcome → poll until ingested
//!
//! Plus the paths that are easy to get wrong and easy to never test:
//! fallback, rejection, a failed local parse, and the no-oracle rule.
//!
//! ## Running it
//!
//! ```text
//!   cd mock-appliance && ./.venv/Scripts/python -m uvicorn main:app --port 8787
//!   cd app && cargo test --test walking_skeleton -- --test-threads=1
//! ```
//!
//! Skips itself (rather than failing) when the mock is not running, so
//! `cargo test` stays useful without it. `--test-threads=1` because these
//! tests share the mock's global control state.

use std::path::{Path, PathBuf};

use kuloko_prep_lib::appliance::client::{ApplianceClient, ApplianceError};
use kuloko_prep_lib::appliance::types::*;
use kuloko_prep_lib::pipeline::{self, hash, Assignment};
use kuloko_prep_lib::session::{Redacted, Session};
use kuloko_prep_lib::sidecar::process::{Sidecar, SidecarConfig};
use kuloko_prep_lib::sidecar::temp::PrivateTempDir;

const MOCK: &str = "http://127.0.0.1:8787";
const BUILD_ID: &str = "0.1.0";

fn corpus() -> PathBuf {
    PathBuf::from(std::env::var("KPREP_CORPUS").unwrap_or_else(|_| r"C:\kuloko-spike\docs".into()))
}

fn sidecar_python() -> PathBuf {
    PathBuf::from(
        std::env::var("KPREP_PYTHON").unwrap_or_else(|_| r"C:\kuloko-spike\venv\Scripts\python.exe".into()),
    )
}

fn sidecar_script() -> PathBuf {
    PathBuf::from(
        std::env::var("KPREP_SIDECAR")
            .unwrap_or_else(|_| r"C:\Projects\Kuloko\sidecar\kuloko_prep_sidecar.py".into()),
    )
}

/// Where the installer pre-seeds Whisper checkpoints.
///
/// A run without them is still a valid run: the sidecar refuses the ASR
/// profile rather than downloading, and that refusal is the behaviour worth
/// asserting. `whisper.load_model` has no `local_files_only` on the
/// non-distil path, so a missing checkpoint would otherwise reach
/// openaipublic.azureedge.net — which the HF offline flags do not cover.
fn models_dir() -> PathBuf {
    PathBuf::from(
        std::env::var("KULOKO_PREP_MODELS")
            .unwrap_or_else(|_| r"C:\kuloko-spike\models\whisper".into()),
    )
}

/// An ordinary selected file, as `pipeline::Source`.
///
/// The other variant is a container member, which these tests do not exercise
/// — `tests/containers.rs` does, and the sidecar suite proves the two produce
/// byte-identical extractions.
fn src(path: &Path) -> pipeline::Source {
    pipeline::Source::File { path: path.to_path_buf() }
}

/// Sign in to the mock, or skip the test if it is not running.
async fn signed_in(username: &str) -> Option<ApplianceClient> {
    let client = ApplianceClient::new(MOCK, None).expect("client");
    match client.login(username, &Redacted::new("prep".to_string())).await {
        Ok(()) => Some(client),
        Err(ApplianceError::Unreachable { .. }) => {
            eprintln!("SKIP: mock appliance is not running at {MOCK}");
            None
        }
        Err(e) => panic!("unexpected login failure: {e}"),
    }
}

async fn reset() {
    let _ = reqwest::Client::new()
        .post(format!("{MOCK}/api/mock/reset"))
        .send()
        .await;
}

async fn control(body: serde_json::Value) {
    reqwest::Client::new()
        .post(format!("{MOCK}/api/mock/control"))
        .json(&body)
        .send()
        .await
        .expect("mock control");
}

/// Build a `Session` the way `commands::sign_in` does: bootstrap, then probe
/// the real sidecar, then hand the appliance the facts for its verdict.
async fn establish_session(client: &ApplianceClient) -> (Session, PrivateTempDir, SidecarConfig) {
    let bootstrap = client.bootstrap().await.expect("bootstrap");

    let temp = PrivateTempDir::create().expect("temp dir");
    let config = SidecarConfig {
        program: sidecar_python(),
        script: Some(sidecar_script()),
        temp_dir: temp.path().to_path_buf(),
        models_dir: models_dir(),
        docling_artifacts: None,
        vision_dir: None,
    };

    let mut sidecar = Sidecar::spawn(&config).await.expect("spawn sidecar");
    let probe = sidecar
        .probe(&bootstrap.extraction_profile.options)
        .await
        .expect("probe");
    sidecar.shutdown().await;

    // The client and the appliance must independently compute the same hash
    // from the same options. If this ever diverges, the handshake fails for a
    // reason nobody can diagnose from either side.
    assert_eq!(
        probe.profile_hash, bootstrap.extraction_profile.profile_hash,
        "client and appliance disagree on the extraction profile hash"
    );

    let handshake = client
        .handshake(&HandshakeRequest {
            build_id: BUILD_ID.into(),
            docling_version: probe.docling_version.clone(),
            profile_hash: probe.profile_hash.clone(),
        })
        .await
        .expect("handshake");

    let session = Session {
        bootstrap,
        handshake: handshake.status,
        handshake_message: handshake.message,
    };
    (session, temp, config)
}

// ==========================================================================
// The skeleton
// ==========================================================================

#[tokio::test]
async fn one_document_end_to_end() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let (session, _temp, config) = establish_session(&client).await;

    assert_eq!(session.handshake, HandshakeStatus::Ok);
    assert!(session.may_process());
    assert!(session.may_assign_labels(), "the analyst holds the capability");

    let document = corpus().join("native_text.pdf");
    if !document.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    let assignment = Assignment {
        classification_rank: session.bootstrap.defaults.classification_rank,
        label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
        media: None,
        replace: None,
        case_handle: None,
    };

    let mut stages = Vec::new();
    let outcome = pipeline::process_document(
        &src(&document),
        &assignment,
        &session,
        &client,
        &config,
        BUILD_ID,
        "job-skeleton",
        None,
        |stage| stages.push(format!("{stage:?}")),
    )
    .await
    .expect("pipeline");

    // Every stage was reported, in order, so the UI can show honest progress.
    assert!(stages.iter().any(|s| s.starts_with("Hashing")));
    assert!(stages.iter().any(|s| s.starts_with("RequestingToken")));
    assert!(stages.iter().any(|s| s.starts_with("Parsing")));
    assert!(stages.iter().any(|s| s.starts_with("Sending")));
    assert!(
        !stages.iter().any(|s| s.starts_with("ParseFailed")),
        "the local parse should have succeeded: {stages:?}"
    );

    // The appliance verified the package and used our extraction. This is the
    // whole product working.
    let document_id = match outcome {
        pipeline::Stage::Sent {
            document_id,
            outcome,
            ..
        } => {
            assert_eq!(
                outcome,
                Outcome::AcceptedBypass,
                "a well-formed package must be bypassed, not fallen back"
            );
            document_id
        }
        other => panic!("expected Sent, got {other:?}"),
    };

    // SENT IS NOT INGESTED. The submit response was a receipt of custody; the
    // document reaches a terminal state only via /status.
    control(serde_json::json!({ "ingest_delay_seconds": 0 })).await;
    let final_stage = pipeline::poll_until_ingested(&client, &document_id, |_| {})
        .await
        .expect("poll");

    match final_stage {
        pipeline::Stage::Ingested { status, outcome, .. } => {
            assert_eq!(status, IngestStatus::Finalized);
            assert_eq!(outcome, Outcome::AcceptedBypass);
        }
        other => panic!("expected Ingested, got {other:?}"),
    }
}

/// WP-PV1: a video, end to end. The sidecar runs Docling's VideoPipeline
/// memory-only (soundtrack transcript + sampled frames), the appliance
/// verifies the package and uses it, and what arrived is a TIMED transcript
/// plus TIMED frames — read from the mock's record of the extraction's shape,
/// which holds counts only, never content.
#[tokio::test]
async fn a_video_end_to_end() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let (session, _temp, config) = establish_session(&client).await;
    assert_eq!(
        session.handshake,
        HandshakeStatus::Ok,
        "a video-enabled profile must be runnable here: {:?}",
        session.handshake_message
    );

    let video = corpus().join("canary_clip.mp4");
    if !video.exists() {
        eprintln!("SKIP: video fixture not present (tools/make_testdata.py)");
        return;
    }
    assert!(
        session
            .bootstrap
            .policy
            .accepted_types
            .iter()
            .any(|t| t == "mp4"),
        "the appliance must accept the type before the client offers it"
    );

    let assignment = Assignment {
        classification_rank: session.bootstrap.defaults.classification_rank,
        label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
        media: None,
        replace: None,
        case_handle: None,
    };
    let mut stages = Vec::new();
    let outcome = pipeline::process_document(
        &src(&video),
        &assignment,
        &session,
        &client,
        &config,
        BUILD_ID,
        "job-video",
        None,
        |stage| stages.push(format!("{stage:?}")),
    )
    .await
    .expect("pipeline");
    assert!(
        !stages.iter().any(|s| s.starts_with("ParseFailed")),
        "the local video parse should have succeeded: {stages:?}"
    );

    let document_id = match outcome {
        pipeline::Stage::Sent {
            document_id,
            outcome,
            reason,
        } => {
            assert_eq!(outcome, Outcome::AcceptedBypass, "{reason:?}");
            document_id
        }
        other => panic!("expected Sent, got {other:?}"),
    };

    let state: serde_json::Value = reqwest::Client::new()
        .get(format!("{MOCK}/api/mock/state"))
        .send()
        .await
        .expect("mock state")
        .json()
        .await
        .expect("mock state json");
    let shape = &state["documents"][&document_id]["extraction_shape"];
    assert!(
        shape["timed_texts"].as_u64().unwrap_or(0) >= 1,
        "the soundtrack must arrive as a timed transcript: {shape}"
    );
    assert!(
        shape["timed_pictures"].as_u64().unwrap_or(0) >= 1,
        "the frames must arrive as timed pictures: {shape}"
    );
}

#[tokio::test]
async fn sent_is_not_ingested() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let (session, _temp, config) = establish_session(&client).await;

    let document = corpus().join("evidence.xlsx");
    if !document.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    // Hold the appliance in `accumulating` so the distinction is observable.
    control(serde_json::json!({ "ingest_delay_seconds": 600 })).await;

    let outcome = pipeline::process_document(
        &src(&document),
        &Assignment {
            classification_rank: session.bootstrap.defaults.classification_rank,
            label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
            media: None,
            replace: None,
            case_handle: None,
        },
        &session,
        &client,
        &config,
        BUILD_ID,
        "job-honesty",
        None,
        |_| {},
    )
    .await
    .expect("pipeline");

    let pipeline::Stage::Sent { document_id, .. } = outcome else {
        panic!("expected Sent, got {outcome:?}");
    };

    // The appliance has the bytes and has given a verdict — and the document
    // is still not ingested. An app that showed "Done" here would be lying to
    // a user who may then delete their only copy.
    let status = client.status(&document_id).await.expect("status");
    assert_eq!(status.status, IngestStatus::Accumulating);
    assert!(!status.status.is_terminal());
}

// ==========================================================================
// Fallback and rejection — built and tested from day one
// ==========================================================================

#[tokio::test]
async fn a_failed_local_parse_still_ingests_the_document() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let (session, temp, config) = establish_session(&client).await;

    // A file Docling cannot parse. The source is still sent; the appliance
    // parses it; the user sees a success. There is no path where a document is
    // lost because of a client-side problem.
    let corrupt = temp.path().join("corrupt.pdf");
    std::fs::write(&corrupt, b"%PDF-1.7\nnot actually a pdf at all").expect("write");

    let mut stages = Vec::new();
    let outcome = pipeline::process_document(
        &src(&corrupt),
        &Assignment {
            classification_rank: session.bootstrap.defaults.classification_rank,
            label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
            media: None,
            replace: None,
            case_handle: None,
        },
        &session,
        &client,
        &config,
        BUILD_ID,
        "job-fallback",
        None,
        |stage| stages.push(format!("{stage:?}")),
    )
    .await
    .expect("pipeline");

    assert!(
        stages.iter().any(|s| s.starts_with("ParseFailed")),
        "expected a local parse failure: {stages:?}"
    );

    match outcome {
        pipeline::Stage::Sent { outcome, reason, .. } => {
            assert_eq!(
                outcome,
                Outcome::AcceptedFallback,
                "a failed local parse must be an acceptance, never a rejection"
            );
            assert!(outcome.is_success(), "fallback is a success");
            assert!(reason.is_some(), "the user must be told why");
        }
        other => panic!("expected Sent, got {other:?}"),
    }
}

#[tokio::test]
async fn a_classification_refusal_fails_only_that_file() {
    reset().await;
    // The constable's ceiling is rank 30.
    let Some(client) = signed_in("constable").await else {
        return;
    };
    let (session, _temp, config) = establish_session(&client).await;

    assert!(
        !session.may_assign_labels(),
        "a user without the capability must be offered no labels"
    );

    let document = corpus().join("report.docx");
    if !document.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    // Ask for a classification above the ceiling. The picker would never have
    // offered it — this is the tampered-client case, and the appliance is what
    // stops it.
    let outcome = pipeline::process_document(
        &src(&document),
        &Assignment {
            classification_rank: 50,
            label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
            media: None,
            replace: None,
            case_handle: None,
        },
        &session,
        &client,
        &config,
        BUILD_ID,
        "job-refusal",
        None,
        |_| {},
    )
    .await
    .expect("pipeline");

    match outcome {
        pipeline::Stage::Rejected { reason } => {
            assert!(!reason.is_empty(), "the appliance's reason is shown verbatim");
        }
        other => panic!("expected Rejected, got {other:?}"),
    }
}

#[tokio::test]
async fn every_outcome_is_reachable() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let (session, _temp, config) = establish_session(&client).await;

    let document = corpus().join("briefing.pptx");
    if !document.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    for forced in ["accepted-bypass", "accepted-fallback", "rejected"] {
        control(serde_json::json!({
            "force_outcome": forced,
            "force_outcome_reason": "forced for testing",
        }))
        .await;

        let outcome = pipeline::process_document(
            &src(&document),
            &Assignment {
                classification_rank: session.bootstrap.defaults.classification_rank,
                label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
                media: None,
                replace: None,
                case_handle: None,
            },
            &session,
            &client,
            &config,
            BUILD_ID,
            "job-outcomes",
            None,
            |_| {},
        )
        .await
        .expect("pipeline");

        match (forced, &outcome) {
            ("rejected", pipeline::Stage::Rejected { .. }) => {}
            ("accepted-bypass", pipeline::Stage::Sent { outcome, .. }) => {
                assert_eq!(*outcome, Outcome::AcceptedBypass)
            }
            ("accepted-fallback", pipeline::Stage::Sent { outcome, .. }) => {
                assert_eq!(*outcome, Outcome::AcceptedFallback)
            }
            _ => panic!("forced {forced} but got {outcome:?}"),
        }
    }
}

#[tokio::test]
async fn an_unsupported_client_cannot_process() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    control(serde_json::json!({ "force_handshake": "unsupported" })).await;

    let (session, _temp, _config) = establish_session(&client).await;

    assert_eq!(session.handshake, HandshakeStatus::Unsupported);
    assert!(
        !session.may_process(),
        "unsupported disables processing entirely — it does not silently degrade to fallback"
    );
    assert!(!session.handshake_message.is_empty(), "the user must be told what to do");
}

// ==========================================================================
// The properties that are not about happy paths
// ==========================================================================

#[tokio::test]
async fn the_source_is_never_altered_and_its_hash_is_what_the_appliance_sees() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let (session, _temp, config) = establish_session(&client).await;

    let document = corpus().join("native_text.pdf");
    if !document.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }

    let (before, size_before) = hash::sha256_file(&document).await.expect("hash");

    pipeline::process_document(
        &src(&document),
        &Assignment {
            classification_rank: session.bootstrap.defaults.classification_rank,
            label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
            media: None,
            replace: None,
            case_handle: None,
        },
        &session,
        &client,
        &config,
        BUILD_ID,
        "job-integrity",
        None,
        |_| {},
    )
    .await
    .expect("pipeline");

    let (after, size_after) = hash::sha256_file(&document).await.expect("hash");
    assert_eq!(before, after, "the source document must never be modified");
    assert_eq!(size_before, size_after);

    // And the appliance recorded that same hash — G-8 provenance.
    let state: serde_json::Value = reqwest::Client::new()
        .get(format!("{MOCK}/api/mock/state"))
        .send()
        .await
        .expect("state")
        .json()
        .await
        .expect("json");
    let recorded = state["documents"]
        .as_object()
        .expect("documents")
        .values()
        .any(|d| d["provenance"]["source_sha256"] == before);
    assert!(recorded, "the appliance must record the source hash it received");
}

#[tokio::test]
async fn no_compartment_outside_the_users_scope_is_ever_disclosed() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let bootstrap = client.bootstrap().await.expect("bootstrap");

    // op-selkirk exists on this appliance but is outside the analyst's scope.
    // It must appear nowhere in what the app receives.
    let serialised = serde_json::to_string(&bootstrap).expect("serialise");
    assert!(
        !serialised.to_lowercase().contains("selkirk"),
        "a compartment outside the user's scope reached the client"
    );

    // And a document sitting in it is indistinguishable from one that does not
    // exist — otherwise the register could be enumerated by guessing filenames.
    let hidden = client
        .register_lookup("selkirk-warrant.docx")
        .await
        .expect("lookup");
    let miss = client
        .register_lookup("no-such-file-anywhere.docx")
        .await
        .expect("lookup");
    assert!(hidden.matches.is_empty());
    assert_eq!(hidden.matches, miss.matches);
}

#[tokio::test]
async fn a_compartment_never_reaches_a_log_line() {
    // The realistic leak: an error path that formats the whole request struct.
    // `Redacted` is what makes that safe, and it has to hold through the
    // derived Debug of anything containing one.
    let request = TokenRequest {
        source_sha256: "abc".into(),
        filename: "warrant.pdf".into(),
        classification_rank: 30,
        // WP-AC4a: changed on purpose — contract v3 sends a list of label keys.
        label_keys: vec![
            Redacted::new("op-northfield".to_string()),
            Redacted::new("records".to_string()),
        ],
        replace: None,
        case_handle: None,
    };
    let rendered = format!("{request:?}");
    assert!(rendered.contains("warrant.pdf"));
    assert!(
        !rendered.contains("northfield") && !rendered.contains("records"),
        "a label key reached a Debug rendering"
    );

    // But it must still go TO the appliance — that is the point of having it.
    let wire = serde_json::to_string(&request).expect("serialise");
    assert!(wire.contains(r#""label_keys":["op-northfield","records"]"#));
}

#[tokio::test]
async fn several_labels_are_tokenised_and_one_out_of_scope_refuses_the_set() {
    // WP-AC4a (contract v3): many labels per document.
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let bootstrap = client.bootstrap().await.expect("bootstrap");
    let keys: Vec<String> = bootstrap
        .assignable_labels
        .iter()
        .map(|l| l.key.expose().clone())
        .collect();
    assert!(keys.len() >= 2, "fixture: the analyst is offered two or more labels");
    let request = |label_keys: Vec<&str>| TokenRequest {
        source_sha256: "a".repeat(64),
        filename: "a.pdf".into(),
        classification_rank: 30,
        label_keys: label_keys
            .into_iter()
            .map(|k| Redacted::new(k.to_string()))
            .collect(),
        replace: None,
        case_handle: None,
    };
    // Positive control: two offered labels together are accepted.
    client
        .token(&request(vec![&keys[0], &keys[1]]))
        .await
        .expect("two offered labels are tokenised");
    // One out-of-scope key refuses the whole set.
    assert!(client
        .token(&request(vec![&keys[0], "op-selkirk"]))
        .await
        .is_err());
}

#[tokio::test]
async fn the_sidecar_refuses_a_profile_that_would_write_to_disk() {
    let temp = PrivateTempDir::create().expect("temp");
    let config = SidecarConfig {
        program: sidecar_python(),
        script: Some(sidecar_script()),
        temp_dir: temp.path().to_path_buf(),
        models_dir: models_dir(),
        docling_artifacts: None,
        vision_dir: None,
    };
    let Ok(mut sidecar) = Sidecar::spawn(&config).await else {
        eprintln!("SKIP: sidecar not available");
        return;
    };

    // The Tesseract CLI backend must write page images to temp to hand to the
    // binary. Refused rather than silently swapped for an in-memory engine:
    // silently swapping would make our output differ from the appliance's
    // without anyone knowing. See ADR-003.
    let hostile = serde_json::json!({
        "ocr_enabled": true,
        "ocr_engine": "tesseract_cli",
        "table_mode": "accurate",
        "image_mode": "placeholder",
    });
    let probe = sidecar.probe(&hostile).await.expect("probe");
    sidecar.shutdown().await;

    let refusal = probe
        .profile_refusal
        .expect("a disk-writing profile must be refused");
    assert!(!refusal.message.is_empty(), "the refusal must be explainable to a user");
    // The hash is still computed, so the app can report exactly what it refused.
    assert_eq!(probe.profile_hash.len(), 64);
}

#[tokio::test]
async fn nothing_is_written_next_to_the_source_document() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    let (session, temp, config) = establish_session(&client).await;

    // Copy a document into a directory of its own, so anything the pipeline
    // writes beside it is visible.
    let source = corpus().join("native_text.pdf");
    if !source.exists() {
        eprintln!("SKIP: canary corpus not present");
        return;
    }
    let isolated = temp.path().join("isolated");
    std::fs::create_dir_all(&isolated).expect("mkdir");
    let document = isolated.join("native_text.pdf");
    std::fs::copy(&source, &document).expect("copy");

    pipeline::process_document(
        &src(&document),
        &Assignment {
            classification_rank: session.bootstrap.defaults.classification_rank,
            label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
            media: None,
            replace: None,
            case_handle: None,
        },
        &session,
        &client,
        &config,
        BUILD_ID,
        "job-nowrite",
        None,
        |_| {},
    )
    .await
    .expect("pipeline");

    let entries: Vec<String> = std::fs::read_dir(&isolated)
        .expect("read_dir")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        entries,
        vec!["native_text.pdf".to_string()],
        "the pipeline wrote something beside the source document: {entries:?}"
    );

    assert!(
        !contains_canary(temp.path()),
        "document content reached the sidecar's temp directory"
    );
}

/// The canary baked into every document in the spike corpus. Its presence in a
/// file on disk means document content spilled.
fn contains_canary(root: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(root) else {
        return false;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if contains_canary(&path) {
                return true;
            }
        } else if path.file_name().is_some_and(|n| n != "native_text.pdf") {
            if let Ok(bytes) = std::fs::read(&path) {
                if bytes
                    .windows(b"KULOKOCANARY".len())
                    .any(|w| w == b"KULOKOCANARY")
                {
                    return true;
                }
            }
        }
    }
    false
}

// ==========================================================================
// Containers, through the real protocol
// ==========================================================================

/// Build a small zip using the sidecar's own interpreter.
///
/// Deliberately NOT a Rust zip crate: adding one to `Cargo.toml` — even under
/// dev-dependencies — would put a second archive reader in the product's
/// dependency tree and muddy the "Docling only; no other parser" claim that
/// `check-no-egress.mjs` guards. A fixture generator is not a parser.
fn make_zip(path: &Path, entries: &[(&str, &str)]) -> bool {
    let writes: Vec<String> = entries
        .iter()
        .map(|(name, body)| format!("z.writestr({name:?}, {body:?})"))
        .collect();
    let script = format!(
        "import zipfile\nwith zipfile.ZipFile({:?}, 'w') as z:\n    {}\n",
        path.to_string_lossy(),
        writes.join("\n    ")
    );
    std::process::Command::new(sidecar_python())
        .args(["-c", &script])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Expand a real container through the real sidecar, over the real protocol.
///
/// THE test that was missing, and its absence cost a working feature.
///
/// Progress frames were added to the wire protocol and proven from the Python
/// side, where `json.loads` is schemaless and accepted them happily. The Rust
/// `ResponseHeader` requires `ok`, which a progress frame does not carry — so
/// the first frame of every expansion failed with "sidecar sent a malformed
/// response header", and the whole feature was broken end to end while the
/// suite stayed green.
///
/// A cross-language protocol needs a test that crosses it. One side proves
/// only its own half.
#[tokio::test]
async fn a_container_expands_through_the_real_protocol() {
    let dir = tempfile::tempdir().expect("tempdir");
    let archive = dir.path().join("evidence.zip");
    if !make_zip(
        &archive,
        &[
            ("notes.txt", "KULOKOCANARY one"),
            ("sub/report.md", "# KULOKOCANARY two"),
            ("data.csv", "a,b\n1,2\n"),
        ],
    ) {
        eprintln!("SKIP: could not build the zip fixture");
        return;
    }

    let temp = PrivateTempDir::create().expect("temp");
    let config = SidecarConfig {
        program: sidecar_python(),
        script: Some(sidecar_script()),
        temp_dir: temp.path().to_path_buf(),
        models_dir: models_dir(),
        docling_artifacts: None,
        vision_dir: None,
    };

    let mut seen: Vec<(u64, Option<u64>)> = Vec::new();
    let listing = match pipeline::expand_container(&archive, &config, |p| {
        seen.push((p.done, p.total))
    })
    .await
    {
        Ok(listing) => listing,
        Err(e) => panic!("expand failed: {e:#}"),
    };

    assert_eq!(listing.members.len(), 3, "every member must come back");
    assert!(
        listing.members.iter().any(|m| m.name == "report.md"),
        "a nested member is named by its leaf, not its path"
    );
    assert!(listing.warnings.is_empty(), "a clean zip warns about nothing");

    // Progress frames crossed the wire and were consumed as frames rather
    // than mistaken for the response. Three members is below the emit
    // threshold, so the bracketing frames are what prove the path works.
    assert!(!seen.is_empty(), "no progress was reported at all");
    assert_eq!(
        seen.last().map(|(done, _)| *done),
        Some(3),
        "the final frame must report the true count: {seen:?}"
    );
}

/// One member, parsed from memory through the real sidecar.
#[tokio::test]
async fn a_member_parses_through_the_real_protocol() {
    let dir = tempfile::tempdir().expect("tempdir");
    let archive = dir.path().join("evidence.zip");
    if !make_zip(&archive, &[("report.md", "# KULOKOCANARY\n\nBody text.\n")]) {
        eprintln!("SKIP: could not build the zip fixture");
        return;
    }

    let temp = PrivateTempDir::create().expect("temp");
    let config = SidecarConfig {
        program: sidecar_python(),
        script: Some(sidecar_script()),
        temp_dir: temp.path().to_path_buf(),
        models_dir: models_dir(),
        docling_artifacts: None,
        vision_dir: None,
    };
    let profile = serde_json::json!({
        "ocr_enabled": true, "ocr_engine": "rapidocr", "table_mode": "accurate",
        "image_mode": "placeholder", "generate_page_images": false,
        "generate_picture_images": false,
    });

    let mut sidecar = Sidecar::spawn(&config).await.expect("spawn");
    let bytes = sidecar
        .read_member(&archive, "report.md")
        .await
        .expect("read_member");
    let extraction = sidecar
        .convert_member(&archive, "report.md", &profile, bytes.len() as u64)
        .await
        .expect("convert_member");
    sidecar.shutdown().await;

    // The member's OWN bytes are what the appliance retains and what the
    // token is bound to — hashing the container would bind it to the wrong
    // document entirely.
    assert!(
        String::from_utf8_lossy(&bytes).contains("KULOKOCANARY"),
        "read_member must return the member's own bytes"
    );
    assert!(
        String::from_utf8_lossy(&extraction.bytes).contains("KULOKOCANARY"),
        "the extraction must carry the member's text"
    );
    assert_eq!(extraction.docling_version, "2.127.0");
}

/// One sidecar, many members — the change that made a real mailbox viable.
///
/// `read_member` used to re-open the container AND re-walk it to find one
/// entry: O(n) per member, O(n²) per container. Measured on a real 38 MB
/// mailbox, a full walk is 5.4 s and both `read-member` and `convert-member`
/// did one each — 2,619 members x 2 walks is roughly EIGHT HOURS. It also
/// raced the byte-range locks Outlook holds on an open PST 5,238 times, so
/// members failed at random and were reported as a damaged mailbox.
///
/// Held open, the first read walks once and every member after it is a
/// lookup. This asserts the behaviour rather than the timing: the same
/// sidecar answers for many members, which is what makes the walk amortise.
#[tokio::test]
async fn one_sidecar_serves_every_member_of_a_container() {
    let dir = tempfile::tempdir().expect("tempdir");
    let archive = dir.path().join("many.zip");
    let entries: Vec<(String, String)> = (0..40)
        .map(|i| (format!("doc{i}.txt"), format!("KULOKOCANARY {i}")))
        .collect();
    let refs: Vec<(&str, &str)> = entries
        .iter()
        .map(|(n, b)| (n.as_str(), b.as_str()))
        .collect();
    if !make_zip(&archive, &refs) {
        eprintln!("SKIP: could not build the zip fixture");
        return;
    }

    let temp = PrivateTempDir::create().expect("temp");
    let config = SidecarConfig {
        program: sidecar_python(),
        script: Some(sidecar_script()),
        temp_dir: temp.path().to_path_buf(),
        models_dir: models_dir(),
        docling_artifacts: None,
        vision_dir: None,
    };

    // ONE sidecar, as `process_and_send` now holds one per container.
    let mut sidecar = Sidecar::spawn(&config).await.expect("spawn");

    let started = std::time::Instant::now();
    for (name, body) in &entries {
        let bytes = sidecar
            .read_member(&archive, name)
            .await
            .unwrap_or_else(|e| panic!("member {name} failed on a reused sidecar: {e:#}"));
        assert_eq!(
            String::from_utf8_lossy(&bytes),
            *body,
            "the reused reader must return the right member, not a stale one"
        );
    }
    let elapsed = started.elapsed();
    sidecar.shutdown().await;

    // 40 members off a warm reader is bounded work. Generous, because this is
    // a correctness test that would also catch a return to per-member
    // re-opening — which on 40 members costs 40 container opens.
    assert!(
        elapsed < std::time::Duration::from_secs(20),
        "40 members took {elapsed:?}; the container is being re-opened per member"
    );
}

/// A container left open holds a lock on the user's mailbox.
///
/// Outlook cannot reopen a PST this app still has open, so the session must be
/// released explicitly rather than at process death.
#[tokio::test]
async fn shutting_down_releases_the_container() {
    let dir = tempfile::tempdir().expect("tempdir");
    let archive = dir.path().join("held.zip");
    if !make_zip(&archive, &[("a.txt", "KULOKOCANARY")]) {
        eprintln!("SKIP: could not build the zip fixture");
        return;
    }

    let temp = PrivateTempDir::create().expect("temp");
    let config = SidecarConfig {
        program: sidecar_python(),
        script: Some(sidecar_script()),
        temp_dir: temp.path().to_path_buf(),
        models_dir: models_dir(),
        docling_artifacts: None,
        vision_dir: None,
    };

    let mut sidecar = Sidecar::spawn(&config).await.expect("spawn");
    sidecar.read_member(&archive, "a.txt").await.expect("read");
    sidecar.shutdown().await;

    // The handle is gone, so the file can be replaced. On Windows this fails
    // outright while anything still holds it open.
    std::fs::remove_file(&archive)
        .expect("the container is still open after shutdown — its handle leaked");
}

// ==========================================================================
// Batch throughput
// ==========================================================================

/// A batch must not wait for each document's ingest before starting the next.
///
/// THE performance defect. Measured against the mock: parsing an email is
/// 4 ms and the three round-trips are 10 ms, but awaiting ingest is ~7 s —
/// the appliance's 6 s of work, noticed late because the per-document backoff
/// overshoots it. Awaiting that inline meant a 2,619-member mailbox spent
/// 5.1 HOURS idle to do 13 seconds of parsing.
///
/// Submission and waiting are now separate phases, so submitting N documents
/// costs N round-trips rather than N ingests.
#[tokio::test]
async fn submitting_a_batch_does_not_wait_for_each_ingest() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };

    // A slow appliance with one worker: the pathological case. If submission
    // waited per document, six of these would take at least 6 x 2s.
    control(serde_json::json!({ "ingest_delay_seconds": 2.0, "ingest_workers": 1 })).await;

    let started = std::time::Instant::now();
    let mut outstanding = Vec::new();
    for i in 0..6 {
        let source = format!("KULOKOCANARY batch {i}").into_bytes();
        let digest = hash::sha256_bytes(&source);
        let filename = format!("batch{i}.eml");
        let token = client
            .token(&TokenRequest {
                source_sha256: digest.clone(),
                filename: filename.clone(),
                classification_rank: 30,
                label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
                replace: None,
                case_handle: None,
            })
            .await
            .expect("token")
            .token;

        let manifest = Manifest {
            schema: MANIFEST_SCHEMA,
            job_id: "batch".into(),
            filename: filename.clone(),
            source_sha256: digest,
            extraction_sha256: None,
            docling_version: None,
            profile_hash: None,
            ocr_pass: None,
            build_id: BUILD_ID.into(),
            token,
            label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
            classification_rank: 30,
            prepared_at: chrono::Utc::now().to_rfc3339(),
            media: None,
            location: None,
            location_kind: None,
        };
        let len = source.len() as u64;
        let response = client
            .submit(
                &manifest,
                kuloko_prep_lib::appliance::client::SourceBody::Bytes(source),
                None,
            )
            .await
            .expect("submit");
        outstanding.push(pipeline::InFlight {
            id: format!("row-{i}"),
            filename,
            document_id: response.document_id,
        });
        let _ = len;
    }
    let submit_time = started.elapsed();

    // Six documents, each needing 2 s on a one-worker appliance. Submission
    // must be bounded by round-trips, not by 12 s of ingest.
    assert!(
        submit_time < std::time::Duration::from_secs(4),
        "submitting 6 documents took {submit_time:?} — the batch is waiting on ingest"
    );

    // And every one of them still reaches a terminal state: not waiting is
    // not the same as not caring. SENT IS NOT INGESTED.
    let mut ingested = 0usize;
    pipeline::poll_outstanding(&client, outstanding, |_entry, stage| {
        if matches!(stage, pipeline::Stage::Ingested { .. }) {
            ingested += 1;
        }
    })
    .await;
    assert_eq!(ingested, 6, "every submitted document must reach a terminal state");

    control(serde_json::json!({ "ingest_delay_seconds": null, "ingest_workers": null })).await;
}

/// The shared ticker notices every document, not just the one it is watching.
///
/// Per-document backoff meant a batch cost one request per document per
/// interval, and a document that finished early waited for its own private
/// timer. One schedule over the whole set fixes both.
#[tokio::test]
async fn one_poll_schedule_covers_the_whole_batch() {
    reset().await;
    let Some(client) = signed_in("analyst").await else {
        return;
    };
    control(serde_json::json!({ "ingest_delay_seconds": 0.0, "ingest_workers": 0 })).await;

    let mut outstanding = Vec::new();
    for i in 0..4 {
        let source = format!("KULOKOCANARY tick {i}").into_bytes();
        let digest = hash::sha256_bytes(&source);
        let filename = format!("tick{i}.eml");
        let token = client
            .token(&TokenRequest {
                source_sha256: digest.clone(),
                filename: filename.clone(),
                classification_rank: 30,
                label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
                replace: None,
                case_handle: None,
            })
            .await
            .expect("token")
            .token;
        let manifest = Manifest {
            schema: MANIFEST_SCHEMA,
            job_id: "tick".into(),
            filename: filename.clone(),
            source_sha256: digest,
            extraction_sha256: None,
            docling_version: None,
            profile_hash: None,
            ocr_pass: None,
            build_id: BUILD_ID.into(),
            token,
            label_keys: Vec::new(), // WP-AC4a: changed on purpose (contract v3)
            classification_rank: 30,
            prepared_at: chrono::Utc::now().to_rfc3339(),
            media: None,
            location: None,
            location_kind: None,
        };
        let response = client
            .submit(
                &manifest,
                kuloko_prep_lib::appliance::client::SourceBody::Bytes(source),
                None,
            )
            .await
            .expect("submit");
        outstanding.push(pipeline::InFlight {
            id: format!("row-{i}"),
            filename,
            document_id: response.document_id,
        });
    }

    let mut reported: Vec<String> = Vec::new();
    pipeline::poll_outstanding(&client, outstanding, |entry, _stage| {
        reported.push(entry.id.clone());
    })
    .await;

    reported.sort();
    assert_eq!(
        reported,
        vec!["row-0", "row-1", "row-2", "row-3"],
        "every row must be reported exactly once"
    );

    control(serde_json::json!({ "ingest_delay_seconds": null, "ingest_workers": null })).await;
}

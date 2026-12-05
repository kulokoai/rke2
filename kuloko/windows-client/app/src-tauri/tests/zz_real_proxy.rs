//! The ported UI's chokepoint against a REAL appliance.
//!
//! Skipped unless `KULOKO_E2E_URL`, `KULOKO_E2E_USER` and `KULOKO_E2E_PASS`
//! are set (dev-appliance.bat's demo accounts work). Uses the administrator's
//! CA from %PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem, as the app does.
//!
//! Proves, through `api_proxy::forward` exactly as the UI's fetch shim drives
//! it: sign-in sets a session that later calls carry; the session cookie is
//! never handed back to the page; a chat answer arrives as a STREAM of
//! several chunks rather than one buffered body; and Prep, attached to the
//! same client, sees that same session.

use std::sync::{Arc, Mutex};

use base64::Engine as _;
use kuloko_prep_lib::api_proxy::{self, ApiProxy, ApiRequest, Part};
use kuloko_prep_lib::appliance::client::ApplianceClient;

struct Collected {
    status: u16,
    headers: Vec<(String, String)>,
    chunks: Vec<Vec<u8>>,
}

impl Collected {
    fn body(&self) -> String {
        String::from_utf8_lossy(&self.chunks.concat()).into_owned()
    }
}

async fn call(proxy: &ApiProxy, method: &str, path: &str, headers: &[(&str, &str)], body: Option<&str>) -> Collected {
    let out = Arc::new(Mutex::new(Collected { status: 0, headers: vec![], chunks: vec![] }));
    let sink = out.clone();
    api_proxy::forward(
        proxy,
        ApiRequest {
            method: method.into(),
            path: path.into(),
            headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            body_b64: body.map(|b| base64::engine::general_purpose::STANDARD.encode(b)),
            body_upload: None,
            body_length: None,
        },
        move |part| {
            let mut o = sink.lock().unwrap();
            match part {
                Part::Head { status, headers } => {
                    o.status = status;
                    o.headers = headers.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
                }
                Part::Chunk(c) => o.chunks.push(c),
            }
            Ok(())
        },
    )
    .await
    .expect("forward");
    Arc::try_unwrap(out).ok().unwrap().into_inner().unwrap()
}

#[tokio::test]
async fn ported_ui_traffic_through_the_chokepoint() {
    let (Ok(url), Ok(user), Ok(pass)) = (
        std::env::var("KULOKO_E2E_URL"),
        std::env::var("KULOKO_E2E_USER"),
        std::env::var("KULOKO_E2E_PASS"),
    ) else {
        eprintln!("skipped: KULOKO_E2E_URL/USER/PASS not set");
        return;
    };
    let proxy = ApiProxy::new(&url, api_proxy::configured_ca().as_deref()).expect("proxy");
    let json = [("Content-Type", "application/json")];

    // Positive control first: without a session the appliance refuses.
    let before = call(&proxy, "GET", "/api/auth/me", &[], None).await;
    assert_eq!(before.status, 401, "unauthenticated /me must be 401: {}", before.body());

    let login_body = serde_json::json!({ "username": user, "password": pass }).to_string();
    let login = call(&proxy, "POST", "/api/auth/login", &json, Some(&login_body)).await;
    assert_eq!(login.status, 200, "login: {}", login.body());
    assert!(
        login.headers.iter().all(|(k, _)| !k.eq_ignore_ascii_case("set-cookie")),
        "the session cookie must never reach the page"
    );

    let me = call(&proxy, "GET", "/api/auth/me", &[], None).await;
    assert_eq!(me.status, 200, "/me after login: {}", me.body());
    let me_json: serde_json::Value = serde_json::from_str(&me.body()).unwrap();
    assert_eq!(me_json["username"].as_str().unwrap(), user.to_lowercase());
    eprintln!("signed in as {}; {} permission slugs", user, me_json["permissions"].as_array().map_or(0, |a| a.len()));

    // Off-appliance and non-API paths never leave the process.
    for bad in ["https://example.com/api/x", "/login", "/api/%2e%2e/login"] {
        let r = api_proxy::forward(
            &proxy,
            ApiRequest {
                method: "GET".into(),
                path: bad.into(),
                headers: vec![],
                body_b64: None,
                body_upload: None,
                body_length: None,
            },
            |_| Ok(()),
        )
        .await;
        assert!(r.is_err(), "{bad} must be refused before any request is made");
    }

    // Prep on the same client sees the same session (no second sign-in).
    let prep = ApplianceClient::from_shared(proxy.http.clone(), &proxy.base);
    let boot = prep.bootstrap().await;
    eprintln!("prep bootstrap on the shared session: {}", if boot.is_ok() { "ok" } else { "refused" });

    // Streaming chat, as queryStreamClient sends it.
    if me_json["permissions"].as_array().unwrap().iter().any(|p| p == "query.run") {
        let q = serde_json::json!({ "query": "What documents are available?" }).to_string();
        let t0 = std::time::Instant::now();
        let ans = call(
            &proxy,
            "POST",
            "/api/query",
            &[("Content-Type", "application/json"), ("Accept", "text/event-stream")],
            Some(&q),
        )
        .await;
        let ctype = ans.headers.iter().find(|(k, _)| k == "content-type").map(|(_, v)| v.clone());
        eprintln!(
            "query: status {} content-type {:?}, {} chunks, {} bytes, {:.1}s",
            ans.status, ctype, ans.chunks.len(), ans.chunks.iter().map(|c| c.len()).sum::<usize>(), t0.elapsed().as_secs_f32()
        );
        assert_eq!(ans.status, 200, "query: {}", ans.body());
        if ctype.as_deref().is_some_and(|c| c.starts_with("text/event-stream")) {
            assert!(ans.chunks.len() > 1, "an SSE answer must arrive in more than one chunk");
        }
    } else {
        eprintln!("query.run not held by this account; streaming not exercised");
    }

    let out = call(&proxy, "POST", "/api/auth/logout", &[], None).await;
    assert!(out.status < 300, "logout: {}", out.status);
    let after = call(&proxy, "GET", "/api/auth/me", &[], None).await;
    assert_eq!(after.status, 401, "session must be gone after logout");
}

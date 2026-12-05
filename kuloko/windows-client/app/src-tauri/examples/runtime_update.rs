//! WP-RT1 test harness: run the app's own runtime updater once, headless,
//! against KULOKO_PREP_APPLIANCE_URL, into KULOKO_PREP_RUNTIME_DIR, printing
//! every status. windows-client\test-runtime.bat drives it. Exit code 0 only
//! when it ends Ready.

use kuloko_prep_lib::{api_proxy, appliance::client::ApplianceClient, runtime};

#[tokio::main]
async fn main() {
    let url = api_proxy::configured_appliance_url().expect("set KULOKO_PREP_APPLIANCE_URL");
    let root = runtime::root().expect("set KULOKO_PREP_RUNTIME_DIR");
    println!("appliance  {url}\nruntime    {}", root.display());
    let client = ApplianceClient::for_downloads(&url, api_proxy::configured_ca().as_deref())
        .expect("appliance address");
    // `recheck` as the first argument runs the check the app makes while it
    // runs (no sweep, only news reported); otherwise the one at start.
    let check = match std::env::args().nth(1).as_deref() {
        Some("recheck") => runtime::Check::Recheck,
        _ => runtime::Check::Start,
    };
    println!("check      {check:?}");
    let last = std::sync::Mutex::new(runtime::Status::Idle);
    runtime::update(&client, &root, check, |s| {
        match &s {
            runtime::Status::Downloading { done, total, .. } => {
                print!("\r  downloading {:>6} / {} MB   ", done >> 20, total >> 20)
            }
            other => println!("\n  {other:?}"),
        }
        *last.lock().unwrap() = s;
    })
    .await;
    match runtime::installed_layout(&root) {
        Some(l) => println!("\ninstalled  python  {}\n           models  {}\n           docling {}",
            l.python.display(), l.models_dir.display(), l.docling_artifacts.display()),
        None => println!("\nno runtime installed"),
    }
    // A recheck that found nothing new reports nothing: Idle is its success.
    let ok = matches!(*last.lock().unwrap(), runtime::Status::Ready { .. })
        || (check == runtime::Check::Recheck && *last.lock().unwrap() == runtime::Status::Idle);
    std::process::exit(if ok { 0 } else { 1 });
}

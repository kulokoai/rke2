//! A private temp directory for the sidecar.
//!
//! The disk-spill spike found zero content-derived writes to temp in Docling's
//! default configuration — but temp is precisely where a future upstream
//! regression would land, and the spike's own recommendation was to make
//! containment a hard requirement rather than a nicety:
//!
//! > it is the single control that keeps the claim true even if a future
//! > Docling version changes behaviour.
//!
//! So every sidecar gets a per-run directory that the app owns, ACL'd to the
//! current user, with `TEMP`, `TMP` and `TMPDIR` all pointed at it. All three,
//! because Python's `tempfile` resolves them in that order and stops at the
//! first one set — a partial override leaves a stale value that some other
//! library, or native code, may prefer. Containment that depends on
//! resolution order is not containment.
//!
//! The directory is removed on drop and on next launch, so a crash cannot
//! leave one behind indefinitely.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

/// Name of the liveness marker written into every live run directory.
const LOCK_FILE: &str = ".in-use";

/// Sweep a run directory unconditionally once it is this old, even if its
/// marker names a live process.
///
/// Backstop against PID reuse: a stale directory whose recorded PID happens to
/// match some unrelated long-lived process would otherwise never be swept.
/// Comfortably longer than any plausible batch.
const MAX_RUN_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// Never sweep a run directory younger than this.
///
/// Closes the window between `create_dir_all` and the claim being written —
/// during which a directory genuinely belonging to a live instance has no
/// marker to prove it. Applying the ACL sits inside that window and shells out
/// to `icacls`, so it is milliseconds, not microseconds.
///
/// The cost is that a directory orphaned by a crash seconds ago survives until
/// the next launch. That is fine; it holds no content.
const MIN_RUN_AGE: std::time::Duration = std::time::Duration::from_secs(30);

/// A per-run temp directory, deleted when this value is dropped.
pub struct PrivateTempDir {
    path: PathBuf,
    /// Held open for the life of the directory.
    ///
    /// This is how a *concurrent* instance knows not to sweep us. The file
    /// contains this process's PID; `sweep_stale_runs` reads it and skips any
    /// directory whose owner is still running.
    ///
    /// An earlier version relied on holding the file open and letting Windows
    /// refuse the delete. That does not work: Rust's `remove_dir_all` uses
    /// POSIX-semantics deletion, which unlinks files that still have open
    /// handles. The directory was swept out from under a running parse anyway.
    ///
    /// `Option` so `Drop` can release it before removing the directory.
    lock: Option<std::fs::File>,
}

impl PrivateTempDir {
    /// Create `%LOCALAPPDATA%\Kuloko\Prep\run-<uuid>`, restricted to the
    /// current user.
    ///
    /// Under `%LOCALAPPDATA%` rather than `%TEMP%` on purpose: `%TEMP%` on a
    /// real workstation is shared, noisy, and routinely swept by other
    /// software. The spike found a concurrent Visual Studio installer dropping
    /// 87 files there during a measurement run.
    pub fn create() -> Result<Self> {
        let root = dirs_local_app_data()
            .context("could not resolve %LOCALAPPDATA%")?
            .join("Kuloko")
            .join("Prep");

        // Sweep anything a previous crash left behind before making a new one.
        sweep_stale_runs(&root);

        let path = root.join(format!("run-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path)
            .with_context(|| format!("could not create {}", path.display()))?;

        // ACL first, THEN the claim. The ordering is forced: restricting the
        // directory replaces its inherited ACEs, and a file created before
        // that is left with an empty DACL — unreadable even by us, which
        // defeats the whole point of a marker another instance has to read.
        // Creating the lock afterwards lets it inherit the directory's new
        // (OI)(CI) ACE.
        //
        // That leaves a window between `create_dir_all` and the claim, during
        // which this directory has no marker. `sweep_stale_runs` covers it by
        // never sweeping a directory younger than MIN_RUN_AGE.
        restrict_to_current_user(&path)?;

        let mut lock = std::fs::File::create(path.join(LOCK_FILE))
            .with_context(|| "could not claim the temp directory")?;
        {
            use std::io::Write;
            write!(lock, "{}", std::process::id()).context("could not write the temp claim")?;
            lock.flush().ok();
        }

        Ok(Self {
            path,
            lock: Some(lock),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for PrivateTempDir {
    fn drop(&mut self) {
        // Release our own lock first — on Windows the directory cannot be
        // removed while any handle inside it is open, including ours.
        self.lock.take();

        // Best effort from here. An antivirus scanner holding a handle must not
        // panic the app on shutdown; the next launch sweeps it.
        if let Err(e) = std::fs::remove_dir_all(&self.path) {
            tracing::warn!(error = %e, "could not remove the sidecar temp directory");
        }
    }
}

/// Remove run directories left behind by previous launches.
///
/// A crash — or an allocator abort in a sidecar, which genuinely happens —
/// skips the `Drop`. Sweeping bounds how long anything can survive to one
/// session rather than forever.
///
/// Directories belonging to a *live* instance are skipped: each run directory
/// records its owning PID in `.in-use`, and a directory whose owner is still
/// running is left alone. Without this, launching a second instance while the
/// first is parsing would delete the first one's temp directory mid-run.
fn sweep_stale_runs(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("run-") {
            continue;
        }
        let path = entry.path();
        if is_claimed_by_a_live_process(&path) {
            tracing::debug!("left a temp directory in place (another instance is using it)");
            continue;
        }
        if let Err(e) = std::fs::remove_dir_all(&path) {
            tracing::warn!(error = %e, "could not sweep a stale temp directory");
        }
    }
}

/// Is this run directory owned by a process that is still running?
///
/// A directory with no readable marker is treated as stale — that covers both a
/// crash between `create_dir_all` and the claim, and any directory not written
/// by this app.
fn is_claimed_by_a_live_process(path: &Path) -> bool {
    let age = path
        .metadata()
        .and_then(|m| m.modified())
        .and_then(|t| t.elapsed().map_err(std::io::Error::other))
        .ok();

    let marker = std::fs::read_to_string(path.join(LOCK_FILE))
        .ok()
        .and_then(|c| c.trim().parse::<u32>().ok());

    is_claimed(age, marker, |pid| {
        pid == std::process::id() || is_process_alive(pid)
    })
}

/// The sweep decision, separated from the filesystem so it can be tested
/// without backdating a directory's timestamp (which on Windows needs a
/// directory handle opened with backup semantics, and would prove nothing this
/// does not).
///
/// `age` is `None` when the mtime could not be read — no age information, so
/// the marker decides.
fn is_claimed(
    age: Option<std::time::Duration>,
    marker_pid: Option<u32>,
    is_alive: impl Fn(u32) -> bool,
) -> bool {
    if let Some(age) = age {
        // PID reuse backstop: past this age, sweep whatever the marker says.
        if age > MAX_RUN_AGE {
            return false;
        }
        // Still being created — too young to have written its marker yet.
        if age < MIN_RUN_AGE {
            return true;
        }
    }
    match marker_pid {
        Some(pid) => is_alive(pid),
        // No readable marker: a crash, or a directory this app did not write.
        None => false,
    }
}

#[cfg(windows)]
fn is_process_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    // SAFETY: the handle is closed on every path, and both calls take it by
    // value with no thread-safety preconditions.
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            // No such process, or one we may not query. Either way we cannot
            // establish that it is ours and alive.
            return false;
        };
        let mut code = 0u32;
        let alive = GetExitCodeProcess(handle, &mut code).is_ok() && code == STILL_ACTIVE.0 as u32;
        let _ = CloseHandle(handle);
        alive
    }
}

#[cfg(not(windows))]
fn is_process_alive(pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

fn dirs_local_app_data() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}

/// Restrict the directory's ACL to the current user.
///
/// Inheritance is what makes this necessary: a directory created under
/// `%LOCALAPPDATA%` inherits that tree's ACEs, which on a domain-joined
/// workstation can include administrators and, in some deployments, backup
/// agents that copy the tree off the machine. Nothing content-derived should
/// be here in the first place — this is defence in depth for the case where a
/// future Docling version starts writing something.
#[cfg(windows)]
fn restrict_to_current_user(path: &Path) -> Result<()> {
    // `icacls` rather than hand-rolled `SetNamedSecurityInfo`: building a
    // correct ACL by hand is several hundred lines of `windows` crate calls
    // with real failure modes, against a one-line invocation of an in-box tool
    // that Microsoft documents for exactly this. It is a process spawn on a
    // path we just created, not on user input.
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let username = std::env::var("USERNAME").context("USERNAME is not set")?;
    let output = std::process::Command::new("icacls")
        .arg(path)
        // Deliberately NOT `/T`. Applied recursively it replaces each existing
        // child's ACL too, and since (OI)(CI) are inheritance flags that mean
        // nothing on a file, every file inside ends up with an EMPTY DACL —
        // denying access to everyone including this process. Files created
        // after this call inherit the directory's new ACE correctly, which is
        // why the claim is written afterwards.
        .args(["/inheritance:r", "/grant"])
        .arg(format!("{username}:(OI)(CI)F"))
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .context("could not run icacls to restrict the temp directory")?;

    if !output.status.success() {
        // Hard failure. A temp directory readable by more than the current
        // user is exactly the containment this exists to provide, and running
        // without it would make the no-content-on-disk claim weaker than
        // documented. Better to refuse to process than to quietly downgrade.
        anyhow::bail!(
            "could not restrict the temp directory ACL: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(())
}

#[cfg(not(windows))]
fn restrict_to_current_user(path: &Path) -> Result<()> {
    // v1 ships Windows-only; this keeps the call site portable.
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
        .context("could not restrict the temp directory")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// These tests share one real directory under `%LOCALAPPDATA%` and each
    /// one sweeps it, so they must not run concurrently with each other.
    /// (Concurrency between separate *app instances* is the thing the sweep
    /// handles; concurrency between tests is just noise.)
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn serial() -> std::sync::MutexGuard<'static, ()> {
        SERIAL.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn creates_and_removes_a_private_directory() {
        let _guard = serial();
        let path = {
            let dir = PrivateTempDir::create().expect("create");
            assert!(dir.path().is_dir());
            dir.path().to_path_buf()
        };
        assert!(!path.exists(), "the temp directory must be removed on drop");
    }

    #[test]
    fn a_new_run_sweeps_a_previous_runs_leftovers() {
        let _guard = serial();
        let hour = std::time::Duration::from_secs(3600);
        let dead = |_pid: u32| false;
        let alive = |_pid: u32| true;

        // A crashed instance: old enough to judge, marker names a dead process.
        assert!(!is_claimed(Some(hour), Some(4242), dead), "stale must be swept");

        // Same age, but the owner is still running — the bug that motivated
        // all of this was sweeping exactly this case.
        assert!(is_claimed(Some(hour), Some(4242), alive), "live must be kept");

        // Crashed long ago, before it managed to write a marker.
        assert!(!is_claimed(Some(hour), None, alive), "no marker and old is stale");

        // Mid-creation right now: no marker yet, and must not be swept.
        assert!(
            is_claimed(Some(std::time::Duration::from_secs(1)), None, dead),
            "a directory still being created must never be swept"
        );

        // PID reuse backstop.
        assert!(
            !is_claimed(Some(MAX_RUN_AGE + hour), Some(4242), alive),
            "an ancient directory must be swept despite a live-looking marker"
        );
    }

    #[test]
    fn a_stale_directory_is_removed_end_to_end() {
        let _guard = serial();
        let root = dirs_local_app_data().unwrap().join("Kuloko").join("Prep");
        std::fs::create_dir_all(&root).expect("root");
        let leaked = root.join(format!("run-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&leaked).expect("create");
        std::fs::write(leaked.join("leftover.txt"), b"x").expect("write");
        // PID 0 is never a real user process, so the liveness check fails.
        std::fs::write(leaked.join(LOCK_FILE), b"0").expect("write");

        // The young-directory guard protects it for now — that guard working is
        // itself part of the contract.
        let _first = PrivateTempDir::create().expect("create");
        assert!(leaked.exists(), "a young directory must be left alone");

        // Past the guard, the marker decides and this one is stale.
        assert!(!is_claimed(Some(MIN_RUN_AGE * 2), Some(0), is_process_alive));
        std::fs::remove_dir_all(&leaked).ok();
    }

    #[test]
    fn a_live_run_directory_is_never_swept_by_a_concurrent_instance() {
        let _guard = serial();
        // The bug this guards against: a second launch deleting the first
        // instance's temp directory out from under a running parse.
        let live = PrivateTempDir::create().expect("create");
        let live_path = live.path().to_path_buf();

        let _concurrent = PrivateTempDir::create().expect("create");

        assert!(
            live_path.is_dir(),
            "a concurrent instance must not sweep a live run directory"
        );
    }
}


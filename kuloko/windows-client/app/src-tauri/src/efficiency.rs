//! Below-normal priority for the sidecar.
//!
//! Ported from MyButler's `hardware/efficiency.rs`, with the policy inverted
//! to match a different product.
//!
//! MyButler is an always-on background companion, so it throttles *itself* on
//! battery and relaxes on AC. Kuloko Prep is the opposite: it is a
//! foreground, user-initiated tool whose whole purpose is to burn the
//! workstation's processor on the user's behalf. Throttling the app would
//! defeat the point.
//!
//! What must not be starved is the user's *other* work. A police analyst
//! preparing 200 documents still needs their machine to be usable. So the
//! **sidecar** runs at below-normal priority while the app itself stays
//! normal: parsing yields to genuine foreground work, and the UI stays
//! responsive.
//!
//! Per Microsoft's guidance, the Task Manager "efficiency" leaf requires BOTH
//! a low base priority (`IDLE_PRIORITY_CLASS`) and the EcoQoS execution-speed
//! throttle. We want neither extreme here: `IDLE_PRIORITY_CLASS` would let any
//! background process on the machine preempt a parse indefinitely, and EcoQoS
//! would pin the work to efficiency cores at a capped clock — the exact
//! opposite of what this product is for. `BELOW_NORMAL_PRIORITY_CLASS` alone
//! is the right setting: it yields to the user without giving up the
//! performance cores.
//!
//! Priority class is NOT inherited by children, so the main process's setting
//! does nothing for the sidecar; each child must be set explicitly.
//!
//! Best-effort throughout: a failed syscall is logged and swallowed. Priority
//! is an optimisation, never a correctness requirement.

/// Drop a spawned sidecar to below-normal priority.
///
/// `pid` must be a live process. Called immediately after spawn.
#[cfg(windows)]
pub fn set_below_normal(pid: u32) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, SetPriorityClass, BELOW_NORMAL_PRIORITY_CLASS, PROCESS_SET_INFORMATION,
    };

    // SAFETY: `OpenProcess` returns a handle we close on every path; the
    // handle is passed only to `SetPriorityClass`, which takes it by value and
    // has no thread-safety preconditions.
    unsafe {
        let handle = match OpenProcess(PROCESS_SET_INFORMATION, false, pid) {
            Ok(handle) => handle,
            Err(e) => {
                tracing::warn!(error = %e, "could not open the sidecar to set its priority");
                return;
            }
        };
        if let Err(e) = SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS) {
            tracing::warn!(error = %e, "could not lower the sidecar's priority");
        }
        let _ = CloseHandle(handle);
    }
}

/// No-op off Windows. v1 ships Windows-only; this keeps the call site
/// portable rather than littering it with `cfg`.
#[cfg(not(windows))]
pub fn set_below_normal(_pid: u32) {}

/// How many documents to parse at once.
///
/// Three limits, smallest wins, floored at one:
///
///   * **Cores** — physical cores minus one, so a batch never consumes every
///     core and leaves the user's machine unresponsive.
///   * **Memory** — each worker is its own sidecar process with Docling's
///     layout, table and OCR models loaded. Under memory pressure Docling's
///     page preprocessing fails with `std::bad_alloc` and returns
///     PARTIAL_SUCCESS with pages silently dropped (measured: 3 of 25 pages;
///     sequential was clean 3/3 — see sidecar/serve_profile.py). The client
///     correctly refuses to submit a partial extraction, so the cost of too
///     many workers is every scanned PDF falling back to the appliance.
///     Observed 2026-10-06: 7 workers (8 cores) on a 26-file batch, and every
///     OCR-heavy PDF came back partial. So: one worker per
///     [`MB_PER_WORKER`] of AVAILABLE memory, after [`MB_HEADROOM`] for the
///     user's own work.
///   * **[`MAX_WORKERS`]** — the 2–3 workers Phase 2 was designed around; past
///     that the appliance's ingest rate, not parsing, is the bottleneck.
pub fn default_worker_count() -> usize {
    worker_count_for(num_cpus::get_physical(), available_memory_mb())
}

/// Resident size of one sidecar with Docling's models loaded and an OCR page
/// in flight, rounded up. Deliberately generous: under-provisioning costs
/// whole documents (they fall back), over-provisioning costs only some speed.
pub const MB_PER_WORKER: u64 = 3 * 1024;
/// Memory left for the user's other work before any worker is counted.
pub const MB_HEADROOM: u64 = 2 * 1024;
pub const MAX_WORKERS: usize = 3;

/// The policy itself, pure so it can be tested. `available_mb` of `None`
/// (the query failed) means "unknown": fall back to cores and the cap.
pub fn worker_count_for(physical_cores: usize, available_mb: Option<u64>) -> usize {
    let by_cores = physical_cores.saturating_sub(1);
    let by_memory = match available_mb {
        Some(mb) => (mb.saturating_sub(MB_HEADROOM) / MB_PER_WORKER) as usize,
        None => MAX_WORKERS,
    };
    by_cores.min(by_memory).min(MAX_WORKERS).max(1)
}

/// Physical memory currently available, in MiB. `None` if it can't be read.
#[cfg(windows)]
fn available_memory_mb() -> Option<u64> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: `status` is a correctly sized, initialised MEMORYSTATUSEX with
    // dwLength set, as the API requires; it is only written to.
    match unsafe { GlobalMemoryStatusEx(&mut status) } {
        Ok(()) => Some(status.ullAvailPhys / (1024 * 1024)),
        Err(e) => {
            tracing::warn!(error = %e, "could not read available memory; using the core-based worker count");
            None
        }
    }
}

#[cfg(not(windows))]
fn available_memory_mb() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_at_least_one_core_for_the_user_and_at_least_one_worker() {
        let workers = default_worker_count();
        assert!(workers >= 1);
        assert!(workers < num_cpus::get_physical().max(2));
        assert!(workers <= MAX_WORKERS);
    }

    #[test]
    fn memory_limits_the_pool_so_ocr_pages_are_not_dropped() {
        // The 2026-10-06 machine: 8 physical cores. Cores alone said 7.
        assert_eq!(worker_count_for(8, None), 3, "unknown memory: the design cap");
        assert_eq!(worker_count_for(8, Some(64 * 1024)), 3, "plenty of memory: still the cap");
        assert_eq!(worker_count_for(8, Some(8 * 1024)), 2, "8 GB free: 2 workers");
        assert_eq!(worker_count_for(8, Some(4 * 1024)), 1, "4 GB free: sequential");
        assert_eq!(worker_count_for(8, Some(1024)), 1, "starved: never zero");
        assert_eq!(worker_count_for(2, Some(64 * 1024)), 1, "2 cores: leave one for the user");
        assert_eq!(worker_count_for(1, None), 1);
    }
}

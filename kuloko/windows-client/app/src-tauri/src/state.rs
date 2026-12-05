//! Application state. All of it in memory, all of it gone at exit.

use std::sync::Arc;

use tokio::sync::RwLock;

use crate::appliance::client::ApplianceClient;
use crate::pipeline::Queue;
use crate::session::Session;
use crate::sidecar::process::{Sidecar, SidecarConfig};
use crate::sidecar::temp::PrivateTempDir;

/// Everything the app holds while it is running.
///
/// There is no config file, no database, no cache. The appliance address and
/// its CA come from the installer's machine-level configuration (read-only to
/// the end user); everything else is fetched from the appliance at sign-in
/// and discarded at sign-out.
pub struct AppState {
    pub client: RwLock<Option<Arc<ApplianceClient>>>,
    pub session: RwLock<Option<Arc<Session>>>,
    pub queue: RwLock<Queue>,
    /// Created once per app run, swept at startup and removed at exit.
    pub temp_dir: RwLock<Option<Arc<PrivateTempDir>>>,
    pub sidecar: RwLock<Option<SidecarConfig>>,
    /// One parse budget for the whole app, however many batches are running.
    /// Each parse worker holds one permit for its life, so a second batch
    /// started while the first is still parsing waits for workers to free up
    /// instead of doubling the processor load (and the sidecar processes).
    pub parse_slots: Arc<tokio::sync::Semaphore>,
    /// A sidecar being (or already) warmed up in the background after a
    /// successful handshake: docling imported and the profile's models loaded,
    /// waiting for the first batch's first worker. `None` once taken, or when
    /// there is no session.
    pub warm: tokio::sync::Mutex<Option<tokio::task::JoinHandle<Option<Sidecar>>>>,
    /// What the warm sidecar reported it computes on (sidecar/compute.py):
    /// torch build, GPU usable or not, and which. Hardware facts only, shown
    /// in Add documents. `None` until a warm-up reports it.
    pub compute: Arc<std::sync::Mutex<Option<serde_json::Value>>>,
    /// Row ids the user stopped. A batch's workers watch this: a row not yet
    /// started is skipped, one being prepared or uploaded is cut off. Row ids
    /// are unique across batches, so one set serves every batch.
    pub stopped: tokio::sync::watch::Sender<std::collections::HashSet<String>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            client: RwLock::new(None),
            session: RwLock::new(None),
            queue: RwLock::new(Queue::default()),
            temp_dir: RwLock::new(None),
            sidecar: RwLock::new(None),
            parse_slots: Arc::new(tokio::sync::Semaphore::new(
                crate::efficiency::default_worker_count().max(1),
            )),
            warm: tokio::sync::Mutex::new(None),
            compute: Arc::new(std::sync::Mutex::new(None)),
            stopped: tokio::sync::watch::channel(std::collections::HashSet::new()).0,
        }
    }

    /// Discard everything session-scoped.
    ///
    /// Called on sign-out, session expiry, any 401, and app exit. Dropping the
    /// `Session` drops the bootstrap payload and with it every compartment the
    /// appliance disclosed; dropping the client drops the in-memory cookie
    /// jar. The queue is cleared too — the user's classification choice is
    /// never carried across sessions, because a new session means freshly
    /// fetched permissions and reusing the old choice would be this app making
    /// a security decision.
    pub async fn clear_session(&self) {
        self.drop_warm().await;
        *self.compute.lock().unwrap_or_else(|p| p.into_inner()) = None;
        *self.session.write().await = None;
        *self.client.write().await = None;
        self.queue.write().await.clear();
    }

    /// Stop any background warm-up and end its sidecar. A warm sidecar is
    /// session-scoped like everything else here, so it never outlives the
    /// session that made it. Aborting a still-running warm-up drops the
    /// sidecar inside it, and `kill_on_drop` ends the process.
    pub async fn drop_warm(&self) {
        if let Some(handle) = self.warm.lock().await.take() {
            if handle.is_finished() {
                if let Ok(Some(sidecar)) = handle.await {
                    sidecar.shutdown().await;
                }
            } else {
                handle.abort();
            }
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

//! Shared Tauri desktop application state coordinating the vault manager and idle watchdog.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use finnca_core::FinncaError;
use finnca_vault::fs_perms::normalize_path_for_comparison;
use finnca_vault::{
    SessionWatchdog, VaultManager, VaultPaths, VaultSessionInfo, VaultSettings, WatchdogLockCause,
};
use tauri::{AppHandle, Runtime};
use tauri_specta::Event;

use crate::events::{LockReason, ScheduledDueNotice, SessionTimeoutWarning, VaultLocked};

const WATCHDOG_WARNING_LEAD: Duration = Duration::from_secs(30);
const MAX_PATH_GRANTS_PER_KIND: usize = 32;

#[derive(Debug, Clone, Copy)]
enum PathGrantKind {
    Read,
    Write,
    Dir,
}

#[derive(Debug, Default)]
struct DialogPathGrants {
    readable: VecDeque<PathBuf>,
    writable: VecDeque<PathBuf>,
    directories: VecDeque<PathBuf>,
}

impl DialogPathGrants {
    fn queue_mut(&mut self, kind: PathGrantKind) -> &mut VecDeque<PathBuf> {
        match kind {
            PathGrantKind::Read => &mut self.readable,
            PathGrantKind::Write => &mut self.writable,
            PathGrantKind::Dir => &mut self.directories,
        }
    }

    fn queue(&self, kind: PathGrantKind) -> &VecDeque<PathBuf> {
        match kind {
            PathGrantKind::Read => &self.readable,
            PathGrantKind::Write => &self.writable,
            PathGrantKind::Dir => &self.directories,
        }
    }

    fn grant(&mut self, kind: PathGrantKind, path: PathBuf) {
        let queue = self.queue_mut(kind);
        if let Some(pos) = queue.iter().position(|existing| existing == &path) {
            queue.remove(pos);
        } else if queue.len() >= MAX_PATH_GRANTS_PER_KIND {
            queue.pop_front();
        }
        queue.push_back(path);
    }

    fn contains(&self, kind: PathGrantKind, path: &Path) -> bool {
        self.queue(kind).iter().any(|existing| existing == path)
    }

    fn clear(&mut self) {
        self.readable.clear();
        self.writable.clear();
        self.directories.clear();
    }
}

/// Thread-safe desktop application state managed by Tauri.
#[derive(Debug, Clone)]
pub struct AppState {
    paths: VaultPaths,
    manager: Arc<Mutex<VaultManager>>,
    watchdog: Arc<Mutex<SessionWatchdog>>,
    path_grants: Arc<Mutex<DialogPathGrants>>,
    session_generation: Arc<AtomicU64>,
    unlocked_flag: Arc<AtomicBool>,
    lock_on_minimize: Arc<AtomicBool>,
    lock_on_suspend: Arc<AtomicBool>,
}

impl AppState {
    /// Initializes [`AppState`] with a [`VaultManager`] bound to a single `app_data_dir`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `app_data_dir` cannot be initialized or the
    /// local vault registry is malformed.
    pub fn new(app_data_dir: PathBuf) -> Result<Self, FinncaError> {
        let manager = VaultManager::new(app_data_dir)?;
        Ok(Self::from_manager(manager))
    }

    /// Initializes [`AppState`] with a [`VaultManager`] using OS-native [`VaultPaths`].
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if required directories cannot be initialized or
    /// the local vault registry is malformed.
    pub fn with_paths(paths: VaultPaths) -> Result<Self, FinncaError> {
        let manager = VaultManager::new_with_paths(paths)?;
        Ok(Self::from_manager(manager))
    }

    /// Wraps an existing [`VaultManager`] instance inside [`AppState`].
    #[must_use]
    pub fn from_manager(manager: VaultManager) -> Self {
        let paths = manager.paths().clone();
        let unlocked = manager.is_unlocked();
        Self {
            paths,
            manager: Arc::new(Mutex::new(manager)),
            watchdog: Arc::new(Mutex::new(SessionWatchdog::new())),
            path_grants: Arc::new(Mutex::new(DialogPathGrants::default())),
            session_generation: Arc::new(AtomicU64::new(0)),
            unlocked_flag: Arc::new(AtomicBool::new(unlocked)),
            lock_on_minimize: Arc::new(AtomicBool::new(false)),
            lock_on_suspend: Arc::new(AtomicBool::new(true)),
        }
    }

    /// Synchronizes security behavior flags for lock-on-minimize and lock-on-suspend checks.
    pub fn sync_security_preferences(&self, settings: &VaultSettings) {
        self.lock_on_minimize
            .store(settings.lock_on_minimize, Ordering::Release);
        self.lock_on_suspend
            .store(settings.lock_on_suspend, Ordering::Release);
    }

    /// Updates the lock-free unlocked indicator after switch or delete transitions.
    pub fn mark_locked(&self) {
        self.unlocked_flag.store(false, Ordering::Release);
        self.clear_path_grants();
    }

    fn grant_path(&self, kind: PathGrantKind, path: &Path) {
        let normalized = normalize_path_for_comparison(path);
        let mut grants = self
            .path_grants
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        grants.grant(kind, normalized);
    }

    fn verify_path(
        &self,
        kind: PathGrantKind,
        path: &Path,
        empty_msg: &str,
        denied_msg: &str,
    ) -> Result<PathBuf, FinncaError> {
        if path.as_os_str().is_empty() {
            return Err(FinncaError::StorageError {
                message: empty_msg.to_string(),
            });
        }
        let normalized = normalize_path_for_comparison(path);
        let grants = self
            .path_grants
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if grants.contains(kind, &normalized) {
            Ok(normalized)
        } else {
            Err(FinncaError::StorageError {
                message: denied_msg.to_string(),
            })
        }
    }

    /// Authorizes a filesystem path selected via a native open-file dialog for reading.
    pub fn grant_read_path(&self, path: &Path) {
        self.grant_path(PathGrantKind::Read, path);
    }

    /// Authorizes a filesystem path selected via a native save-file dialog for writing.
    pub fn grant_write_path(&self, path: &Path) {
        self.grant_path(PathGrantKind::Write, path);
    }

    /// Authorizes a directory path selected via a native folder picker dialog.
    pub fn grant_dir_path(&self, path: &Path) {
        self.grant_path(PathGrantKind::Dir, path);
    }

    /// Verifies that `path` was explicitly authorized by a native open-file dialog in this session.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the path is empty or was not selected via dialog.
    pub fn verify_read_path(&self, path: &Path) -> Result<PathBuf, FinncaError> {
        self.verify_path(
            PathGrantKind::Read,
            path,
            "Source file path cannot be empty",
            "File read denied: select the source file through the native file dialog",
        )
    }

    /// Verifies that `path` was explicitly authorized by a native save-file dialog in this session.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the path is empty or was not selected via dialog.
    pub fn verify_write_path(&self, path: &Path) -> Result<PathBuf, FinncaError> {
        self.verify_path(
            PathGrantKind::Write,
            path,
            "Destination file path cannot be empty",
            "File write denied: select the destination through the native save dialog",
        )
    }

    /// Verifies that `path` was explicitly authorized by a native folder picker dialog in this session.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the path is empty or was not selected via dialog.
    pub fn verify_dir_path(&self, path: &Path) -> Result<PathBuf, FinncaError> {
        self.verify_path(
            PathGrantKind::Dir,
            path,
            "Directory path cannot be empty",
            "Directory access denied: select the folder through the native folder dialog",
        )
    }

    /// Revokes all dialog-issued filesystem grants (called whenever the session locks).
    pub fn clear_path_grants(&self) {
        let mut grants = self
            .path_grants
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        grants.clear();
    }

    /// Returns the resolved [`VaultPaths`] used by this application instance.
    #[must_use]
    pub const fn paths(&self) -> &VaultPaths {
        &self.paths
    }

    /// Executes a synchronous [`VaultManager`] operation on Tokio's blocking thread pool.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the manager mutex is poisoned or the blocking
    /// task fails to join, or propagates the error returned by `operation`.
    pub async fn run_vault<F, T>(&self, operation: F) -> Result<T, FinncaError>
    where
        F: FnOnce(&mut VaultManager) -> Result<T, FinncaError> + Send + 'static,
        T: Send + 'static,
    {
        let manager = Arc::clone(&self.manager);
        let unlocked_flag = Arc::clone(&self.unlocked_flag);
        let outcome = tokio::task::spawn_blocking(move || {
            let mut guard = manager.lock().map_err(|_| FinncaError::StorageError {
                message: "Vault manager mutex poisoned".to_string(),
            })?;
            let result = operation(&mut guard);
            let is_unlocked = guard.is_unlocked();
            unlocked_flag.store(is_unlocked, Ordering::Release);
            Ok::<(Result<T, FinncaError>, bool), FinncaError>((result, is_unlocked))
        })
        .await
        .map_err(|err| FinncaError::StorageError {
            message: format!("Vault worker task failed: {err}"),
        })??;

        if outcome.1 && outcome.0.is_ok() {
            self.heartbeat();
        }
        outcome.0
    }

    /// Runs a vault activation operation (`create`, `register`, or `unlock`), invalidates any
    /// previous session's watchdog atomically, and starts the new session's idle watchdog.
    ///
    /// # Errors
    ///
    /// Propagates any [`FinncaError`] returned by `operation` or blocking worker failure.
    pub async fn activate_session<R, F>(
        &self,
        app: AppHandle<R>,
        operation: F,
    ) -> Result<VaultSessionInfo, FinncaError>
    where
        R: Runtime,
        F: FnOnce(&mut VaultManager) -> Result<VaultSessionInfo, FinncaError> + Send + 'static,
    {
        let manager = Arc::clone(&self.manager);
        let generation = Arc::clone(&self.session_generation);
        let (session, due_scheduled_count) = tokio::task::spawn_blocking(move || {
            let mut guard = manager.lock().map_err(|_| FinncaError::StorageError {
                message: "Vault manager mutex poisoned".to_string(),
            })?;
            let info = operation(&mut guard)?;
            let _ = guard.run_auto_post_due_scheduled(None);
            let due_count = guard.count_due_scheduled(None).unwrap_or(0);
            generation.fetch_add(1, Ordering::SeqCst);
            Ok::<(VaultSessionInfo, u32), FinncaError>((info, due_count))
        })
        .await
        .map_err(|err| FinncaError::StorageError {
            message: format!("Vault worker task failed: {err}"),
        })??;

        self.unlocked_flag.store(true, Ordering::Release);
        self.sync_security_preferences(&session.settings);
        self.start_watchdog_for_session(
            app.clone(),
            session.timeout_seconds,
            session.settings.lock_on_suspend,
        );
        log::info!(
            "Vault session activated (timeout_seconds={}, due_scheduled={due_scheduled_count})",
            session.timeout_seconds
        );
        if due_scheduled_count > 0 {
            let _ = ScheduledDueNotice {
                count: due_scheduled_count,
            }
            .emit(&app);
        }
        Ok(session)
    }

    /// Stops any previous watchdog and starts a new idle + suspend timer for `timeout_seconds`.
    ///
    /// Emits [`SessionTimeoutWarning`] with a 30-second lead and locks the active vault while
    /// emitting [`VaultLocked`] upon expiration or OS sleep drift.
    pub fn start_watchdog_for_session<R: Runtime>(
        &self,
        app: AppHandle<R>,
        timeout_seconds: u32,
        lock_on_suspend: bool,
    ) {
        let generation = self.session_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let timeout = Duration::from_secs(u64::from(timeout_seconds));

        let warning_app = app.clone();
        let warning_generation = Arc::clone(&self.session_generation);

        let lock_app = app;
        let lock_manager = Arc::clone(&self.manager);
        let lock_generation = Arc::clone(&self.session_generation);
        let lock_unlocked_flag = Arc::clone(&self.unlocked_flag);
        let lock_path_grants = Arc::clone(&self.path_grants);

        let mut watchdog = self.watchdog.lock().unwrap_or_else(PoisonError::into_inner);
        watchdog.start(
            timeout,
            WATCHDOG_WARNING_LEAD,
            lock_on_suspend,
            move |seconds_remaining| {
                if warning_generation.load(Ordering::SeqCst) != generation {
                    return;
                }
                let _ = SessionTimeoutWarning { seconds_remaining }.emit(&warning_app);
            },
            move |cause| {
                let manager = Arc::clone(&lock_manager);
                let generation_ref = Arc::clone(&lock_generation);
                let unlocked_ref = Arc::clone(&lock_unlocked_flag);
                let grants_ref = Arc::clone(&lock_path_grants);
                let app_ref = lock_app.clone();
                let reason = match cause {
                    WatchdogLockCause::Timeout => LockReason::Timeout,
                    WatchdogLockCause::SystemSuspend => LockReason::SystemSuspend,
                };
                tokio::task::spawn_blocking(move || {
                    let mut guard = manager.lock().unwrap_or_else(PoisonError::into_inner);
                    if generation_ref.load(Ordering::SeqCst) != generation || !guard.is_unlocked() {
                        return;
                    }
                    guard.lock_vault();
                    unlocked_ref.store(false, Ordering::Release);
                    grants_ref
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .clear();
                    drop(guard);
                    log::info!("Vault auto-locked: {reason:?}");
                    let _ = VaultLocked { reason }.emit(&app_ref);
                });
            },
        );
    }

    /// Stops any active watchdog timer and invalidates callbacks from prior sessions.
    pub fn stop_watchdog(&self) {
        self.session_generation.fetch_add(1, Ordering::SeqCst);
        let mut watchdog = self.watchdog.lock().unwrap_or_else(PoisonError::into_inner);
        watchdog.stop();
    }

    /// Stops the watchdog, locks the vault immediately on the current thread, and emits [`VaultLocked`].
    pub fn lock_with_reason<R: Runtime>(&self, app: &AppHandle<R>, reason: LockReason) {
        self.stop_watchdog();
        self.unlocked_flag.store(false, Ordering::Release);
        self.clear_path_grants();
        {
            let mut manager = self.manager.lock().unwrap_or_else(PoisonError::into_inner);
            manager.lock_vault();
        }
        log::info!("Vault locked: {reason:?}");
        let _ = VaultLocked { reason }.emit(app);
    }

    /// Stops the watchdog, locks and checkpoints the vault on the blocking thread pool, and emits [`VaultLocked`].
    pub async fn lock_with_reason_async<R: Runtime>(&self, app: &AppHandle<R>, reason: LockReason) {
        self.stop_watchdog();
        self.unlocked_flag.store(false, Ordering::Release);
        self.clear_path_grants();
        let manager = Arc::clone(&self.manager);
        let _ = tokio::task::spawn_blocking(move || {
            let mut guard = manager.lock().unwrap_or_else(PoisonError::into_inner);
            guard.lock_vault();
        })
        .await;
        log::info!("Vault locked asynchronously: {reason:?}");
        let _ = VaultLocked { reason }.emit(app);
    }

    /// Locks the active vault off the GUI thread when a session is unlocked and `lock_on_minimize` is enabled.
    pub fn lock_if_minimize_enabled<R: Runtime>(&self, app: &AppHandle<R>) {
        if !self.unlocked_flag.load(Ordering::Acquire)
            || !self.lock_on_minimize.load(Ordering::Acquire)
        {
            return;
        }
        self.stop_watchdog();
        self.unlocked_flag.store(false, Ordering::Release);
        self.clear_path_grants();
        log::info!("Vault locked on window minimize");
        let app_handle = app.clone();
        let manager = Arc::clone(&self.manager);
        std::mem::drop(tauri::async_runtime::spawn(async move {
            let _ = tokio::task::spawn_blocking(move || {
                let mut guard = manager.lock().unwrap_or_else(PoisonError::into_inner);
                guard.lock_vault();
            })
            .await;
            let _ = VaultLocked {
                reason: LockReason::Manual,
            }
            .emit(&app_handle);
        }));
    }

    /// Locks the active vault immediately before host OS suspend when `lock_on_suspend` is enabled.
    pub fn lock_if_suspend_enabled<R: Runtime>(&self, app: &AppHandle<R>) {
        if !self.unlocked_flag.load(Ordering::Acquire)
            || !self.lock_on_suspend.load(Ordering::Acquire)
        {
            return;
        }
        self.lock_with_reason(app, LockReason::SystemSuspend);
    }

    /// Checkpoints and locks any unlocked vault cleanly when the application window closes.
    pub fn lock_on_close(&self) {
        if !self.unlocked_flag.load(Ordering::Acquire) {
            return;
        }
        self.stop_watchdog();
        self.unlocked_flag.store(false, Ordering::Release);
        self.clear_path_grants();
        let mut manager = self.manager.lock().unwrap_or_else(PoisonError::into_inner);
        manager.lock_vault();
        log::info!("Vault locked on application close");
    }

    /// Resets the idle timeout countdown on user or IPC activity.
    pub fn heartbeat(&self) {
        let watchdog = self.watchdog.lock().unwrap_or_else(PoisonError::into_inner);
        watchdog.heartbeat();
    }

    /// Returns `true` when a vault session is currently unlocked.
    #[must_use]
    pub fn is_unlocked(&self) -> bool {
        self.unlocked_flag.load(Ordering::Acquire)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use finnca_core::StarterTemplate;
    use finnca_vault::crypto::KdfParams;
    use finnca_vault::{CreateVaultInput, VaultManager};
    use tauri_specta::{Builder, Event, collect_events};
    use tempfile::tempdir;

    use super::AppState;
    use crate::events::{
        LedgerMutated, LockReason, ScheduledDueNotice, SessionTimeoutWarning, VaultLocked,
    };

    fn create_test_app_with_events() -> Result<tauri::App<tauri::test::MockRuntime>, String> {
        let app = tauri::test::mock_app();
        let specta = Builder::<tauri::test::MockRuntime>::new().events(collect_events![
            VaultLocked,
            SessionTimeoutWarning,
            LedgerMutated,
            ScheduledDueNotice,
        ]);
        specta.mount_events(&app).map_err(|err| err.to_string())?;
        Ok(app)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn lock_with_reason_and_minimize_guard_emit_vault_locked()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let manager =
            VaultManager::with_kdf_params(dir.path().to_path_buf(), KdfParams::fast_for_tests())?;
        let state = AppState::from_manager(manager);
        let app = create_test_app_with_events()?;

        let reasons = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&reasons);
        VaultLocked::listen(&app, move |event| {
            if let Ok(mut guard) = recorded.lock() {
                guard.push(event.payload.reason);
            }
        });

        let session = state
            .activate_session(app.handle().clone(), |mgr| {
                mgr.create_vault(CreateVaultInput {
                    name: "Desktop State Test".to_string(),
                    password: "correct-horse-battery".to_string(),
                    confirm_password: "correct-horse-battery".to_string(),
                    base_currency: "USD".to_string(),
                    template: StarterTemplate::StandardUniversal,
                    custom_dir: None,
                })
            })
            .await?;
        assert!(state.is_unlocked());
        assert_eq!(session.base_currency, "USD");

        // Minimize lock defaults to disabled, so the session must stay open.
        state.lock_if_minimize_enabled(app.handle());
        assert!(state.is_unlocked());

        let updated = state
            .run_vault(|mgr| {
                let mut settings = mgr.get_settings()?;
                settings.lock_on_minimize = true;
                mgr.update_settings(settings)
            })
            .await?;
        state.sync_security_preferences(&updated);

        state.lock_if_minimize_enabled(app.handle());
        let lock_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while state.is_unlocked() || reasons.lock().is_ok_and(|g| g.is_empty()) {
            assert!(
                tokio::time::Instant::now() < lock_deadline,
                "timed out waiting for async minimize lock"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!state.is_unlocked());

        // Locking when already locked should not panic; explicit manual lock emits Manual.
        state.lock_with_reason(app.handle(), LockReason::Manual);
        state.stop_watchdog();

        let captured = reasons.lock().map_err(|_| "reasons lock poisoned")?.clone();
        assert_eq!(captured, vec![LockReason::Manual, LockReason::Manual]);

        Ok(())
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn watchdog_timeout_emits_warning_and_locks_vault()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let manager =
            VaultManager::with_kdf_params(dir.path().to_path_buf(), KdfParams::fast_for_tests())?;
        let state = AppState::from_manager(manager);
        let app = create_test_app_with_events()?;

        let warnings = Arc::new(Mutex::new(Vec::new()));
        let warnings_rec = Arc::clone(&warnings);
        SessionTimeoutWarning::listen(&app, move |event| {
            if let Ok(mut guard) = warnings_rec.lock() {
                guard.push(event.payload.seconds_remaining);
            }
        });

        let lock_reasons = Arc::new(Mutex::new(Vec::new()));
        let lock_rec = Arc::clone(&lock_reasons);
        VaultLocked::listen(&app, move |event| {
            if let Ok(mut guard) = lock_rec.lock() {
                guard.push(event.payload.reason);
            }
        });

        state
            .run_vault(|mgr| {
                mgr.create_vault(CreateVaultInput {
                    name: "Timeout Vault".to_string(),
                    password: "correct-horse-battery".to_string(),
                    confirm_password: "correct-horse-battery".to_string(),
                    base_currency: "USD".to_string(),
                    template: StarterTemplate::StandardUniversal,
                    custom_dir: None,
                })
            })
            .await?;
        assert!(state.is_unlocked());

        state.grant_write_path(&dir.path().join("timeout-export.csv"));
        state.start_watchdog_for_session(app.handle().clone(), 1, true);

        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        loop {
            if !state.is_unlocked() {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for watchdog lock"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }

        // Allow event dispatch callbacks to complete.
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            state
                .verify_write_path(&dir.path().join("timeout-export.csv"))
                .is_err(),
            "watchdog auto-lock must revoke dialog path grants"
        );

        let captured_warnings = warnings
            .lock()
            .map_err(|_| "warnings lock poisoned")?
            .clone();
        let captured_locks = lock_reasons
            .lock()
            .map_err(|_| "lock reasons poisoned")?
            .clone();

        assert!(
            !captured_warnings.is_empty(),
            "expected at least one SessionTimeoutWarning event"
        );
        assert_eq!(captured_locks, vec![LockReason::Timeout]);

        Ok(())
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn unlock_emits_scheduled_due_notice_when_entries_are_due()
    -> Result<(), Box<dyn std::error::Error>> {
        use finnca_core::{AccountType, QuickEntryKind};
        use finnca_vault::{
            AccountFilter, RecurrenceFrequency, ScheduledEntryTemplate, UpsertScheduledInput,
        };

        let dir = tempdir()?;
        let manager =
            VaultManager::with_kdf_params(dir.path().to_path_buf(), KdfParams::fast_for_tests())?;
        let state = AppState::from_manager(manager);
        let app = create_test_app_with_events()?;

        let notices = Arc::new(Mutex::new(Vec::<u32>::new()));
        let notices_rec = Arc::clone(&notices);
        ScheduledDueNotice::listen(&app, move |event| {
            if let Ok(mut guard) = notices_rec.lock() {
                guard.push(event.payload.count);
            }
        });

        let session = state
            .activate_session(app.handle().clone(), |mgr| {
                mgr.create_vault(CreateVaultInput {
                    name: "Due Notice Vault".to_string(),
                    password: "correct-horse-battery".to_string(),
                    confirm_password: "correct-horse-battery".to_string(),
                    base_currency: "USD".to_string(),
                    template: StarterTemplate::StandardUniversal,
                    custom_dir: None,
                })
            })
            .await?;

        let vault_id = session.vault_id.clone();
        state
            .run_vault(|mgr| {
                let accounts = mgr.list_accounts(&AccountFilter::default())?;
                let bank = accounts
                    .iter()
                    .find(|a| a.account_type == AccountType::Asset)
                    .ok_or_else(|| finnca_core::FinncaError::AccountNotFound {
                        id: "asset".to_string(),
                    })?;
                let exp = accounts
                    .iter()
                    .find(|a| a.account_type == AccountType::Expense)
                    .ok_or_else(|| finnca_core::FinncaError::AccountNotFound {
                        id: "expense".to_string(),
                    })?;
                mgr.upsert_scheduled(UpsertScheduledInput {
                    id: None,
                    title: "Overdue Utility".to_string(),
                    frequency: RecurrenceFrequency::Monthly,
                    next_due_date: "2020-01-01".to_string(),
                    template: ScheduledEntryTemplate {
                        kind: QuickEntryKind::Expense,
                        description: "Utility".to_string(),
                        payee: "Grid Co".to_string(),
                        from_account_id: bank.id.clone(),
                        to_account_id: exp.id.clone(),
                        amount_expression: "45.00".to_string(),
                        currency_code: Some("USD".to_string()),
                        tags: Vec::new(),
                    },
                    auto_post: false,
                    is_active: true,
                    anchor_day: None,
                    end_date: None,
                })
            })
            .await?;

        state.lock_with_reason(app.handle(), LockReason::Manual);
        state
            .activate_session(app.handle().clone(), move |mgr| {
                mgr.unlock_vault(&vault_id, "correct-horse-battery")
            })
            .await?;
        state.stop_watchdog();

        tokio::time::sleep(Duration::from_millis(50)).await;
        let recorded = notices.lock().map_err(|_| "notices lock poisoned")?.clone();
        assert_eq!(recorded, vec![1]);

        Ok(())
    }

    #[test]
    fn dialog_path_grants_enforce_authorization_and_clear_on_lock()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let manager =
            VaultManager::with_kdf_params(dir.path().to_path_buf(), KdfParams::fast_for_tests())?;
        let state = AppState::from_manager(manager);

        let export_file = dir.path().join("report.csv");
        let import_file = dir.path().join("bank.csv");
        let custom_dir = dir.path().join("custom-vaults");
        std::fs::create_dir_all(&custom_dir)?;

        assert!(state.verify_write_path(&export_file).is_err());
        assert!(state.verify_read_path(&import_file).is_err());
        assert!(state.verify_dir_path(&custom_dir).is_err());

        state.grant_write_path(&export_file);
        state.grant_read_path(&import_file);
        state.grant_dir_path(&custom_dir);

        assert!(state.verify_write_path(&export_file).is_ok());
        assert!(state.verify_read_path(&import_file).is_ok());
        assert!(state.verify_dir_path(&custom_dir).is_ok());
        // Read grant does not authorize write and vice versa.
        assert!(state.verify_write_path(&import_file).is_err());
        assert!(state.verify_read_path(&export_file).is_err());
        assert!(state.verify_dir_path(&import_file).is_err());

        // Bounded eviction prevents unbounded grant accumulation over long sessions.
        for idx in 0..40 {
            state.grant_write_path(&dir.path().join(format!("extra-{idx}.csv")));
        }
        assert!(state.verify_write_path(&export_file).is_err());
        assert!(
            state
                .verify_write_path(&dir.path().join("extra-39.csv"))
                .is_ok()
        );

        state.mark_locked();
        assert!(
            state
                .verify_write_path(&dir.path().join("extra-39.csv"))
                .is_err()
        );
        assert!(state.verify_read_path(&import_file).is_err());
        assert!(state.verify_dir_path(&custom_dir).is_err());
        Ok(())
    }
}

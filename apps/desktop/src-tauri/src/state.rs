//! Shared Tauri desktop application state coordinating the vault manager and idle watchdog.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use finnca_core::FinncaError;
use finnca_vault::{SessionWatchdog, VaultManager, VaultSessionInfo};
use tauri::{AppHandle, Runtime};
use tauri_specta::Event;

use crate::events::{LockReason, SessionTimeoutWarning, VaultLocked};

const WATCHDOG_WARNING_LEAD: Duration = Duration::from_secs(30);

/// Thread-safe desktop application state managed by Tauri.
#[derive(Debug, Clone)]
pub struct AppState {
    manager: Arc<Mutex<VaultManager>>,
    watchdog: Arc<Mutex<SessionWatchdog>>,
    session_generation: Arc<AtomicU64>,
}

impl AppState {
    /// Initializes [`AppState`] with a [`VaultManager`] bound to `app_data_dir`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `app_data_dir` cannot be initialized or the
    /// local vault registry is malformed.
    pub fn new(app_data_dir: PathBuf) -> Result<Self, FinncaError> {
        let manager = VaultManager::new(app_data_dir)?;
        Ok(Self::from_manager(manager))
    }

    /// Wraps an existing [`VaultManager`] instance inside [`AppState`].
    #[must_use]
    pub fn from_manager(manager: VaultManager) -> Self {
        Self {
            manager: Arc::new(Mutex::new(manager)),
            watchdog: Arc::new(Mutex::new(SessionWatchdog::new())),
            session_generation: Arc::new(AtomicU64::new(0)),
        }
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
        tokio::task::spawn_blocking(move || {
            let mut guard = manager.lock().map_err(|_| FinncaError::StorageError {
                message: "Vault manager mutex poisoned".to_string(),
            })?;
            operation(&mut guard)
        })
        .await
        .map_err(|err| FinncaError::StorageError {
            message: format!("Vault worker task failed: {err}"),
        })?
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
        let session = tokio::task::spawn_blocking(move || {
            let mut guard = manager.lock().map_err(|_| FinncaError::StorageError {
                message: "Vault manager mutex poisoned".to_string(),
            })?;
            let info = operation(&mut guard)?;
            generation.fetch_add(1, Ordering::SeqCst);
            Ok::<VaultSessionInfo, FinncaError>(info)
        })
        .await
        .map_err(|err| FinncaError::StorageError {
            message: format!("Vault worker task failed: {err}"),
        })??;

        self.start_watchdog_for_session(app, session.timeout_seconds);
        Ok(session)
    }

    /// Stops any previous watchdog and starts a new idle timeout timer for `timeout_seconds`.
    ///
    /// Emits [`SessionTimeoutWarning`] with a 30-second lead and locks the active vault while
    /// emitting [`VaultLocked`] (`LockReason::Timeout`) upon expiration.
    pub fn start_watchdog_for_session<R: Runtime>(&self, app: AppHandle<R>, timeout_seconds: u32) {
        let generation = self.session_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let timeout = Duration::from_secs(u64::from(timeout_seconds));

        let warning_app = app.clone();
        let warning_generation = Arc::clone(&self.session_generation);

        let lock_app = app;
        let lock_manager = Arc::clone(&self.manager);
        let lock_generation = Arc::clone(&self.session_generation);

        let mut watchdog = self.watchdog.lock().unwrap_or_else(PoisonError::into_inner);
        watchdog.start(
            timeout,
            WATCHDOG_WARNING_LEAD,
            move |seconds_remaining| {
                if warning_generation.load(Ordering::SeqCst) != generation {
                    return;
                }
                let _ = SessionTimeoutWarning { seconds_remaining }.emit(&warning_app);
            },
            move || {
                let mut guard = lock_manager.lock().unwrap_or_else(PoisonError::into_inner);
                if lock_generation.load(Ordering::SeqCst) != generation || !guard.is_unlocked() {
                    return;
                }
                guard.lock_vault();
                drop(guard);
                let _ = VaultLocked {
                    reason: LockReason::Timeout,
                }
                .emit(&lock_app);
            },
        );
    }

    /// Stops any active watchdog timer and invalidates callbacks from prior sessions.
    pub fn stop_watchdog(&self) {
        self.session_generation.fetch_add(1, Ordering::SeqCst);
        let mut watchdog = self.watchdog.lock().unwrap_or_else(PoisonError::into_inner);
        watchdog.stop();
    }

    /// Stops the watchdog, locks the vault immediately, and emits [`VaultLocked`].
    pub fn lock_with_reason<R: Runtime>(&self, app: &AppHandle<R>, reason: LockReason) {
        self.stop_watchdog();
        {
            let mut manager = self.manager.lock().unwrap_or_else(PoisonError::into_inner);
            manager.lock_vault();
        }
        let _ = VaultLocked { reason }.emit(app);
    }

    /// Locks the active vault when a session is unlocked and `lock_on_minimize` is enabled.
    pub fn lock_if_minimize_enabled<R: Runtime>(&self, app: &AppHandle<R>) {
        let should_lock = {
            let manager = self.manager.lock().unwrap_or_else(PoisonError::into_inner);
            manager.is_unlocked()
                && manager
                    .get_settings()
                    .is_ok_and(|settings| settings.lock_on_minimize)
        };
        if should_lock {
            self.lock_with_reason(app, LockReason::Manual);
        }
    }

    /// Resets the idle timeout countdown on user or IPC activity.
    pub fn heartbeat(&self) {
        let watchdog = self.watchdog.lock().unwrap_or_else(PoisonError::into_inner);
        watchdog.heartbeat();
    }

    /// Returns `true` when a vault session is currently unlocked.
    #[must_use]
    pub fn is_unlocked(&self) -> bool {
        let manager = self.manager.lock().unwrap_or_else(PoisonError::into_inner);
        manager.is_unlocked()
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
    use crate::events::{LedgerMutated, LockReason, SessionTimeoutWarning, VaultLocked};

    fn create_test_app_with_events() -> Result<tauri::App<tauri::test::MockRuntime>, String> {
        let app = tauri::test::mock_app();
        let specta = Builder::<tauri::test::MockRuntime>::new().events(collect_events![
            VaultLocked,
            SessionTimeoutWarning,
            LedgerMutated,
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
                    template: StarterTemplate::MinimalStarter,
                    custom_dir: None,
                })
            })
            .await?;
        assert!(state.is_unlocked());
        assert_eq!(session.base_currency, "USD");

        // Minimize lock defaults to disabled, so the session must stay open.
        state.lock_if_minimize_enabled(app.handle());
        assert!(state.is_unlocked());

        state
            .run_vault(|mgr| {
                let mut settings = mgr.get_settings()?;
                settings.lock_on_minimize = true;
                mgr.update_settings(settings)
            })
            .await?;

        state.lock_if_minimize_enabled(app.handle());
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
                    template: StarterTemplate::MinimalStarter,
                    custom_dir: None,
                })
            })
            .await?;
        assert!(state.is_unlocked());

        state.start_watchdog_for_session(app.handle().clone(), 1);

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
}

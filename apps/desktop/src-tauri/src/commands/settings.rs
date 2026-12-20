//! Per-vault settings IPC command handlers.

use finnca_core::FinncaError;
use finnca_vault::VaultSettings;
use tauri::{AppHandle, State};

use crate::state::AppState;

/// Loads the active unlocked vault's configuration from encrypted storage.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on read failure.
#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<VaultSettings, FinncaError> {
    state.run_vault(|manager| manager.get_settings()).await
}

/// Validates and persists updated [`VaultSettings`] and restarts the idle watchdog timer.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`], [`FinncaError::CurrencyNotFound`], or
/// [`FinncaError::StorageError`] if validation or persistence fails.
#[tauri::command]
pub async fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: VaultSettings,
) -> Result<VaultSettings, FinncaError> {
    let updated = state
        .run_vault(move |manager| manager.update_settings(settings))
        .await?;
    state.sync_security_preferences(&updated);
    state.start_watchdog_for_session(
        app.clone(),
        updated.timeout_seconds,
        updated.lock_on_suspend,
    );
    super::emit_ledger_mutated(&app, Vec::new(), "settings_updated");
    Ok(updated)
}

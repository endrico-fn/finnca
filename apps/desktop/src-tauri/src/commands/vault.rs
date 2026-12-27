//! Vault lifecycle, authentication, rekeying, integrity, and session heartbeat commands.

use std::path::Path;

use finnca_core::FinncaError;
use finnca_vault::{CreateVaultInput, IntegrityReport, VaultSessionInfo, VaultSummary};
use tauri::{AppHandle, State};
use tauri_specta::Event;
use zeroize::Zeroizing;

use crate::events::{LockReason, VaultLocked};
use crate::state::AppState;

/// Lists all locally registered vaults with dynamic `file_exists` verification.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if vault registry state cannot be read.
#[tauri::command]
pub async fn list_vaults(state: State<'_, AppState>) -> Result<Vec<VaultSummary>, FinncaError> {
    state.run_vault(|manager| manager.list_vaults()).await
}

/// Initializes, seeds, registers, and unlocks a new encrypted `.finnca` vault.
///
/// # Errors
///
/// Returns [`FinncaError`] if validation, key derivation, migration, or persistence fails.
#[tauri::command]
pub async fn create_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    mut input: CreateVaultInput,
) -> Result<VaultSessionInfo, FinncaError> {
    if let Some(raw_dir) = input
        .custom_dir
        .as_deref()
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
    {
        let verified_dir = state.verify_dir_path(Path::new(raw_dir))?;
        input.custom_dir = Some(verified_dir.to_string_lossy().into_owned());
    }
    state
        .activate_session(app, move |manager| manager.create_vault(input))
        .await
}

/// Registers an existing portable `.finnca` file into the local registry and unlocks it.
///
/// # Errors
///
/// Returns [`FinncaError`] if the file is missing, passphrase fails verification, or
/// registration conflicts with an existing vault name or path.
#[tauri::command]
pub async fn register_existing_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    file_path: String,
    password: String,
) -> Result<VaultSessionInfo, FinncaError> {
    let password = Zeroizing::new(password);
    let verified_path = state.verify_read_path(Path::new(file_path.trim()))?;
    state
        .activate_session(app, move |manager| {
            manager.register_existing_vault(name, verified_path, &password)
        })
        .await
}

/// Unlocks a registered vault by verifying `password` and starting its idle timeout watchdog.
///
/// # Errors
///
/// Returns [`FinncaError::VaultNotFound`], [`FinncaError::InvalidPassphrase`], or
/// [`FinncaError::StorageError`] if unlocking fails.
#[tauri::command]
pub async fn unlock_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: String,
    password: String,
) -> Result<VaultSessionInfo, FinncaError> {
    let password = Zeroizing::new(password);
    state
        .activate_session(app, move |manager| {
            manager.unlock_vault(&vault_id, &password)
        })
        .await
}

/// Manually locks the currently active vault session and emits [`VaultLocked`].
///
/// # Errors
///
/// Currently infallible; returns [`FinncaError`] only to keep a uniform IPC result contract.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn lock_vault(app: AppHandle, state: State<'_, AppState>) -> Result<(), FinncaError> {
    state.lock_with_reason_async(&app, LockReason::Manual).await;
    Ok(())
}

/// Switches the active registry pointer to `vault_id`, locking any open vault session.
///
/// # Errors
///
/// Returns [`FinncaError::VaultNotFound`] or [`FinncaError::StorageError`] if switching fails.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn switch_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: String,
) -> Result<VaultSummary, FinncaError> {
    let (summary, was_unlocked) = state
        .run_vault(move |manager| {
            let was_unlocked = manager.is_unlocked();
            let summary = manager.switch_vault(&vault_id)?;
            Ok((summary, was_unlocked))
        })
        .await?;

    if was_unlocked {
        state.stop_watchdog();
        state.mark_locked();
        let _ = VaultLocked {
            reason: LockReason::Switched,
        }
        .emit(&app);
    }

    Ok(summary)
}

/// Permanently deletes a registered vault file and its registry entry after confirmation.
///
/// # Errors
///
/// Returns [`FinncaError`] if confirmation fails, password is wrong, or file deletion fails.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: String,
    password: String,
    confirm_name: String,
) -> Result<(), FinncaError> {
    let password = Zeroizing::new(password);
    let deleted_active = state
        .run_vault(move |manager| {
            let was_active_unlocked = manager.active_vault_id() == Some(vault_id.as_str());
            manager.delete_vault(&vault_id, &password, &confirm_name)?;
            Ok(was_active_unlocked)
        })
        .await?;

    if deleted_active {
        state.stop_watchdog();
        state.mark_locked();
        let _ = VaultLocked {
            reason: LockReason::Deleted,
        }
        .emit(&app);
    }

    Ok(())
}

/// Re-encrypts the active unlocked vault with a fresh salt and `new_password`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`], [`FinncaError::InvalidPassword`],
/// [`FinncaError::InvalidPassphrase`], or [`FinncaError::StorageError`].
#[tauri::command]
pub async fn rekey_vault(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
    confirm_new_password: String,
) -> Result<(), FinncaError> {
    let current_password = Zeroizing::new(current_password);
    let new_password = Zeroizing::new(new_password);
    let confirm_new_password = Zeroizing::new(confirm_new_password);
    state
        .run_vault(move |manager| {
            manager.rekey_active_vault(&current_password, &new_password, &confirm_new_password)
        })
        .await?;

    state.heartbeat();
    Ok(())
}

/// Records user or UI activity to reset the idle auto-lock countdown.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if the vault session is currently locked.
#[tauri::command]
#[allow(clippy::unused_async)]
pub async fn heartbeat_activity(state: State<'_, AppState>) -> Result<(), FinncaError> {
    if !state.is_unlocked() {
        return Err(FinncaError::VaultLocked);
    }
    state.heartbeat();
    Ok(())
}

/// Executes `SQLCipher` HMAC and `SQLite` B-tree integrity checks on the active vault.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on failure.
#[tauri::command]
pub async fn audit_vault_integrity(
    state: State<'_, AppState>,
) -> Result<IntegrityReport, FinncaError> {
    state.run_vault(|manager| manager.audit_integrity()).await
}

/// Renames a registered vault in the local vault registry.
///
/// # Errors
///
/// Returns [`FinncaError::VaultNotFound`] or [`FinncaError::StorageError`] on duplicate/blank names.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn rename_vault(
    state: State<'_, AppState>,
    vault_id: String,
    new_name: String,
) -> Result<VaultSummary, FinncaError> {
    state
        .run_vault(move |manager| manager.rename_vault(&vault_id, &new_name))
        .await
}

/// Returns newest-first immutable audit log entries from the unlocked vault.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on read errors.
#[tauri::command]
pub async fn list_audit_logs(
    state: State<'_, AppState>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<finnca_vault::AuditLogPage, FinncaError> {
    state
        .run_vault(move |manager| manager.list_audit_logs(limit, offset))
        .await
}

/// Computes compact vault status telemetry (books balanced, account/entry counts, due scheduled items).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on read errors.
#[tauri::command]
pub async fn get_vault_telemetry(
    state: State<'_, AppState>,
) -> Result<finnca_vault::VaultTelemetry, FinncaError> {
    state
        .run_vault(|manager| manager.get_vault_telemetry())
        .await
}

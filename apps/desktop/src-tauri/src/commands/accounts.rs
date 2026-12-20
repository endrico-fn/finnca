//! Chart of accounts IPC command handlers.

use finnca_core::FinncaError;
use finnca_vault::{
    AccountDetail, AccountFilter, AccountListItem, AccountRegisterFilter, AccountRegisterResponse,
    CreateAccountInput, UpdateAccountInput,
};
use tauri::{AppHandle, State};

use crate::state::AppState;

use super::emit_ledger_mutated;

const DEFAULT_RECENT_POSTINGS_LIMIT: u32 = 50;

/// Lists accounts in the active unlocked vault matching `filter`, with native balances.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates currency, FX, or storage errors.
#[tauri::command]
pub async fn list_accounts(
    state: State<'_, AppState>,
    filter: AccountFilter,
) -> Result<Vec<AccountListItem>, FinncaError> {
    state
        .run_vault(move |manager| manager.list_accounts(&filter))
        .await
}

/// Fetches metadata, balances, and recent postings for `account_id` (default limit `50`).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::AccountNotFound`] if the account
/// does not exist, or propagates currency, FX, or storage errors.
#[tauri::command]
pub async fn get_account_detail(
    state: State<'_, AppState>,
    account_id: String,
    recent_limit: Option<u32>,
) -> Result<AccountDetail, FinncaError> {
    let limit = recent_limit.unwrap_or(DEFAULT_RECENT_POSTINGS_LIMIT);
    state
        .run_vault(move |manager| manager.get_account_detail(&account_id, limit))
        .await
}

/// Fetches a checkbook-style register for `account_id` with exact chronological per-currency
/// running balances, reconciliation summaries, and inline split details.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::AccountNotFound`] if the account
/// does not exist, or propagates currency, FX, or storage errors.
#[tauri::command]
pub async fn get_account_register(
    state: State<'_, AppState>,
    account_id: String,
    filter: AccountRegisterFilter,
) -> Result<AccountRegisterResponse, FinncaError> {
    state
        .run_vault(move |manager| manager.get_account_register(&account_id, &filter))
        .await
}

/// Creates a new account in the active vault and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates path, currency, period-lock,
/// expression, or storage validation errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn create_account(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateAccountInput,
) -> Result<AccountListItem, FinncaError> {
    let created = state
        .run_vault(move |manager| manager.create_account(input))
        .await?;
    emit_ledger_mutated(&app, vec![created.id.clone()], "account_created");
    Ok(created)
}

/// Renames or updates an existing non-system account and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::AccountNotFound`] if missing,
/// or propagates path collision or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn update_account(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpdateAccountInput,
) -> Result<AccountListItem, FinncaError> {
    let updated = state
        .run_vault(move |manager| manager.update_account(input))
        .await?;
    emit_ledger_mutated(&app, vec![updated.id.clone()], "account_updated");
    Ok(updated)
}

/// Archives or restores a non-system account and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::AccountNotFound`] if missing,
/// or propagates validation or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn archive_account(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    archived: bool,
    cascade_children: Option<bool>,
) -> Result<AccountListItem, FinncaError> {
    let cascade = cascade_children.unwrap_or(false);
    let updated = state
        .run_vault(move |manager| {
            manager.archive_account_with_options(&account_id, archived, cascade)
        })
        .await?;
    let mutation_kind = if archived {
        "account_archived"
    } else {
        "account_restored"
    };
    emit_ledger_mutated(&app, vec![updated.id.clone()], mutation_kind);
    Ok(updated)
}

/// Permanently deletes an unused non-system account and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::AccountNotFound`] if missing,
/// [`FinncaError::InvalidAccountPath`] if system-managed, [`FinncaError::AccountInUse`] if any
/// posting, reconciliation, scheduled entry, or automation rule references the account, or
/// [`FinncaError::StorageError`] on persistence failures.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_account(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<(), FinncaError> {
    let target_id = account_id.clone();
    state
        .run_vault(move |manager| manager.delete_account(&target_id))
        .await?;
    emit_ledger_mutated(&app, vec![account_id], "account_deleted");
    Ok(())
}

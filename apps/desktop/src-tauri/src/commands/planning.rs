//! Prefix-based path budget and recurring scheduled entry IPC handlers.

use finnca_core::FinncaError;
use finnca_vault::{
    BudgetProgressItem, LedgerEntryDetail, ScheduledEntryItem, UpsertBudgetInput,
    UpsertScheduledInput,
};
use tauri::{AppHandle, State};

use crate::state::AppState;

use super::{collect_unique_accounts, emit_ledger_mutated};

/// Lists all budgets with utilization, rollover carry, and threshold status as of `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn list_budgets(
    state: State<'_, AppState>,
    as_of_date: Option<String>,
) -> Result<Vec<BudgetProgressItem>, FinncaError> {
    state
        .run_vault(move |manager| manager.list_budgets(as_of_date.as_deref()))
        .await
}

/// Creates or updates a prefix-based budget and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates validation or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn upsert_budget(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpsertBudgetInput,
) -> Result<BudgetProgressItem, FinncaError> {
    let saved = state
        .run_vault(move |manager| manager.upsert_budget(input))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "budget_saved");
    Ok(saved)
}

/// Deletes a budget by `budget_id` and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if missing.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_budget(
    app: AppHandle,
    state: State<'_, AppState>,
    budget_id: String,
) -> Result<(), FinncaError> {
    state
        .run_vault(move |manager| manager.delete_budget(&budget_id))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "budget_deleted");
    Ok(())
}

/// Lists all scheduled recurring entries with due-status telemetry relative to `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date or storage errors.
#[tauri::command]
pub async fn list_scheduled(
    state: State<'_, AppState>,
    as_of_date: Option<String>,
) -> Result<Vec<ScheduledEntryItem>, FinncaError> {
    state
        .run_vault(move |manager| manager.list_scheduled(as_of_date.as_deref()))
        .await
}

/// Creates or updates a scheduled recurring entry and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates validation or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn upsert_scheduled(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpsertScheduledInput,
) -> Result<ScheduledEntryItem, FinncaError> {
    let saved = state
        .run_vault(move |manager| manager.upsert_scheduled(input))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "scheduled_saved");
    Ok(saved)
}

/// Deletes a scheduled entry by `scheduled_id` and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if missing.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_scheduled(
    app: AppHandle,
    state: State<'_, AppState>,
    scheduled_id: String,
) -> Result<(), FinncaError> {
    state
        .run_vault(move |manager| manager.delete_scheduled(&scheduled_id))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "scheduled_deleted");
    Ok(())
}

/// Atomically posts a scheduled template as a journal entry, advances its due date, and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates entry, date, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn post_scheduled_now(
    app: AppHandle,
    state: State<'_, AppState>,
    scheduled_id: String,
    post_date: Option<String>,
) -> Result<LedgerEntryDetail, FinncaError> {
    let posted = state
        .run_vault(move |manager| manager.post_scheduled_now(&scheduled_id, post_date.as_deref()))
        .await?;
    emit_ledger_mutated(&app, collect_unique_accounts([&posted]), "scheduled_posted");
    Ok(posted)
}

/// Advances a scheduled entry's `next_due_date` by one interval without posting and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on failure.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn skip_scheduled(
    app: AppHandle,
    state: State<'_, AppState>,
    scheduled_id: String,
) -> Result<ScheduledEntryItem, FinncaError> {
    let skipped = state
        .run_vault(move |manager| manager.skip_scheduled(&scheduled_id))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "scheduled_skipped");
    Ok(skipped)
}

/// Counts active scheduled entries due on or before `as_of_date` (defaults to today UTC).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on failure.
#[tauri::command]
pub async fn count_due_scheduled(
    state: State<'_, AppState>,
    as_of_date: Option<String>,
) -> Result<u32, FinncaError> {
    state
        .run_vault(move |manager| manager.count_due_scheduled(as_of_date.as_deref()))
        .await
}

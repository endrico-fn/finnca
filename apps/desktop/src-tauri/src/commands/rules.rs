//! Payee/description automation rule CRUD IPC handlers.

use finnca_core::FinncaError;
use finnca_vault::{AutomationRuleItem, UpsertRuleInput};
use tauri::{AppHandle, State};

use crate::state::AppState;

use super::emit_ledger_mutated;

/// Lists all automation rules ordered highest priority first.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on query failure.
#[tauri::command]
pub async fn list_rules(
    state: State<'_, AppState>,
) -> Result<Vec<AutomationRuleItem>, FinncaError> {
    state.run_vault(|manager| manager.list_rules()).await
}

/// Creates or updates an automation rule and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates pattern, account, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn upsert_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpsertRuleInput,
) -> Result<AutomationRuleItem, FinncaError> {
    let saved = state
        .run_vault(move |manager| manager.upsert_rule(&input))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "rule_saved");
    Ok(saved)
}

/// Deletes an automation rule by `rule_id` and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if missing.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    rule_id: String,
) -> Result<(), FinncaError> {
    state
        .run_vault(move |manager| manager.delete_rule(&rule_id))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "rule_deleted");
    Ok(())
}

//! Statement-level account reconciliation IPC handlers.

use finnca_core::FinncaError;
use finnca_vault::{CompleteReconciliationInput, ReconciliationRecord, ReconciliationSession};
use tauri::{AppHandle, State};

use crate::state::AppState;

use super::emit_ledger_mutated;

/// Loads the statement reconciliation session for a single-currency account.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::AccountNotFound`] if missing,
/// [`FinncaError::CurrencyMismatch`] if multi-currency, or storage errors.
#[tauri::command]
pub async fn get_reconciliation_session(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<ReconciliationSession, FinncaError> {
    state
        .run_vault(move |manager| manager.get_reconciliation_session(&account_id))
        .await
}

/// Atomically verifies statement balance parity, locks selected postings `Reconciled`, and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::UnbalancedJournal`] on balance
/// mismatch, [`FinncaError::ImmutableEntry`] on invalid posting state, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn complete_reconciliation(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CompleteReconciliationInput,
) -> Result<ReconciliationRecord, FinncaError> {
    let record = state
        .run_vault(move |manager| manager.complete_reconciliation(input))
        .await?;
    emit_ledger_mutated(
        &app,
        vec![record.account_id.clone()],
        "reconciliation_completed",
    );
    Ok(record)
}

/// Lists historical statement reconciliation audit records for `account_id`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::AccountNotFound`] if missing,
/// or storage errors.
#[tauri::command]
pub async fn list_reconciliations(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<ReconciliationRecord>, FinncaError> {
    state
        .run_vault(move |manager| manager.list_reconciliations(&account_id))
        .await
}

//! Currency catalog IPC command handlers.

use finnca_core::{CurrencyDef, FinncaError};
use tauri::State;

use crate::state::AppState;

/// Lists active currencies from the unlocked vault, or the ISO-4217 catalog when locked.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if querying the unlocked currency table fails.
#[tauri::command]
pub async fn list_currencies(state: State<'_, AppState>) -> Result<Vec<CurrencyDef>, FinncaError> {
    state.run_vault(|manager| manager.list_currencies()).await
}

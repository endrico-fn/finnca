//! Typed Tauri IPC command handlers grouped by domain.

pub mod accounts;
pub mod currencies;
pub mod ledger;
pub mod reports;
pub mod settings;
pub mod vault;

use tauri::{AppHandle, Runtime};
use tauri_specta::Event;

use crate::events::LedgerMutated;

/// Best-effort broadcast of [`LedgerMutated`] after an account or ledger mutation commits.
pub(crate) fn emit_ledger_mutated<R: Runtime>(
    app: &AppHandle<R>,
    affected_accounts: Vec<String>,
    mutation_kind: &str,
) {
    let _ = LedgerMutated {
        affected_accounts,
        mutation_kind: mutation_kind.to_string(),
    }
    .emit(app);
}

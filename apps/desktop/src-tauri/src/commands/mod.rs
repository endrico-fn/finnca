//! Typed Tauri IPC command handlers grouped by domain.

use std::collections::HashSet;

use finnca_vault::LedgerEntryDetail;
use tauri::{AppHandle, Runtime};
use tauri_specta::Event;

use crate::events::LedgerMutated;

pub mod accounts;
pub mod currencies;
pub mod dialog;
pub mod ledger;
pub mod planning;
pub mod portability;
pub mod reconciliation;
pub mod reports;
pub mod rules;
pub mod settings;
pub mod vault;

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

/// Collects deduplicated account IDs across one or more [`LedgerEntryDetail`] items preserving first-seen order.
pub(crate) fn collect_unique_accounts<'a>(
    entries: impl IntoIterator<Item = &'a LedgerEntryDetail>,
) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut accounts = Vec::new();
    for entry in entries {
        for posting in &entry.postings {
            if seen.insert(posting.account_id.clone()) {
                accounts.push(posting.account_id.clone());
            }
        }
    }
    accounts
}

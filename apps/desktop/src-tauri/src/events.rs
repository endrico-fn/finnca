//! Typed Tauri events emitted by the Finnca desktop backend.

use serde::{Deserialize, Serialize};

/// Reason an active vault session transitioned into the locked state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub enum LockReason {
    /// User explicitly locked the vault or minimized the window with lock-on-minimize enabled.
    Manual,
    /// Idle session timeout watchdog expired.
    Timeout,
    /// Operating system entered suspend or sleep state.
    SystemSuspend,
    /// User switched to a different registered vault.
    Switched,
    /// Currently unlocked vault was permanently deleted.
    Deleted,
}

/// Event emitted whenever a vault session locks.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct VaultLocked {
    /// Cause of the lock transition.
    pub reason: LockReason,
}

/// Countdown warning event emitted shortly before idle auto-lock triggers.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SessionTimeoutWarning {
    /// Whole seconds remaining until automatic lock.
    pub seconds_remaining: u32,
}

/// Notification event emitted when ledger postings or accounts are mutated.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct LedgerMutated {
    /// Account identifiers or paths impacted by the mutation.
    pub affected_accounts: Vec<String>,
    /// Short descriptor of the ledger mutation kind.
    pub mutation_kind: String,
}

/// Notification event emitted after vault unlock when active scheduled entries are due.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledDueNotice {
    /// Number of active scheduled entries due on or before today.
    pub count: u32,
}

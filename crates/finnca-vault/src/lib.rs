//! Encrypted `SQLCipher` vault persistence, key derivation, and lifecycle repository layer for Finnca.

pub mod crypto;
pub mod db;
pub mod manager;
pub mod paths;
pub mod portability;
pub mod registry;
pub mod repositories;
pub mod session;
pub mod settings;

use finnca_core::CrateInfo;

pub use crypto::KdfParams;
pub use db::{CURRENT_SCHEMA_VERSION, IntegrityReport, VaultConnection, apply_migrations};
pub use manager::{CreateVaultInput, VaultManager, VaultSessionInfo};
pub use paths::VaultPaths;
pub use portability::{
    BackupSummary, CsvColumnMapping, ExecuteImportInput, ExportFormat, ExportProgress,
    ExportSummary, ImportFormat, ImportPreviewResult, ImportPreviewRow, ImportProgress,
    ImportSummary, PreviewImportInput,
};
pub use registry::{VaultRegistry, VaultSummary};
pub use repositories::CurrencyMeta;
pub use repositories::accounts::{
    AccountDetail, AccountFilter, AccountListItem, AccountPostingSummary, CreateAccountInput,
    CurrencyBalance, UpdateAccountInput,
};
pub use repositories::currencies::{
    AddCustomCurrencyInput, CurrencyExposureItem, FxExposureReport, FxRateFilter, FxRateRecord,
    RecordFxRateInput, VaultCurrencyItem,
};
pub use repositories::ledger::{
    CreateQuickEntryInput, CreateSplitEntryInput, FxSnapshotInfo, LedgerEntryDetail,
    LedgerEntryRow, LedgerQueryFilter, LedgerQueryPage, PostingDetail, ReverseEntryInput,
    SplitLineInput, UpdateEntryInput,
};
pub use repositories::planning::{
    BudgetPeriod, BudgetProgressItem, BudgetStatus, RecurrenceFrequency, ScheduledEntryItem,
    ScheduledEntryTemplate, UpsertBudgetInput, UpsertScheduledInput,
};
pub use repositories::reconciliation::{
    CompleteReconciliationInput, ReconciliationCandidatePosting, ReconciliationRecord,
    ReconciliationSession,
};
pub use repositories::reports::{
    AccountLiquidityItem, BalanceSheetReport, CashFlowStatementReport, CashflowPoint,
    CashflowSeries, DailySpendPoint, IncomeStatementReport, NetWorthPoint, NetWorthSeries,
    OverviewMetrics, PathBreakdownItem, StatementLine, TimeRange, TrialBalanceCurrencyTotal,
    TrialBalanceReport, TrialBalanceRow, VisualAnalyticsReport,
};
pub use repositories::rules::{AutomationRuleItem, RuleMatchField, UpsertRuleInput};
pub use repositories::tags::TagItem;
pub use session::SessionWatchdog;
pub use settings::{
    AccountingPolicy, AnimationLevel, EntryMode, UiDensity, VaultSettings, load_settings,
    save_settings,
};

/// Returns the underlying `SQLite` library version string compiled into `rusqlite`.
#[must_use]
pub fn sqlite_version() -> &'static str {
    rusqlite::version()
}

/// Returns diagnostic metadata for the linked core domain crate.
#[must_use]
pub const fn core_crate_info() -> CrateInfo {
    finnca_core::crate_info()
}

#[cfg(test)]
mod tests {
    use super::{core_crate_info, sqlite_version};
    use rusqlite::Connection;

    #[test]
    fn core_and_sqlcipher_smoke_check() -> Result<(), rusqlite::Error> {
        assert_eq!(core_crate_info().name, "finnca-core");
        assert_ne!(sqlite_version(), "");

        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA key = 'smoke-test-key';")?;
        let cipher_version: String =
            conn.pragma_query_value(None, "cipher_version", |row| row.get(0))?;
        assert_ne!(cipher_version, "");
        Ok(())
    }
}

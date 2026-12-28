//! Encrypted `SQLCipher` vault persistence, key derivation, and lifecycle repository layer for Finnca.

pub mod crypto;
pub mod db;
pub mod fs_perms;
pub mod manager;
pub mod paths;
pub mod portability;
pub mod registry;
pub mod repositories;
pub mod session;
pub mod settings;
mod time;

pub use crypto::KdfParams;
pub use db::{CURRENT_SCHEMA_VERSION, IntegrityReport, VaultConnection, apply_migrations};
pub use fs_perms::{sanitize_csv_text_cell, set_owner_only_dir, set_owner_only_file};
pub use manager::{CreateVaultInput, VaultManager, VaultSessionInfo};
pub use paths::VaultPaths;
pub use portability::{
    BackupSummary, CsvColumnMapping, ExecuteImportInput, ExportFormat, ExportProgress,
    ExportSummary, ImportFormat, ImportPreviewResult, ImportPreviewRow, ImportProgress,
    ImportSummary, PreviewImportInput,
};
pub use registry::{VaultRegistry, VaultSummary};
pub use repositories::CurrencyMeta;
pub use repositories::VaultTelemetry;
pub use repositories::account_register::{
    AccountRegisterFilter, AccountRegisterResponse, AccountRegisterRow, AccountRegisterSplitLine,
    AccountRegisterSummaryCurrency,
};
pub use repositories::accounts::{
    AccountDetail, AccountFilter, AccountListItem, AccountPostingSummary, CreateAccountInput,
    CurrencyBalance, UpdateAccountInput,
};
pub use repositories::audit::{AuditLogEntry, AuditLogPage};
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
    CashflowSeries, DailySpendPoint, IncomeStatementReport, MultiPeriodPnlReport,
    MultiPeriodPnlRow, NetWorthPoint, NetWorthSeries, OverviewMetrics, PathBreakdownItem,
    StatementLine, TimeRange, TrialBalanceCurrencyTotal, TrialBalanceReport, TrialBalanceRow,
    VisualAnalyticsReport,
};
pub use repositories::rules::{AutomationRuleItem, RuleMatchField, UpsertRuleInput};
pub use repositories::tags::TagItem;
pub use session::{SessionWatchdog, WatchdogLockCause};
pub use settings::{
    AccountingPolicy, AnimationLevel, EntryMode, UiDensity, VaultSettings, load_settings,
    save_settings,
};

#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    #[test]
    fn sqlcipher_crypto_runtime_smoke_check() -> Result<(), rusqlite::Error> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA key = 'smoke-test-key';")?;
        let cipher_version: String =
            conn.pragma_query_value(None, "cipher_version", |row| row.get(0))?;
        assert_ne!(cipher_version, "");
        Ok(())
    }
}

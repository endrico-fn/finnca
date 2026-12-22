//! High-level encrypted vault lifecycle manager coordinating registry, storage, settings, and domain bootstrap.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::Utc;
use finnca_core::{
    AccountPath, AccountType, CurrencyDef, FinncaError, ReconcileState, StarterTemplate,
    find_iso4217, iso4217_catalog, starter_accounts,
};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::crypto::KdfParams;
use crate::db::{CURRENT_SCHEMA_VERSION, IntegrityReport, VaultConnection, apply_migrations};
use crate::fs_perms::{
    ensure_dir_all_preserving_existing, ensure_private_dir_all, set_owner_only_file,
};
use crate::paths::VaultPaths;
use crate::portability::{
    self, BackupSummary, ExecuteImportInput, ExportFormat, ExportProgress, ExportSummary,
    ImportPreviewResult, ImportProgress, ImportSummary, PreviewImportInput,
};
use crate::registry::{VaultRegistry, VaultSummary};
use crate::repositories;
use crate::repositories::VaultTelemetry;
use crate::repositories::account_register::{AccountRegisterFilter, AccountRegisterResponse};
use crate::repositories::accounts::{
    AccountDetail, AccountFilter, AccountListItem, CreateAccountInput, UpdateAccountInput,
};
use crate::repositories::audit::AuditLogPage;
use crate::repositories::currencies::{
    AddCustomCurrencyInput, FxExposureReport, FxRateFilter, FxRateRecord, RecordFxRateInput,
    VaultCurrencyItem,
};
use crate::repositories::ledger::{
    CreateQuickEntryInput, CreateSplitEntryInput, LedgerEntryDetail, LedgerQueryFilter,
    LedgerQueryPage, ReverseEntryInput, UpdateEntryInput,
};
use crate::repositories::planning::{
    BudgetProgressItem, ScheduledEntryItem, UpsertBudgetInput, UpsertScheduledInput,
};
use crate::repositories::reconciliation::{
    CompleteReconciliationInput, ReconciliationRecord, ReconciliationSession,
};
use crate::repositories::reports::{
    BalanceSheetReport, CashFlowStatementReport, CashflowSeries, IncomeStatementReport,
    MultiPeriodPnlReport, NetWorthSeries, OverviewMetrics, TimeRange, TrialBalanceReport,
    VisualAnalyticsReport,
};
use crate::repositories::rules::{AutomationRuleItem, UpsertRuleInput};
use crate::repositories::tags::TagItem;
use crate::settings::{VaultSettings, load_settings, save_settings, validate_and_normalize};

const MIN_PASSWORD_CHARS: usize = 8;

/// Input payload required to initialize and register a new encrypted vault.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateVaultInput {
    /// Human-readable vault name (must be non-empty and unique in `registry.json`).
    pub name: String,
    /// Master passphrase (minimum 8 characters).
    pub password: String,
    /// Passphrase confirmation (must match `password`).
    pub confirm_password: String,
    /// Primary ISO-4217 reporting currency code (e.g. `"IDR"`, `"USD"`).
    pub base_currency: String,
    /// Initial chart-of-accounts template to seed.
    pub template: StarterTemplate,
    /// Optional custom directory where the `.finnca` file should be created.
    pub custom_dir: Option<String>,
}

impl fmt::Debug for CreateVaultInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CreateVaultInput")
            .field("name", &self.name)
            .field("password", &"[REDACTED]")
            .field("confirm_password", &"[REDACTED]")
            .field("base_currency", &self.base_currency)
            .field("template", &self.template)
            .field("custom_dir", &self.custom_dir)
            .finish()
    }
}

/// Active unlocked vault session metadata returned on creation, registration, or unlock.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultSessionInfo {
    /// Registered vault identifier (`UUID v7`).
    pub vault_id: String,
    /// Display name of the unlocked vault.
    pub vault_name: String,
    /// Filesystem path to the `.finnca` vault file.
    pub file_path: String,
    /// Active base reporting currency code.
    pub base_currency: String,
    /// Configured idle auto-lock timeout in seconds (`0` = Never).
    pub timeout_seconds: u32,
    /// Number of accounts currently stored in the vault.
    pub account_count: u32,
    /// Full decrypted settings snapshot for immediate host/UI synchronization.
    pub settings: VaultSettings,
}

#[derive(Debug)]
struct ActiveVault {
    id: String,
    conn: VaultConnection,
}

/// Stateful orchestrator for vault registry management, passphrase verification, rekeying, and settings.
#[derive(Debug)]
pub struct VaultManager {
    paths: VaultPaths,
    kdf_params: KdfParams,
    registry: VaultRegistry,
    active_vault: Option<ActiveVault>,
    failed_unlocks: HashMap<String, (u32, Instant)>,
}

mod accounts;
mod currencies;
mod ledger;
mod lifecycle;
mod planning;
mod reconciliation;
mod reports;
mod rules;
mod settings;
mod transfer;

const MAX_VAULT_NAME_CHARS: usize = 64;

fn validate_vault_name(name: &str) -> Result<String, FinncaError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Vault name cannot be empty".to_string(),
        });
    }
    if trimmed.chars().count() > MAX_VAULT_NAME_CHARS {
        return Err(FinncaError::StorageError {
            message: format!("Vault name cannot exceed {MAX_VAULT_NAME_CHARS} characters"),
        });
    }
    Ok(trimmed.to_string())
}

fn validate_new_password(password: &str, confirm_password: &str) -> Result<(), FinncaError> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(FinncaError::InvalidPassword {
            reason: format!("Password must be at least {MIN_PASSWORD_CHARS} characters long"),
        });
    }
    if password != confirm_password {
        return Err(FinncaError::InvalidPassword {
            reason: "Password and confirmation password do not match".to_string(),
        });
    }
    Ok(())
}

fn resolve_target_dir(
    paths: &VaultPaths,
    custom_dir: Option<&str>,
) -> Result<PathBuf, FinncaError> {
    if let Some(raw_dir) = custom_dir {
        let trimmed = raw_dir.trim();
        if trimmed.is_empty() {
            return Err(FinncaError::StorageError {
                message: "Custom vault directory cannot be blank".to_string(),
            });
        }
        let candidate = PathBuf::from(trimmed);
        if !candidate.is_absolute() {
            return Err(FinncaError::StorageError {
                message: format!(
                    "Custom vault directory must be an absolute path: {}",
                    candidate.display()
                ),
            });
        }
        return Ok(candidate);
    }
    Ok(paths.vaults_dir())
}

fn build_vault_filename(vault_name: &str, vault_uuid: Uuid) -> String {
    let slug = sanitize_vault_slug(vault_name);
    let hex = vault_uuid.simple().to_string();
    let short_uuid = &hex[hex.len().saturating_sub(8)..];
    format!("{slug}-{short_uuid}.finnca")
}

fn sanitize_vault_slug(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;

    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }

    while slug.ends_with('-') {
        slug.pop();
    }

    if slug.is_empty() {
        "vault".to_string()
    } else {
        slug
    }
}

fn seed_starter_accounts(
    conn: &rusqlite::Connection,
    specs: &[finnca_core::StarterAccountSpec],
    created_at: &str,
) -> Result<(), FinncaError> {
    if specs.is_empty() {
        return Ok(());
    }

    let mut stmt = conn
        .prepare(
            "INSERT INTO accounts
                (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at, cash_flow_activity, is_cash_equivalent)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7, ?8, ?9)",
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to prepare starter account insert: {err}"),
        })?;

    for spec in specs {
        let parsed_path = AccountPath::parse(&spec.path)?;
        let account_id = Uuid::now_v7().to_string();
        let canonical = parsed_path.canonical_key();
        let account_type = account_type_to_str(spec.account_type);

        stmt.execute(params![
            account_id,
            parsed_path.as_str(),
            canonical,
            account_type,
            spec.currency_code.as_deref(),
            &spec.description,
            created_at,
            spec.cash_flow_activity.as_str(),
            i64::from(spec.is_cash_equivalent),
        ])
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to insert starter account '{}': {err}", spec.path),
        })?;
    }

    Ok(())
}

const fn account_type_to_str(kind: AccountType) -> &'static str {
    match kind {
        AccountType::Asset => "Asset",
        AccountType::Liability => "Liability",
        AccountType::Equity => "Equity",
        AccountType::Income => "Income",
        AccountType::Expense => "Expense",
        AccountType::Trading => "Trading",
    }
}

/// Copies the vault to `<file>.pre-v<old>.bak` before an in-place schema migration.
///
/// Returns `Ok(false)` when the vault is already at the current schema version.
fn backup_before_migration(vault: &VaultConnection) -> Result<bool, FinncaError> {
    let version: u32 = vault
        .conn()
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to read schema version before migration: {err}"),
        })?;

    if version >= CURRENT_SCHEMA_VERSION {
        return Ok(false);
    }

    vault.checkpoint_wal_truncate()?;

    let mut backup_os = OsString::from(vault.path().as_os_str());
    backup_os.push(format!(".pre-v{version}.bak"));
    let backup_path = PathBuf::from(backup_os);
    if backup_path.exists() {
        return Ok(true);
    }

    fs::copy(vault.path(), &backup_path).map_err(|err| FinncaError::StorageError {
        message: format!(
            "failed to back up vault {} before migration: {err}",
            vault.path().display()
        ),
    })?;
    set_owner_only_file(&backup_path)?;
    Ok(true)
}

fn query_account_count(conn: &rusqlite::Connection) -> Result<u32, FinncaError> {
    let count: i64 = conn
        .query_row("SELECT count(*) FROM accounts", [], |row| row.get(0))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to count accounts in vault: {err}"),
        })?;

    u32::try_from(count).map_err(|err| FinncaError::StorageError {
        message: format!("account count out of u32 range ({count}): {err}"),
    })
}

fn sibling_rekey_temp_path(vault_path: &Path) -> PathBuf {
    let mut os = OsString::from(vault_path.as_os_str());
    os.push(".rekey.tmp");
    PathBuf::from(os)
}

fn remove_vault_files(vault_path: &Path) -> Result<(), FinncaError> {
    remove_file_if_exists(vault_path)?;
    remove_sidecar_files(vault_path)
}

fn remove_sidecar_files(vault_path: &Path) -> Result<(), FinncaError> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = OsString::from(vault_path.as_os_str());
        sidecar.push(suffix);
        remove_file_if_exists(&PathBuf::from(sidecar))?;
    }
    Ok(())
}

fn remove_file_if_exists(path: &Path) -> Result<(), FinncaError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(FinncaError::StorageError {
            message: format!("failed to remove file {}: {err}", path.display()),
        }),
    }
}

struct VaultFileCleanupGuard<'a> {
    path: &'a Path,
    active: bool,
}

impl<'a> VaultFileCleanupGuard<'a> {
    const fn disarmed(path: &'a Path) -> Self {
        Self {
            path,
            active: false,
        }
    }

    const fn arm(&mut self) {
        self.active = true;
    }

    const fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for VaultFileCleanupGuard<'_> {
    fn drop(&mut self) {
        if self.active {
            let _ = remove_vault_files(self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::tempdir;

    use super::VaultFileCleanupGuard;

    #[test]
    fn disarmed_cleanup_guard_preserves_existing_file() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let existing = dir.path().join("preexisting.finnca");
        fs::write(&existing, b"keep-me")?;

        {
            let guard = VaultFileCleanupGuard::disarmed(&existing);
            drop(guard);
        }
        assert!(existing.is_file());

        {
            let mut guard = VaultFileCleanupGuard::disarmed(&existing);
            guard.arm();
        }
        assert!(!existing.exists());
        Ok(())
    }
}

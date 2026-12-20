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
use crate::db::{IntegrityReport, VaultConnection, apply_migrations};
use crate::fs_perms::ensure_private_dir_all;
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

impl VaultManager {
    /// Creates a [`VaultManager`] bound to a single `app_data_dir` using OWASP-recommended `Argon2id` parameters.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `app_data_dir` cannot be prepared or `registry.json`
    /// exists and is unreadable or malformed.
    pub fn new(app_data_dir: PathBuf) -> Result<Self, FinncaError> {
        Self::with_kdf_params(app_data_dir, KdfParams::owasp_default())
    }

    /// Creates a [`VaultManager`] bound to a single `app_data_dir` with explicit `kdf_params`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `kdf_params` are invalid, `app_data_dir` cannot be
    /// created, or `registry.json` fails to load.
    pub fn with_kdf_params(
        app_data_dir: PathBuf,
        kdf_params: KdfParams,
    ) -> Result<Self, FinncaError> {
        Self::with_paths(VaultPaths::from_single_dir(app_data_dir), kdf_params)
    }

    /// Creates a [`VaultManager`] using OS-native [`VaultPaths`] and OWASP-recommended `Argon2id` parameters.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if required directories cannot be created or
    /// `registry.json` exists and is unreadable or malformed.
    pub fn new_with_paths(paths: VaultPaths) -> Result<Self, FinncaError> {
        Self::with_paths(paths, KdfParams::owasp_default())
    }

    /// Creates a [`VaultManager`] using OS-native [`VaultPaths`] and explicit `kdf_params`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `kdf_params` are invalid, directories cannot be
    /// created, or `registry.json` fails to load.
    pub fn with_paths(paths: VaultPaths, kdf_params: KdfParams) -> Result<Self, FinncaError> {
        let _ = kdf_params.to_argon2_params()?;
        ensure_private_dir_all(&paths.config_dir)?;
        ensure_private_dir_all(&paths.data_dir)?;
        let registry = VaultRegistry::load(&paths.config_dir)?;
        Ok(Self {
            paths,
            kdf_params,
            registry,
            active_vault: None,
            failed_unlocks: HashMap::new(),
        })
    }

    /// Returns the resolved [`VaultPaths`] configured for this manager.
    #[must_use]
    pub const fn paths(&self) -> &VaultPaths {
        &self.paths
    }

    /// Lists all registered vaults with dynamic `file_exists` status checks.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the registry cannot be read.
    pub fn list_vaults(&self) -> Result<Vec<VaultSummary>, FinncaError> {
        Ok(self.registry.list_summaries())
    }

    /// Creates, migrates, seeds, registers, and unlocks a brand-new encrypted `.finnca` vault.
    ///
    /// # Errors
    ///
    /// Returns:
    /// - [`FinncaError::VaultAlreadyExists`] if a vault with the same name is already registered,
    /// - [`FinncaError::InvalidPassword`] if passwords fail length (`>= 8`) or confirmation checks,
    /// - [`FinncaError::CurrencyNotFound`] if `base_currency` is not in the ISO-4217 catalog,
    /// - [`FinncaError::StorageError`] on file-system, migration, or `SQLCipher` errors.
    pub fn create_vault(
        &mut self,
        input: CreateVaultInput,
    ) -> Result<VaultSessionInfo, FinncaError> {
        let CreateVaultInput {
            name,
            password,
            confirm_password,
            base_currency,
            template,
            custom_dir,
        } = input;
        let password = Zeroizing::new(password);
        let confirm_password = Zeroizing::new(confirm_password);

        let vault_name = validate_vault_name(&name)?;
        if self.registry.has_name(&vault_name) {
            return Err(FinncaError::VaultAlreadyExists { name: vault_name });
        }

        validate_new_password(&password, &confirm_password)?;

        let normalized_currency = find_iso4217(&base_currency)
            .map(|def| def.code)
            .ok_or_else(|| FinncaError::CurrencyNotFound {
                code: base_currency.trim().to_ascii_uppercase(),
            })?;

        let target_dir = resolve_target_dir(&self.paths, custom_dir.as_deref())?;
        ensure_private_dir_all(&target_dir)?;

        let vault_uuid = Uuid::now_v7();
        let vault_id = vault_uuid.to_string();
        let file_name = build_vault_filename(&vault_name, vault_uuid);
        let file_path = target_dir.join(file_name);

        let mut cleanup = VaultFileCleanupGuard::disarmed(&file_path);
        let mut vault_conn = VaultConnection::create_new(&file_path, &password, self.kdf_params)?;
        cleanup.arm();
        apply_migrations(vault_conn.conn_mut())?;

        let now_iso = Utc::now().to_rfc3339();
        let specs = starter_accounts(template, &normalized_currency);
        let settings = VaultSettings::default_for_currency(&normalized_currency);

        {
            let tx = vault_conn
                .conn_mut()
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to begin vault initialization transaction: {err}"),
                })?;

            seed_starter_accounts(&tx, &specs, &now_iso)?;
            save_settings(&tx, &settings)?;

            tx.commit().map_err(|err| FinncaError::StorageError {
                message: format!("failed to commit vault initialization transaction: {err}"),
            })?;
        }

        let file_path_str = file_path.to_string_lossy().into_owned();
        self.registry.add_and_activate(
            vault_id.clone(),
            vault_name.clone(),
            file_path_str.clone(),
            now_iso.clone(),
            Some(now_iso),
        )?;

        cleanup.disarm();
        self.active_vault = Some(ActiveVault {
            id: vault_id.clone(),
            conn: vault_conn,
        });

        let account_count =
            u32::try_from(specs.len()).map_err(|err| FinncaError::StorageError {
                message: format!("starter account count exceeds u32 range: {err}"),
            })?;

        Ok(VaultSessionInfo {
            vault_id,
            vault_name,
            file_path: file_path_str,
            base_currency: settings.base_currency.clone(),
            timeout_seconds: settings.timeout_seconds,
            account_count,
            settings,
        })
    }

    /// Registers an existing portable `.finnca` file into `registry.json` and keeps it unlocked.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultAlreadyExists`] on duplicate name/path,
    /// [`FinncaError::VaultNotFound`] if `file_path` does not exist,
    /// [`FinncaError::InvalidPassphrase`] if `password` is incorrect, or
    /// [`FinncaError::StorageError`] on migration or registry failures.
    #[allow(clippy::needless_pass_by_value)]
    pub fn register_existing_vault(
        &mut self,
        name: String,
        file_path: PathBuf,
        password: &str,
    ) -> Result<VaultSessionInfo, FinncaError> {
        let vault_name = validate_vault_name(&name)?;
        if self.registry.has_name(&vault_name) {
            return Err(FinncaError::VaultAlreadyExists { name: vault_name });
        }
        if self.registry.has_file_path(&file_path) {
            return Err(FinncaError::VaultAlreadyExists {
                name: file_path.display().to_string(),
            });
        }

        let mut vault_conn = VaultConnection::open_existing(&file_path, password)?;
        apply_migrations(vault_conn.conn_mut())?;

        let settings = load_settings(vault_conn.conn())?;
        let account_count = query_account_count(vault_conn.conn())?;

        let vault_id = Uuid::now_v7().to_string();
        let now_iso = Utc::now().to_rfc3339();
        let file_path_str = file_path.to_string_lossy().into_owned();

        self.registry.add_and_activate(
            vault_id.clone(),
            vault_name.clone(),
            file_path_str.clone(),
            now_iso.clone(),
            Some(now_iso),
        )?;

        self.active_vault = Some(ActiveVault {
            id: vault_id.clone(),
            conn: vault_conn,
        });

        Ok(VaultSessionInfo {
            vault_id,
            vault_name,
            file_path: file_path_str,
            base_currency: settings.base_currency.clone(),
            timeout_seconds: settings.timeout_seconds,
            account_count,
            settings,
        })
    }

    /// Unlocks a registered vault by verifying `password`, applying migrations, and activating it.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is absent from `registry.json`,
    /// [`FinncaError::InvalidPassphrase`] if decryption fails, or
    /// [`FinncaError::StorageError`] if the `.finnca` file is missing on disk or migration fails.
    pub fn unlock_vault(
        &mut self,
        vault_id: &str,
        password: &str,
    ) -> Result<VaultSessionInfo, FinncaError> {
        self.check_unlock_cooldown(vault_id)?;

        let summary =
            self.registry
                .get_summary(vault_id)
                .ok_or_else(|| FinncaError::VaultNotFound {
                    id: vault_id.to_string(),
                })?;

        let file_path = PathBuf::from(&summary.file_path);
        if !file_path.is_file() {
            return Err(FinncaError::StorageError {
                message: format!("Vault file not found on disk: {}", file_path.display()),
            });
        }

        let mut vault_conn = match VaultConnection::open_existing(&file_path, password) {
            Ok(conn) => conn,
            Err(FinncaError::InvalidPassphrase) => {
                self.record_unlock_failure(vault_id);
                return Err(FinncaError::InvalidPassphrase);
            }
            Err(err) => return Err(err),
        };
        apply_migrations(vault_conn.conn_mut())?;
        self.clear_unlock_failures(vault_id);

        let settings = load_settings(vault_conn.conn())?;
        let account_count = query_account_count(vault_conn.conn())?;

        let now_iso = Utc::now().to_rfc3339();
        let updated_summary = self.registry.set_active(vault_id, Some(&now_iso))?;

        self.active_vault = Some(ActiveVault {
            id: updated_summary.id.clone(),
            conn: vault_conn,
        });

        Ok(VaultSessionInfo {
            vault_id: updated_summary.id,
            vault_name: updated_summary.name,
            file_path: updated_summary.file_path,
            base_currency: settings.base_currency.clone(),
            timeout_seconds: settings.timeout_seconds,
            account_count,
            settings,
        })
    }

    fn check_unlock_cooldown(&self, vault_id: &str) -> Result<(), FinncaError> {
        let Some(&(failures, last_failed_at)) = self.failed_unlocks.get(vault_id) else {
            return Ok(());
        };
        if failures < 3 {
            return Ok(());
        }
        let exponent = (failures - 3).min(4);
        let cooldown = Duration::from_millis(500 * (1_u64 << exponent));
        let elapsed = last_failed_at.elapsed();
        if elapsed < cooldown {
            let wait_secs = cooldown.saturating_sub(elapsed).as_secs().max(1);
            return Err(FinncaError::StorageError {
                message: format!(
                    "Too many failed unlock attempts. Wait {wait_secs}s before trying again."
                ),
            });
        }
        Ok(())
    }

    fn record_unlock_failure(&mut self, vault_id: &str) {
        let entry = self
            .failed_unlocks
            .entry(vault_id.to_string())
            .or_insert((0, Instant::now()));
        entry.0 = entry.0.saturating_add(1);
        entry.1 = Instant::now();
    }

    fn clear_unlock_failures(&mut self, vault_id: &str) {
        self.failed_unlocks.remove(vault_id);
    }

    /// Locks the currently active vault immediately after checkpointing its `SQLCipher` WAL journal.
    pub fn lock_vault(&mut self) {
        if let Some(active) = self.active_vault.take() {
            let _ = active.conn.checkpoint_wal_truncate();
        }
    }

    /// Returns `true` if a vault session is currently unlocked.
    #[must_use]
    pub const fn is_unlocked(&self) -> bool {
        self.active_vault.is_some()
    }

    /// Returns the ID of the currently unlocked vault, or `None` when locked.
    #[must_use]
    pub fn active_vault_id(&self) -> Option<&str> {
        self.active_vault.as_ref().map(|active| active.id.as_str())
    }

    /// Locks any active vault, marks `vault_id` as active in `registry.json`, and returns its summary.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is not registered, or
    /// [`FinncaError::StorageError`] if persisting `registry.json` fails.
    pub fn switch_vault(&mut self, vault_id: &str) -> Result<VaultSummary, FinncaError> {
        let updated = self.registry.set_active(vault_id, None)?;
        self.lock_vault();
        Ok(updated)
    }

    /// Permanently deletes a vault file and its registry entry after confirming name and passphrase.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `vault_id` is not registered,
    /// [`FinncaError::InvalidPassphrase`] if `password` fails verification, or
    /// [`FinncaError::StorageError`] if `confirm_name` mismatches or file removal fails.
    pub fn delete_vault(
        &mut self,
        vault_id: &str,
        password: &str,
        confirm_name: &str,
    ) -> Result<(), FinncaError> {
        let summary =
            self.registry
                .get_summary(vault_id)
                .ok_or_else(|| FinncaError::VaultNotFound {
                    id: vault_id.to_string(),
                })?;

        if confirm_name.trim() != summary.name {
            return Err(FinncaError::StorageError {
                message: format!("Vault confirmation name does not match '{}'", summary.name),
            });
        }

        let file_path = PathBuf::from(&summary.file_path);
        if file_path.is_file() {
            let verified = VaultConnection::open_existing(&file_path, password)?;
            drop(verified);
        }

        if self.active_vault_id() == Some(vault_id) {
            self.lock_vault();
        }

        remove_vault_files(&file_path)?;
        let _ = self.registry.remove(vault_id)?;
        Ok(())
    }

    /// Re-encrypts the active unlocked vault with a fresh salt and `new_password`, replacing the
    /// `.finnca` file atomically and keeping the session unlocked.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if no vault is unlocked,
    /// [`FinncaError::InvalidPassword`] if `new_password` fails policy or confirmation checks,
    /// [`FinncaError::InvalidPassphrase`] if `current_password` is wrong, or
    /// [`FinncaError::StorageError`] on export, file replacement, or reopen failures.
    pub fn rekey_active_vault(
        &mut self,
        current_password: &str,
        new_password: &str,
        confirm_new_password: &str,
    ) -> Result<(), FinncaError> {
        let (vault_id, vault_path) = {
            let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
            (active.id.clone(), active.conn.path().to_path_buf())
        };

        validate_new_password(new_password, confirm_new_password)?;

        {
            let verified = VaultConnection::open_existing(&vault_path, current_password)?;
            drop(verified);
        }

        let tmp_path = sibling_rekey_temp_path(&vault_path);
        remove_vault_files(&tmp_path)?;

        let mut tmp_cleanup = VaultFileCleanupGuard::disarmed(&tmp_path);
        {
            let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
            active
                .conn
                .export_rekeyed(&tmp_path, new_password, self.kdf_params)?;
            tmp_cleanup.arm();
            active
                .conn
                .conn()
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|err| FinncaError::StorageError {
                    message: format!(
                        "failed to checkpoint active vault WAL before rekey swap: {err}"
                    ),
                })?;
        }
        remove_sidecar_files(&tmp_path)?;

        self.lock_vault();

        if let Err(rename_err) = fs::rename(&tmp_path, &vault_path) {
            drop(tmp_cleanup);
            if let Ok(restored) = VaultConnection::open_existing(&vault_path, current_password) {
                self.active_vault = Some(ActiveVault {
                    id: vault_id,
                    conn: restored,
                });
            }
            return Err(FinncaError::StorageError {
                message: format!(
                    "failed to replace vault {} with rekeyed file: {rename_err}",
                    vault_path.display()
                ),
            });
        }
        tmp_cleanup.disarm();
        remove_sidecar_files(&vault_path)?;

        let reopened = VaultConnection::open_existing(&vault_path, new_password)?;
        repositories::audit::record_audit_log(
            reopened.conn(),
            "vault.rekey",
            "vault",
            &vault_id,
            "Re-encrypted vault master passphrase",
        )?;
        self.active_vault = Some(ActiveVault {
            id: vault_id,
            conn: reopened,
        });
        Ok(())
    }

    /// Renames a registered vault in the local registry.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] or [`FinncaError::StorageError`] on blank or duplicate names.
    pub fn rename_vault(
        &mut self,
        vault_id: &str,
        new_name: &str,
    ) -> Result<VaultSummary, FinncaError> {
        let summary = self.registry.rename_vault(vault_id, new_name)?;
        if let Some(active) = self.active_vault.as_ref().filter(|v| v.id == vault_id) {
            repositories::audit::record_audit_log(
                active.conn.conn(),
                "vault.rename",
                "vault",
                vault_id,
                &format!("Renamed vault to {}", summary.name),
            )?;
        }
        Ok(summary)
    }

    /// Loads [`VaultSettings`] for the active unlocked vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on read errors.
    pub fn get_settings(&self) -> Result<VaultSettings, FinncaError> {
        let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
        load_settings(active.conn.conn())
    }

    /// Validates and updates [`VaultSettings`] on the active unlocked vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked,
    /// [`FinncaError::CurrencyNotFound`] if `base_currency` is missing from `currencies`, or
    /// [`FinncaError::StorageError`] if validation or persistence fails.
    pub fn update_settings(
        &mut self,
        settings: VaultSettings,
    ) -> Result<VaultSettings, FinncaError> {
        let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
        let normalized = validate_and_normalize(settings)?;

        let exists: bool = active
            .conn
            .conn()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM currencies WHERE code = ?1)",
                params![&normalized.base_currency],
                |row| row.get(0),
            )
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to validate base currency in vault: {err}"),
            })?;

        if !exists {
            return Err(FinncaError::CurrencyNotFound {
                code: normalized.base_currency,
            });
        }

        save_settings(active.conn.conn(), &normalized)?;
        repositories::audit::record_audit_log(
            active.conn.conn(),
            "settings.update",
            "settings",
            "vault",
            &format!(
                "Updated settings (base {}, {:?})",
                normalized.base_currency, normalized.accounting_policy
            ),
        )?;
        Ok(normalized)
    }

    /// Lists available currencies.
    ///
    /// When unlocked, queries the vault's `currencies` table ordered by `code`.
    /// When locked (such as during initial registration), returns [`iso4217_catalog()`].
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if querying the unlocked `currencies` table fails.
    pub fn list_currencies(&self) -> Result<Vec<CurrencyDef>, FinncaError> {
        let Some(active) = self.active_vault.as_ref() else {
            return Ok(iso4217_catalog());
        };

        let mut stmt = active
            .conn
            .conn()
            .prepare(
                "SELECT code, name, symbol, exponent, is_custom
                 FROM currencies
                 WHERE is_active = 1
                 ORDER BY code ASC",
            )
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to prepare currency query: {err}"),
            })?;

        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            })
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to execute currency query: {err}"),
            })?;

        let mut currencies = Vec::new();
        for row_res in rows {
            let (code, name, symbol, exponent_i64, is_custom_i64) =
                row_res.map_err(|err| FinncaError::StorageError {
                    message: format!("failed to read currency row: {err}"),
                })?;
            let exponent = u8::try_from(exponent_i64).map_err(|err| FinncaError::StorageError {
                message: format!(
                    "currency '{code}' has out-of-range exponent {exponent_i64}: {err}"
                ),
            })?;
            currencies.push(CurrencyDef {
                code,
                name,
                symbol,
                exponent,
                is_custom: is_custom_i64 != 0,
            });
        }

        Ok(currencies)
    }

    /// Runs `SQLCipher` HMAC, `SQLite` B-tree, and double-entry trial-balance verification on the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on query failure.
    pub fn audit_integrity(&self) -> Result<IntegrityReport, FinncaError> {
        let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
        active.conn.verify_integrity()
    }

    /// Lists accounts in the active vault matching `filter`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::list_accounts`].
    pub fn list_accounts(
        &self,
        filter: &AccountFilter,
    ) -> Result<Vec<AccountListItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::accounts::list_accounts(conn, filter)
    }

    /// Fetches account summary metadata, balances, and recent postings for `account_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::get_account_detail`].
    pub fn get_account_detail(
        &self,
        account_id: &str,
        recent_limit: u32,
    ) -> Result<AccountDetail, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::accounts::get_account_detail(conn, account_id, recent_limit)
    }

    /// Fetches a checkbook-style register for `account_id` with exact chronological per-currency
    /// running balances, reconciliation summaries, and inline split details.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from
    /// [`repositories::account_register::get_account_register`].
    pub fn get_account_register(
        &self,
        account_id: &str,
        filter: &AccountRegisterFilter,
    ) -> Result<AccountRegisterResponse, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::account_register::get_account_register(conn, account_id, filter)
    }

    /// Creates a new account in the active vault, optionally posting an opening balance entry.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::create_account`].
    pub fn create_account(
        &mut self,
        input: CreateAccountInput,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::create_account(conn, input)
    }

    /// Renames or updates an existing non-system account in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::update_account`].
    pub fn update_account(
        &mut self,
        input: UpdateAccountInput,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::update_account(conn, input)
    }

    /// Archives or unarchives a non-system account in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::archive_account`].
    pub fn archive_account(
        &mut self,
        account_id: &str,
        archived: bool,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::archive_account(conn, account_id, archived)
    }

    /// Archives or unarchives a non-system account with optional cascading to descendant subaccounts.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::archive_account_with_options`].
    pub fn archive_account_with_options(
        &mut self,
        account_id: &str,
        archived: bool,
        cascade_children: bool,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::archive_account_with_options(
            conn,
            account_id,
            archived,
            cascade_children,
        )
    }

    /// Permanently deletes an unused non-system account in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::delete_account`].
    pub fn delete_account(&mut self, account_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::delete_account(conn, account_id)
    }

    /// Queries paginated ledger journal entry rows matching `filter`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::query_entries`].
    pub fn query_entries(
        &self,
        filter: &LedgerQueryFilter,
    ) -> Result<LedgerQueryPage, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::ledger::query_entries(conn, filter)
    }

    /// Fetches full details for a single journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::get_entry`].
    pub fn get_entry(&self, entry_id: &str) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::ledger::get_entry(conn, entry_id)
    }

    /// Atomically creates a two-account quick journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::create_quick_entry`].
    pub fn create_quick_entry(
        &mut self,
        input: CreateQuickEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::create_quick_entry(conn, input)
    }

    /// Atomically creates a multi-line split journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::create_split_entry`].
    pub fn create_split_entry(
        &mut self,
        input: CreateSplitEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::create_split_entry(conn, input)
    }

    /// Atomically updates an editable journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::update_entry`].
    pub fn update_entry(
        &mut self,
        input: UpdateEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::update_entry(conn, input)
    }

    /// Creates a linked storno reversal for a posted entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::reverse_entry`].
    pub fn reverse_entry(
        &mut self,
        input: ReverseEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::reverse_entry(conn, input)
    }

    /// Transitions a balanced `Draft` journal entry to `Posted` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::post_draft_entry`].
    pub fn post_draft_entry(&mut self, entry_id: &str) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::post_draft_entry(conn, entry_id)
    }

    /// Toggles postings between `Uncleared` and `Cleared` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::update_posting_reconcile_state`].
    pub fn update_posting_reconcile_state(
        &mut self,
        posting_ids: &[String],
        target_state: ReconcileState,
    ) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::update_posting_reconcile_state(conn, posting_ids, target_state)
    }

    /// Deletes an editable journal entry in the active vault and returns affected `account_id`s.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::delete_entry`].
    pub fn delete_entry(&mut self, entry_id: &str) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::delete_entry(conn, entry_id)
    }

    /// Lists all tags stored in the active vault ordered by name.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::tags::list_tags`].
    pub fn list_tags(&self) -> Result<Vec<TagItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::tags::list_tags(conn)
    }

    /// Renames a tag and optionally updates its color token in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on duplicate or missing tags.
    pub fn update_tag(
        &mut self,
        tag_id: &str,
        name: &str,
        color_token: Option<&str>,
    ) -> Result<TagItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::tags::update_tag(conn, tag_id, name, color_token)
    }

    /// Merges `source_tag_id` into `target_tag_id`, preserving entry links and updating automation rules.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on invalid IDs or storage errors.
    pub fn merge_tags(
        &mut self,
        source_tag_id: &str,
        target_tag_id: &str,
    ) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::tags::merge_tags(conn, source_tag_id, target_tag_id)
    }

    /// Deletes a tag from the active vault, clearing entry links and automation rule references.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if missing or DB fails.
    pub fn delete_tag(&mut self, tag_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::tags::delete_tag(conn, tag_id)
    }

    /// Lists distinct payees matching `search` ranked by frequency and recency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::ledger::list_payees`] errors.
    pub fn list_payees(
        &self,
        search: Option<&str>,
        limit: Option<u32>,
    ) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::ledger::list_payees(conn, search, limit)
    }

    /// Atomically posts multiple `Draft` entries in the active vault and returns impacted account IDs.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::ledger::bulk_post_drafts`] errors.
    pub fn bulk_post_drafts(&mut self, entry_ids: &[String]) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::bulk_post_drafts(conn, entry_ids)
    }

    /// Atomically adds or replaces tags across multiple journal entries and returns impacted account IDs.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::ledger::bulk_tag_entries`] errors.
    pub fn bulk_tag_entries(
        &mut self,
        entry_ids: &[String],
        tag_names: &[String],
        replace_existing: bool,
    ) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::bulk_tag_entries(conn, entry_ids, tag_names, replace_existing)
    }

    /// Lists newest-first audit trail entries from the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::audit::list_audit_logs`] errors.
    pub fn list_audit_logs(
        &self,
        limit: Option<u32>,
        offset: Option<u32>,
    ) -> Result<AuditLogPage, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::audit::list_audit_logs(conn, limit, offset)
    }

    /// Computes compact status telemetry (balance parity, counts, due scheduled items) for the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::get_vault_telemetry`] errors.
    pub fn get_vault_telemetry(&self) -> Result<VaultTelemetry, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::get_vault_telemetry(conn)
    }

    /// Lists all currencies in the active vault (active and inactive) ordered by code.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::list_all_currencies`].
    pub fn list_all_currencies(&self) -> Result<Vec<VaultCurrencyItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::list_all_currencies(conn)
    }

    /// Activates or deactivates a currency in the active vault catalog.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::set_currency_active`].
    pub fn set_currency_active(
        &mut self,
        code: &str,
        active: bool,
    ) -> Result<VaultCurrencyItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::set_currency_active(conn, code, active)
    }

    /// Adds a new custom currency to the active vault catalog.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::add_custom_currency`].
    pub fn add_custom_currency(
        &mut self,
        input: &AddCustomCurrencyInput,
    ) -> Result<VaultCurrencyItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::add_custom_currency(conn, input)
    }

    /// Records a manual foreign-exchange rate snapshot in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::record_fx_rate`].
    pub fn record_fx_rate(
        &mut self,
        input: &RecordFxRateInput,
    ) -> Result<FxRateRecord, FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::record_fx_rate(conn, input)
    }

    /// Lists non-draft FX rate snapshots matching `filter`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::list_fx_rates`].
    pub fn list_fx_rates(&self, filter: &FxRateFilter) -> Result<Vec<FxRateRecord>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::list_fx_rates(conn, filter)
    }

    /// Deletes an unreferenced manual FX rate from the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::delete_fx_rate`].
    pub fn delete_fx_rate(&mut self, rate_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::delete_fx_rate(conn, rate_id)
    }

    /// Computes multi-currency asset, liability, and Selinger trading exposure in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::get_fx_exposure`].
    pub fn get_fx_exposure(&self) -> Result<FxExposureReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::get_fx_exposure(conn)
    }

    /// Computes multi-currency asset, liability, and Selinger trading exposure as of `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::get_fx_exposure_as_of`].
    pub fn get_fx_exposure_as_of(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<FxExposureReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::get_fx_exposure_as_of(conn, as_of_date)
    }

    /// Computes executive overview KPI metrics for the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_overview_metrics`].
    pub fn get_overview_metrics(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<OverviewMetrics, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_overview_metrics(conn, as_of_date)
    }

    /// Computes executive overview KPI metrics scoped to `range` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_overview_metrics_for_range`].
    pub fn get_overview_metrics_for_range(
        &self,
        range: TimeRange,
        as_of_date: Option<&str>,
    ) -> Result<OverviewMetrics, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_overview_metrics_for_range(conn, range, as_of_date)
    }

    /// Computes chronological net worth series for `range` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_net_worth_series`].
    pub fn get_net_worth_series(
        &self,
        range: TimeRange,
        as_of_date: Option<&str>,
    ) -> Result<NetWorthSeries, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_net_worth_series(conn, range, as_of_date)
    }

    /// Computes chronological cashflow inflow/outflow buckets for `range` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_cashflow_series`].
    pub fn get_cashflow_series(
        &self,
        range: TimeRange,
        as_of_date: Option<&str>,
    ) -> Result<CashflowSeries, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_cashflow_series(conn, range, as_of_date)
    }

    /// Computes the Profit & Loss / Income Statement over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_income_statement`].
    pub fn get_income_statement(
        &self,
        date_from: &str,
        date_to: &str,
        compare_prior: bool,
    ) -> Result<IncomeStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_income_statement(conn, date_from, date_to, compare_prior)
    }

    /// Computes the Profit & Loss / Income Statement over `[date_from, date_to]` optionally filtered by tag and currency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_income_statement_filtered`].
    pub fn get_income_statement_filtered(
        &self,
        date_from: &str,
        date_to: &str,
        compare_prior: bool,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<IncomeStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_income_statement_filtered(
            conn,
            date_from,
            date_to,
            compare_prior,
            tag_name,
            currency_code,
        )
    }

    /// Computes the Balance Sheet as of `as_of_date` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_balance_sheet`].
    pub fn get_balance_sheet(&self, as_of_date: &str) -> Result<BalanceSheetReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_balance_sheet(conn, as_of_date)
    }

    /// Computes the Direct Cash Flow Statement over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_cash_flow_statement`].
    pub fn get_cash_flow_statement(
        &self,
        date_from: &str,
        date_to: &str,
    ) -> Result<CashFlowStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_cash_flow_statement(conn, date_from, date_to)
    }

    /// Computes the Direct Cash Flow Statement over `[date_from, date_to]` optionally filtered by tag and currency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_cash_flow_statement_filtered`].
    pub fn get_cash_flow_statement_filtered(
        &self,
        date_from: &str,
        date_to: &str,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<CashFlowStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_cash_flow_statement_filtered(
            conn,
            date_from,
            date_to,
            tag_name,
            currency_code,
        )
    }

    /// Computes the native per-currency Trial Balance as of `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_trial_balance`].
    pub fn get_trial_balance(&self, as_of_date: &str) -> Result<TrialBalanceReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_trial_balance(conn, as_of_date)
    }

    /// Computes visual spending analytics, burn rate, runway, and FX exposure over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_visual_analytics`].
    pub fn get_visual_analytics(
        &self,
        date_from: &str,
        date_to: &str,
    ) -> Result<VisualAnalyticsReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_visual_analytics(conn, date_from, date_to)
    }

    /// Computes visual spending analytics over `[date_from, date_to]` optionally filtered by tag and currency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_visual_analytics_filtered`].
    pub fn get_visual_analytics_filtered(
        &self,
        date_from: &str,
        date_to: &str,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<VisualAnalyticsReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_visual_analytics_filtered(
            conn,
            date_from,
            date_to,
            tag_name,
            currency_code,
        )
    }

    /// Computes a multi-month horizontal Profit & Loss matrix over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_multi_period_income_statement`].
    pub fn get_multi_period_income_statement(
        &self,
        date_from: &str,
        date_to: &str,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<MultiPeriodPnlReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_multi_period_income_statement(
            conn,
            date_from,
            date_to,
            tag_name,
            currency_code,
        )
    }

    /// Lists all budgets with utilization, rollover carry, and threshold status as of `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::list_budgets`].
    pub fn list_budgets(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<Vec<BudgetProgressItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::planning::list_budgets(conn, as_of_date)
    }

    /// Creates or updates a prefix-based budget in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::upsert_budget`].
    pub fn upsert_budget(
        &mut self,
        input: UpsertBudgetInput,
    ) -> Result<BudgetProgressItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::upsert_budget(conn, input)
    }

    /// Deletes a budget from the active vault by `budget_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::delete_budget`].
    pub fn delete_budget(&mut self, budget_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::delete_budget(conn, budget_id)
    }

    /// Lists all scheduled recurring entries with due telemetry relative to `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::list_scheduled`].
    pub fn list_scheduled(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<Vec<ScheduledEntryItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::planning::list_scheduled(conn, as_of_date)
    }

    /// Creates or updates a scheduled recurring entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::upsert_scheduled`].
    pub fn upsert_scheduled(
        &mut self,
        input: UpsertScheduledInput,
    ) -> Result<ScheduledEntryItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::upsert_scheduled(conn, input)
    }

    /// Deletes a scheduled recurring entry from the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::delete_scheduled`].
    pub fn delete_scheduled(&mut self, scheduled_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::delete_scheduled(conn, scheduled_id)
    }

    /// Atomically posts a scheduled entry and advances its `next_due_date` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::post_scheduled_now`].
    pub fn post_scheduled_now(
        &mut self,
        scheduled_id: &str,
        post_date: Option<&str>,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::post_scheduled_now(conn, scheduled_id, post_date)
    }

    /// Skips the current occurrence of a scheduled entry by advancing its `next_due_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::skip_scheduled`].
    pub fn skip_scheduled(
        &mut self,
        scheduled_id: &str,
    ) -> Result<ScheduledEntryItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::skip_scheduled(conn, scheduled_id)
    }

    /// Executes active due `auto_post` scheduled entries up to `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::run_auto_post_due_scheduled`].
    pub fn run_auto_post_due_scheduled(
        &mut self,
        as_of_date: Option<&str>,
    ) -> Result<Vec<LedgerEntryDetail>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::run_auto_post_due_scheduled(conn, as_of_date)
    }

    /// Counts active scheduled entries due on or before `as_of_date` (defaults to today UTC).
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::count_due_scheduled`].
    pub fn count_due_scheduled(&self, as_of_date: Option<&str>) -> Result<u32, FinncaError> {
        let conn = self.active_connection()?.conn();
        let resolved = as_of_date
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(|| Utc::now().format("%Y-%m-%d").to_string(), str::to_string);
        repositories::planning::count_due_scheduled(conn, &resolved)
    }

    /// Loads the statement reconciliation session for a single-currency account.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::get_reconciliation_session`].
    pub fn get_reconciliation_session(
        &self,
        account_id: &str,
    ) -> Result<ReconciliationSession, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reconciliation::get_reconciliation_session(conn, account_id)
    }

    /// Atomically verifies statement balance parity and locks selected postings as `Reconciled`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::complete_reconciliation`].
    pub fn complete_reconciliation(
        &mut self,
        input: CompleteReconciliationInput,
    ) -> Result<ReconciliationRecord, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::reconciliation::complete_reconciliation(conn, input)
    }

    /// Lists historical statement reconciliation records for `account_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::list_reconciliations`].
    pub fn list_reconciliations(
        &self,
        account_id: &str,
    ) -> Result<Vec<ReconciliationRecord>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reconciliation::list_reconciliations(conn, account_id)
    }

    /// Unlocks postings from a completed reconciliation session in `FlexiblePersonal` mode.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::undo_reconciliation`].
    pub fn undo_reconciliation(&mut self, reconciliation_id: &str) -> Result<u32, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::reconciliation::undo_reconciliation(conn, reconciliation_id)
    }

    /// Lists all automation rules ordered highest priority first.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::rules::list_rules`].
    pub fn list_rules(&self) -> Result<Vec<AutomationRuleItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::rules::list_rules(conn)
    }

    /// Creates or updates a payee/description automation rule in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::rules::upsert_rule`].
    pub fn upsert_rule(
        &mut self,
        input: &UpsertRuleInput,
    ) -> Result<AutomationRuleItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::rules::upsert_rule(conn, input)
    }

    /// Deletes an automation rule from the active vault by `rule_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::rules::delete_rule`].
    pub fn delete_rule(&mut self, rule_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::rules::delete_rule(conn, rule_id)
    }

    /// Previews a CSV, OFX/QFX, or Beancount import file with rule suggestions and duplicate checks.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::preview_import`].
    pub fn preview_import(
        &self,
        input: &PreviewImportInput,
    ) -> Result<ImportPreviewResult, FinncaError> {
        let conn = self.active_connection()?.conn();
        portability::preview_import(conn, input)
    }

    /// Executes a streaming import of CSV, OFX/QFX, or Beancount entries into the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::execute_import`].
    pub fn execute_import<F>(
        &mut self,
        input: &ExecuteImportInput,
        on_progress: F,
    ) -> Result<ImportSummary, FinncaError>
    where
        F: FnMut(ImportProgress),
    {
        let conn = self.active_connection_mut()?.conn_mut();
        portability::execute_import(conn, input, on_progress)
    }

    /// Exports the active vault ledger to `output_path` in `Csv`, `Json`, or `Beancount` format.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::export_ledger`].
    pub fn export_ledger<F>(
        &self,
        format: ExportFormat,
        output_path: &Path,
        on_progress: F,
    ) -> Result<ExportSummary, FinncaError>
    where
        F: FnMut(ExportProgress),
    {
        let conn = self.active_connection()?.conn();
        portability::export_ledger(conn, format, output_path, on_progress)
    }

    /// Exports the active vault ledger over an optional `[date_from, date_to]` range to `output_path`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::export::export_ledger_range`].
    pub fn export_ledger_range<F>(
        &self,
        format: ExportFormat,
        output_path: &Path,
        date_from: Option<&str>,
        date_to: Option<&str>,
        on_progress: F,
    ) -> Result<ExportSummary, FinncaError>
    where
        F: FnMut(ExportProgress),
    {
        let conn = self.active_connection()?.conn();
        portability::export::export_ledger_range(
            conn,
            format,
            output_path,
            date_from,
            date_to,
            on_progress,
        )
    }

    /// Creates a WAL-checkpointed, integrity-verified encrypted `.finnca` backup copy at `dest_path`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::export_encrypted_backup`].
    pub fn export_encrypted_backup<F>(
        &self,
        dest_path: &Path,
        on_progress: F,
    ) -> Result<BackupSummary, FinncaError>
    where
        F: FnMut(ExportProgress),
    {
        let active = self.active_connection()?;
        portability::export_encrypted_backup(active.conn(), active.path(), dest_path, on_progress)
    }

    /// Returns a shared reference to the active [`VaultConnection`].
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if no vault is unlocked.
    pub fn active_connection(&self) -> Result<&VaultConnection, FinncaError> {
        self.active_vault
            .as_ref()
            .map(|active| &active.conn)
            .ok_or(FinncaError::VaultLocked)
    }

    /// Returns a mutable reference to the active [`VaultConnection`].
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if no vault is unlocked.
    pub fn active_connection_mut(&mut self) -> Result<&mut VaultConnection, FinncaError> {
        self.active_vault
            .as_mut()
            .map(|active| &mut active.conn)
            .ok_or(FinncaError::VaultLocked)
    }
}

fn validate_vault_name(name: &str) -> Result<String, FinncaError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Vault name cannot be empty".to_string(),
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
        return Ok(PathBuf::from(trimmed));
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
                (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7)",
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

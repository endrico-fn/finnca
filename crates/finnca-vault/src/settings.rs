//! Per-vault configuration store persisted in the encrypted `vault_meta` table.

use chrono::NaiveDate;
use finnca_core::FinncaError;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

const KEY_BASE_CURRENCY: &str = "settings.base_currency";
const KEY_FISCAL_YEAR_START_MONTH: &str = "settings.fiscal_year_start_month";
const KEY_ACCOUNTING_POLICY: &str = "settings.accounting_policy";
const KEY_DATE_FORMAT: &str = "settings.date_format";
const KEY_DEFAULT_ENTRY_MODE: &str = "settings.default_entry_mode";
const KEY_TIMEOUT_SECONDS: &str = "settings.timeout_seconds";
const KEY_LOCK_ON_MINIMIZE: &str = "settings.lock_on_minimize";
const KEY_LOCK_ON_SUSPEND: &str = "settings.lock_on_suspend";
const KEY_DENSITY: &str = "settings.density";
const KEY_ANIMATION_LEVEL: &str = "settings.animation_level";
const KEY_PRIVACY_MODE_DEFAULT: &str = "settings.privacy_mode_default";
const KEY_LOCK_BEFORE_DATE: &str = "settings.lock_before_date";

/// Ledger immutability and period-closing enforcement policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
pub enum AccountingPolicy {
    /// Allows flexible personal edits with audit-safe warnings where appropriate.
    #[default]
    FlexiblePersonal,
    /// Enforces strict period locking and reversal-only accounting rules.
    StrictAudit,
}

impl AccountingPolicy {
    const fn as_str(self) -> &'static str {
        match self {
            Self::FlexiblePersonal => "FlexiblePersonal",
            Self::StrictAudit => "StrictAudit",
        }
    }

    fn parse(raw: &str) -> Result<Self, FinncaError> {
        match raw {
            "FlexiblePersonal" => Ok(Self::FlexiblePersonal),
            "StrictAudit" => Ok(Self::StrictAudit),
            _ => Err(FinncaError::StorageError {
                message: format!("invalid accounting_policy value '{raw}'"),
            }),
        }
    }
}

/// Preferred default ledger transaction entry mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
pub enum EntryMode {
    /// Fast two-line transfer/expense/income entry form.
    #[default]
    Quick,
    /// Full multi-posting split journal editor.
    Split,
}

impl EntryMode {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Quick => "Quick",
            Self::Split => "Split",
        }
    }

    pub(crate) fn from_str_db(raw: &str) -> Result<Self, FinncaError> {
        match raw {
            "Quick" => Ok(Self::Quick),
            "Split" => Ok(Self::Split),
            _ => Err(FinncaError::StorageError {
                message: format!("invalid default_entry_mode value '{raw}'"),
            }),
        }
    }
}

/// UI layout spacing density preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
pub enum UiDensity {
    /// High-information-density utilitarian spacing.
    #[default]
    Compact,
    /// Relaxed row and panel spacing.
    Comfortable,
}

impl UiDensity {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Compact => "Compact",
            Self::Comfortable => "Comfortable",
        }
    }

    fn parse(raw: &str) -> Result<Self, FinncaError> {
        match raw {
            "Compact" => Ok(Self::Compact),
            "Comfortable" => Ok(Self::Comfortable),
            _ => Err(FinncaError::StorageError {
                message: format!("invalid density value '{raw}'"),
            }),
        }
    }
}

/// UI motion and transition level preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
pub enum AnimationLevel {
    /// Standard crisp UI transitions.
    #[default]
    Full,
    /// Minimized motion for accessibility or distraction-free workflows.
    Reduced,
}

impl AnimationLevel {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Full => "Full",
            Self::Reduced => "Reduced",
        }
    }

    fn parse(raw: &str) -> Result<Self, FinncaError> {
        match raw {
            "Full" => Ok(Self::Full),
            "Reduced" => Ok(Self::Reduced),
            _ => Err(FinncaError::StorageError {
                message: format!("invalid animation_level value '{raw}'"),
            }),
        }
    }
}

/// Strongly typed per-vault settings stored inside the encrypted `vault_meta` table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultSettings {
    /// Primary reporting currency code (uppercase ISO-4217 or custom code).
    pub base_currency: String,
    /// Starting month of the fiscal year (`1..=12`, default `1`).
    pub fiscal_year_start_month: u8,
    /// Accounting immutability policy (default `FlexiblePersonal`).
    pub accounting_policy: AccountingPolicy,
    /// Display date format pattern (default `"YYYY-MM-DD"`).
    pub date_format: String,
    /// Default ledger composer mode (default `Quick`).
    pub default_entry_mode: EntryMode,
    /// Idle auto-lock timeout in seconds (`900` = 15m default; `0` = Never).
    pub timeout_seconds: u32,
    /// Whether minimizing the window immediately locks the vault.
    pub lock_on_minimize: bool,
    /// Whether OS suspend/sleep events immediately lock the vault.
    pub lock_on_suspend: bool,
    /// Visual row/panel density preference.
    pub density: UiDensity,
    /// Motion/animation preference.
    pub animation_level: AnimationLevel,
    /// Whether numeric balances start masked on unlock.
    pub privacy_mode_default: bool,
    /// Optional closed-period cutoff date (`YYYY-MM-DD`) enforced in `StrictAudit` mode.
    pub lock_before_date: Option<String>,
}

impl VaultSettings {
    /// Builds default [`VaultSettings`] initialized for `base_currency`.
    #[must_use]
    pub fn default_for_currency(base_currency: &str) -> Self {
        Self {
            base_currency: base_currency.trim().to_ascii_uppercase(),
            fiscal_year_start_month: 1,
            accounting_policy: AccountingPolicy::FlexiblePersonal,
            date_format: "YYYY-MM-DD".to_string(),
            default_entry_mode: EntryMode::Quick,
            timeout_seconds: 900,
            lock_on_minimize: false,
            lock_on_suspend: true,
            density: UiDensity::Compact,
            animation_level: AnimationLevel::Full,
            privacy_mode_default: false,
            lock_before_date: None,
        }
    }
}

pub(crate) fn validate_and_normalize(
    mut settings: VaultSettings,
) -> Result<VaultSettings, FinncaError> {
    settings.base_currency = settings.base_currency.trim().to_ascii_uppercase();
    if settings.base_currency.is_empty() {
        return Err(FinncaError::CurrencyNotFound {
            code: String::new(),
        });
    }

    if !(1..=12).contains(&settings.fiscal_year_start_month) {
        return Err(FinncaError::StorageError {
            message: format!(
                "fiscal_year_start_month must be between 1 and 12, got {}",
                settings.fiscal_year_start_month
            ),
        });
    }

    settings.date_format = settings.date_format.trim().to_string();
    if settings.date_format.is_empty() {
        return Err(FinncaError::StorageError {
            message: "date_format cannot be empty".to_string(),
        });
    }

    if let Some(raw_date) = settings.lock_before_date.as_deref() {
        let trimmed = raw_date.trim();
        validate_iso_date(trimmed)?;
        settings.lock_before_date = Some(trimmed.to_string());
    }

    Ok(settings)
}

/// Loads [`VaultSettings`] from `vault_meta`, filling any unset keys with defaults.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if querying `vault_meta` fails or any stored setting
/// contains an invalid value.
pub fn load_settings(conn: &Connection) -> Result<VaultSettings, FinncaError> {
    let mut stmt = conn
        .prepare("SELECT key, value FROM vault_meta WHERE key LIKE 'settings.%' ORDER BY key ASC")
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to prepare settings query: {err}"),
        })?;

    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to query vault settings: {err}"),
        })?;

    let mut settings = VaultSettings::default_for_currency("USD");
    for row_result in rows {
        let (key, value) = row_result.map_err(|err| FinncaError::StorageError {
            message: format!("failed reading vault settings row: {err}"),
        })?;
        apply_meta_entry(&mut settings, &key, &value)?;
    }

    Ok(settings)
}

/// Validates and atomically persists [`VaultSettings`] into the `vault_meta` table.
///
/// Safe to invoke either standalone or inside an existing `SQLite` transaction.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`] if `base_currency` is empty, or
/// [`FinncaError::StorageError`] if validation or `SQLite` persistence fails.
pub fn save_settings(conn: &Connection, settings: &VaultSettings) -> Result<(), FinncaError> {
    let normalized = validate_and_normalize(settings.clone())?;
    let mut sp = SavepointGuard::begin(conn, "finnca_save_settings")?;

    let month_str = normalized.fiscal_year_start_month.to_string();
    let timeout_str = normalized.timeout_seconds.to_string();
    let minimize_str = bool_to_str(normalized.lock_on_minimize);
    let suspend_str = bool_to_str(normalized.lock_on_suspend);
    let privacy_str = bool_to_str(normalized.privacy_mode_default);

    let pairs: [(&str, &str); 11] = [
        (KEY_BASE_CURRENCY, &normalized.base_currency),
        (KEY_FISCAL_YEAR_START_MONTH, &month_str),
        (KEY_ACCOUNTING_POLICY, normalized.accounting_policy.as_str()),
        (KEY_DATE_FORMAT, &normalized.date_format),
        (
            KEY_DEFAULT_ENTRY_MODE,
            normalized.default_entry_mode.as_str(),
        ),
        (KEY_TIMEOUT_SECONDS, &timeout_str),
        (KEY_LOCK_ON_MINIMIZE, minimize_str),
        (KEY_LOCK_ON_SUSPEND, suspend_str),
        (KEY_DENSITY, normalized.density.as_str()),
        (KEY_ANIMATION_LEVEL, normalized.animation_level.as_str()),
        (KEY_PRIVACY_MODE_DEFAULT, privacy_str),
    ];

    {
        let mut upsert = conn
            .prepare(
                "INSERT INTO vault_meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            )
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to prepare settings upsert: {err}"),
            })?;

        for (key, value) in pairs {
            upsert
                .execute(params![key, value])
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to persist setting '{key}': {err}"),
                })?;
        }

        if let Some(ref lock_date) = normalized.lock_before_date {
            upsert
                .execute(params![KEY_LOCK_BEFORE_DATE, lock_date])
                .map_err(|err| FinncaError::StorageError {
                    message: format!("failed to persist setting '{KEY_LOCK_BEFORE_DATE}': {err}"),
                })?;
        }
    }

    if normalized.lock_before_date.is_none() {
        conn.execute(
            "DELETE FROM vault_meta WHERE key = ?1",
            params![KEY_LOCK_BEFORE_DATE],
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to clear setting '{KEY_LOCK_BEFORE_DATE}': {err}"),
        })?;
    }

    sp.release()
}

fn apply_meta_entry(
    settings: &mut VaultSettings,
    key: &str,
    value: &str,
) -> Result<(), FinncaError> {
    match key {
        KEY_BASE_CURRENCY => {
            let trimmed = value.trim().to_ascii_uppercase();
            if trimmed.is_empty() {
                return Err(FinncaError::StorageError {
                    message: "stored settings.base_currency cannot be empty".to_string(),
                });
            }
            settings.base_currency = trimmed;
        }
        KEY_FISCAL_YEAR_START_MONTH => {
            let month: u8 = value.parse().map_err(|err| FinncaError::StorageError {
                message: format!("invalid fiscal_year_start_month '{value}': {err}"),
            })?;
            if !(1..=12).contains(&month) {
                return Err(FinncaError::StorageError {
                    message: format!("stored fiscal_year_start_month out of range: {month}"),
                });
            }
            settings.fiscal_year_start_month = month;
        }
        KEY_ACCOUNTING_POLICY => {
            settings.accounting_policy = AccountingPolicy::parse(value)?;
        }
        KEY_DATE_FORMAT => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return Err(FinncaError::StorageError {
                    message: "stored settings.date_format cannot be empty".to_string(),
                });
            }
            settings.date_format = trimmed.to_string();
        }
        KEY_DEFAULT_ENTRY_MODE => {
            settings.default_entry_mode = EntryMode::from_str_db(value)?;
        }
        KEY_TIMEOUT_SECONDS => {
            settings.timeout_seconds = value.parse().map_err(|err| FinncaError::StorageError {
                message: format!("invalid timeout_seconds '{value}': {err}"),
            })?;
        }
        KEY_LOCK_ON_MINIMIZE => {
            settings.lock_on_minimize = parse_bool(key, value)?;
        }
        KEY_LOCK_ON_SUSPEND => {
            settings.lock_on_suspend = parse_bool(key, value)?;
        }
        KEY_DENSITY => {
            settings.density = UiDensity::parse(value)?;
        }
        KEY_ANIMATION_LEVEL => {
            settings.animation_level = AnimationLevel::parse(value)?;
        }
        KEY_PRIVACY_MODE_DEFAULT => {
            settings.privacy_mode_default = parse_bool(key, value)?;
        }
        KEY_LOCK_BEFORE_DATE => {
            let trimmed = value.trim();
            validate_iso_date(trimmed)?;
            settings.lock_before_date = Some(trimmed.to_string());
        }
        _ => {}
    }
    Ok(())
}

fn validate_iso_date(value: &str) -> Result<(), FinncaError> {
    if value.len() != 10 || NaiveDate::parse_from_str(value, "%Y-%m-%d").is_err() {
        return Err(FinncaError::StorageError {
            message: format!("lock_before_date must be a valid YYYY-MM-DD date, got '{value}'"),
        });
    }
    Ok(())
}

const fn bool_to_str(value: bool) -> &'static str {
    if value { "true" } else { "false" }
}

fn parse_bool(key: &str, raw: &str) -> Result<bool, FinncaError> {
    match raw {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(FinncaError::StorageError {
            message: format!("invalid boolean value '{raw}' for setting '{key}'"),
        }),
    }
}

struct SavepointGuard<'a> {
    conn: &'a Connection,
    name: &'static str,
    active: bool,
}

impl<'a> SavepointGuard<'a> {
    fn begin(conn: &'a Connection, name: &'static str) -> Result<Self, FinncaError> {
        conn.execute_batch(&format!("SAVEPOINT {name};"))
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to start savepoint '{name}': {err}"),
            })?;
        Ok(Self {
            conn,
            name,
            active: true,
        })
    }

    fn release(&mut self) -> Result<(), FinncaError> {
        self.conn
            .execute_batch(&format!("RELEASE SAVEPOINT {};", self.name))
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to release savepoint '{}': {err}", self.name),
            })?;
        self.active = false;
        Ok(())
    }
}

impl Drop for SavepointGuard<'_> {
    fn drop(&mut self) {
        if self.active {
            let _ = self.conn.execute_batch(&format!(
                "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name};",
                name = self.name
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use crate::crypto::KdfParams;
    use crate::db::{VaultConnection, apply_migrations};

    use super::{
        AccountingPolicy, AnimationLevel, EntryMode, UiDensity, VaultSettings, load_settings,
        save_settings,
    };

    #[test]
    fn settings_roundtrip_and_optional_clear() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let vault_path = dir.path().join("settings.finnca");
        let mut vault =
            VaultConnection::create_new(&vault_path, "settings-pass", KdfParams::fast_for_tests())?;
        apply_migrations(vault.conn_mut())?;

        let mut custom = VaultSettings::default_for_currency("idr");
        custom.fiscal_year_start_month = 7;
        custom.accounting_policy = AccountingPolicy::StrictAudit;
        custom.date_format = "DD/MM/YYYY".to_string();
        custom.default_entry_mode = EntryMode::Split;
        custom.timeout_seconds = 0;
        custom.lock_on_minimize = true;
        custom.lock_on_suspend = false;
        custom.density = UiDensity::Comfortable;
        custom.animation_level = AnimationLevel::Reduced;
        custom.privacy_mode_default = true;
        custom.lock_before_date = Some("2025-12-31".to_string());

        save_settings(vault.conn(), &custom)?;
        let loaded = load_settings(vault.conn())?;
        assert_eq!(loaded, custom);

        custom.lock_before_date = None;
        save_settings(vault.conn(), &custom)?;
        let reloaded = load_settings(vault.conn())?;
        assert_eq!(reloaded.lock_before_date, None);
        Ok(())
    }
}

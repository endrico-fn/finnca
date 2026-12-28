//! Vault currency catalog management, manual FX rate desk, and multi-currency FX exposure.

use std::collections::{BTreeMap, BTreeSet};

use finnca_core::{
    AccountType, FinncaError, FxRatePreference, FxRateType, validate_custom_exponent,
    validate_iso_date,
};
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::settings::load_settings;

use super::{account_type_from_str, lookup_currency, map_sqlite_error, parse_exponent_i64};

const DEFAULT_FX_LIST_LIMIT: u32 = 100;
const MAX_FX_LIST_LIMIT: u32 = 500;

/// Complete vault currency entry including activation status and posting usage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultCurrencyItem {
    /// Canonical uppercase ISO-4217 or custom currency code.
    pub code: String,
    /// Display name of the currency.
    pub name: String,
    /// Display currency symbol.
    pub symbol: String,
    /// Minor-unit decimal exponent (`0..=8`).
    pub exponent: u8,
    /// `true` if added by the user rather than seeded from ISO-4217.
    pub is_custom: bool,
    /// Whether this currency is active in entry and account selectors.
    pub is_active: bool,
    /// `true` when this currency is the vault's configured base reporting currency.
    pub is_base: bool,
    /// Number of ledger postings referencing this currency.
    pub posting_count: u32,
}

/// Input payload for [`add_custom_currency`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AddCustomCurrencyInput {
    /// Custom uppercase ASCII currency code (`2..=10` characters).
    pub code: String,
    /// Human-readable currency name.
    pub name: String,
    /// Short display symbol.
    pub symbol: String,
    /// Minor-unit decimal exponent (`0..=8`).
    pub exponent: u8,
}

/// Input payload for [`record_fx_rate`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecordFxRateInput {
    /// Source currency code.
    pub from_currency: String,
    /// Destination currency code.
    pub to_currency: String,
    /// Strictly positive decimal rate string (`1 from_currency = rate to_currency`).
    pub rate_decimal: String,
    /// Provenance classification (`Spot`, `Closing`, `Average`, `Executed`).
    pub rate_type: FxRateType,
    /// Observation date (`YYYY-MM-DD`).
    pub observed_at: String,
}

/// Recorded foreign-exchange rate row returned by [`list_fx_rates`] and [`record_fx_rate`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FxRateRecord {
    /// Unique rate identifier (`UUID v7`).
    pub id: String,
    /// Source currency code.
    pub from_currency: String,
    /// Destination currency code.
    pub to_currency: String,
    /// Normalized positive decimal rate string.
    pub rate_decimal: String,
    /// Provenance classification.
    pub rate_type: FxRateType,
    /// Effective observation date (`YYYY-MM-DD`).
    pub observed_at: String,
    /// Rate origin (`manual` or `transaction`).
    pub source: String,
    /// `true` when `source == "manual"` and no ledger posting references this rate.
    pub can_delete: bool,
}

/// Filter parameters for [`list_fx_rates`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FxRateFilter {
    /// Optional source currency filter.
    pub from_currency: Option<String>,
    /// Optional destination currency filter.
    pub to_currency: Option<String>,
    /// Maximum rows to return (`0` defaults to `100`, clamped to `500`).
    pub limit: u32,
}

/// Multi-currency net asset, liability, and Selinger trading position for one currency.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CurrencyExposureItem {
    /// Currency code.
    pub currency_code: String,
    /// Display symbol.
    pub symbol: String,
    /// Minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Signed sum of non-`Draft` `Asset` postings in native minor units.
    pub assets_minor: i64,
    /// Signed magnitude of non-`Draft` `Liability` obligations in native minor units (`-SUM(amount_minor)`).
    pub liabilities_minor: i64,
    /// Net native exposure (`assets_minor - liabilities_minor`).
    pub net_native_minor: i64,
    /// Cumulative Selinger `Trading:FX:<CCY>` clearing balance in native minor units.
    pub trading_position_minor: i64,
    /// `net_native_minor` translated to `base_currency` at latest available FX rate, if reachable.
    pub base_equivalent_minor: Option<i64>,
    /// Latest effective conversion rate (`1 currency_code = rate base_currency`), if reachable.
    pub latest_rate_decimal: Option<String>,
}

/// Multi-currency FX exposure summary returned by [`get_fx_exposure`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FxExposureReport {
    /// Vault base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Per-currency asset/liability/trading exposure rows sorted by currency code.
    pub items: Vec<CurrencyExposureItem>,
    /// Foreign currencies lacking a reachable FX rate to `base_currency`.
    pub missing_fx_currencies: Vec<String>,
}

/// Lists all currencies in the vault (active and inactive) ordered by code.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if database queries fail.
pub fn list_all_currencies(conn: &Connection) -> Result<Vec<VaultCurrencyItem>, FinncaError> {
    let settings = load_settings(conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT
                 c.code,
                 c.name,
                 c.symbol,
                 c.exponent,
                 c.is_custom,
                 c.is_active,
                 COALESCE(pc.cnt, 0)
             FROM currencies c
             LEFT JOIN (
                 SELECT currency_code, COUNT(*) AS cnt
                 FROM postings
                 GROUP BY currency_code
             ) pc ON pc.currency_code = c.code
             ORDER BY c.code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare vault currency catalog query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute vault currency catalog query", &err))?;

    let mut items = Vec::new();
    for row_res in rows {
        let (code, name, symbol, exponent_i64, is_custom_i64, is_active_i64, count_i64) =
            row_res.map_err(|err| map_sqlite_error("failed to read vault currency row", &err))?;
        let exponent = parse_exponent_i64(&code, exponent_i64)?;
        let posting_count = parse_posting_count_i64(&code, count_i64)?;
        let is_base = code == settings.base_currency;
        items.push(VaultCurrencyItem {
            code,
            name,
            symbol,
            exponent,
            is_custom: is_custom_i64 != 0,
            is_active: is_active_i64 != 0,
            is_base,
            posting_count,
        });
    }

    Ok(items)
}

/// Activates or deactivates a currency in the vault catalog.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`] if `code` does not exist, or [`FinncaError::StorageError`]
/// when attempting to disable `base_currency` or a currency referenced by ledger postings.
pub fn set_currency_active(
    conn: &Connection,
    code: &str,
    active: bool,
) -> Result<VaultCurrencyItem, FinncaError> {
    let normalized = code.trim().to_ascii_uppercase();
    if normalized.is_empty() {
        return Err(FinncaError::CurrencyNotFound { code: normalized });
    }

    let settings = load_settings(conn)?;
    let existing = load_vault_currency_item(conn, &normalized, &settings.base_currency)?;

    if !active {
        if existing.is_base {
            return Err(FinncaError::StorageError {
                message: format!(
                    "Cannot deactivate base reporting currency '{}'",
                    existing.code
                ),
            });
        }
        if existing.posting_count > 0 {
            return Err(FinncaError::StorageError {
                message: format!(
                    "Cannot deactivate currency '{}' while ledger postings reference it",
                    existing.code
                ),
            });
        }
    }

    conn.execute(
        "UPDATE currencies SET is_active = ?1 WHERE code = ?2",
        params![i64::from(active), normalized],
    )
    .map_err(|err| map_sqlite_error("failed to update currency active state", &err))?;

    load_vault_currency_item(conn, &normalized, &settings.base_currency)
}

/// Registers a new custom currency in the vault `currencies` table.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`] for invalid exponent, or [`FinncaError::StorageError`]
/// for invalid code/name/symbol or duplicate currency code.
pub fn add_custom_currency(
    conn: &Connection,
    input: &AddCustomCurrencyInput,
) -> Result<VaultCurrencyItem, FinncaError> {
    validate_custom_exponent(input.exponent)?;

    let code = input.code.trim().to_ascii_uppercase();
    if !(2..=10).contains(&code.len())
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
        || !code.bytes().any(|byte| byte.is_ascii_uppercase())
    {
        return Err(FinncaError::StorageError {
            message: format!(
                "Custom currency code '{}' must be 2 to 10 uppercase ASCII characters",
                input.code.trim()
            ),
        });
    }

    let name = input.name.trim();
    if name.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Custom currency name cannot be empty".to_string(),
        });
    }

    let symbol = input.symbol.trim();
    if symbol.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Custom currency symbol cannot be empty".to_string(),
        });
    }

    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM currencies WHERE code = ?1)",
            params![&code],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to check currency uniqueness", &err))?;
    if exists {
        return Err(FinncaError::StorageError {
            message: format!("Currency '{code}' already exists in this vault"),
        });
    }

    conn.execute(
        "INSERT INTO currencies (code, name, symbol, exponent, is_custom, is_active)
         VALUES (?1, ?2, ?3, ?4, 1, 1)",
        params![code, name, symbol, i64::from(input.exponent)],
    )
    .map_err(|err| map_sqlite_error("failed to insert custom currency", &err))?;

    let settings = load_settings(conn)?;
    load_vault_currency_item(conn, &code, &settings.base_currency)
}

/// Records a manual foreign-exchange rate snapshot in `fx_rates`.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`], [`FinncaError::InvalidFxRate`], or [`FinncaError::StorageError`].
pub fn record_fx_rate(
    conn: &Connection,
    input: &RecordFxRateInput,
) -> Result<FxRateRecord, FinncaError> {
    let from_meta = lookup_currency(conn, &input.from_currency)?;
    let to_meta = lookup_currency(conn, &input.to_currency)?;

    if from_meta.code == to_meta.code {
        return Err(FinncaError::InvalidFxRate {
            reason: "source and target currencies must differ".to_string(),
        });
    }

    let observed_at = input.observed_at.trim();
    validate_iso_date(observed_at)?;

    let raw_rate = input.rate_decimal.trim();
    if raw_rate.is_empty() || raw_rate.contains('_') {
        return Err(FinncaError::InvalidFxRate {
            reason: "FX rate must be a positive decimal without underscores".to_string(),
        });
    }
    let parsed = Decimal::from_str_exact(raw_rate).map_err(|err| FinncaError::InvalidFxRate {
        reason: format!("invalid FX rate '{raw_rate}': {err}"),
    })?;
    if parsed <= Decimal::ZERO {
        return Err(FinncaError::InvalidFxRate {
            reason: "FX rate must be greater than zero".to_string(),
        });
    }
    let normalized_rate = parsed.normalize().to_string();
    let id = Uuid::now_v7().to_string();

    conn.execute(
        "INSERT INTO fx_rates (id, from_currency, to_currency, rate_decimal, rate_type, observed_at, source)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'manual')",
        params![
            id,
            from_meta.code,
            to_meta.code,
            normalized_rate,
            input.rate_type.as_str(),
            observed_at,
        ],
    )
    .map_err(|err| map_sqlite_error("failed to insert FX rate snapshot", &err))?;

    Ok(FxRateRecord {
        id,
        from_currency: from_meta.code,
        to_currency: to_meta.code,
        rate_decimal: normalized_rate,
        rate_type: input.rate_type,
        observed_at: observed_at.to_string(),
        source: "manual".to_string(),
        can_delete: true,
    })
}

/// Lists FX rate records matching `filter`, excluding Draft-only transaction snapshots.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if queries or stored enum values fail.
pub fn list_fx_rates(
    conn: &Connection,
    filter: &FxRateFilter,
) -> Result<Vec<FxRateRecord>, FinncaError> {
    let mut clauses = vec![
        "(fx.source != 'transaction' OR EXISTS (
            SELECT 1 FROM postings p
            JOIN journal_entries je ON je.id = p.entry_id
            WHERE p.fx_rate_id = fx.id AND je.status != 'Draft'
        ))"
        .to_string(),
    ];
    let mut params_vec: Vec<SqlValue> = Vec::new();

    if let Some(from) = filter
        .from_currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let idx = params_vec.len() + 1;
        params_vec.push(SqlValue::Text(from.to_ascii_uppercase()));
        clauses.push(format!("fx.from_currency = ?{idx}"));
    }

    if let Some(to) = filter
        .to_currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let idx = params_vec.len() + 1;
        params_vec.push(SqlValue::Text(to.to_ascii_uppercase()));
        clauses.push(format!("fx.to_currency = ?{idx}"));
    }

    let limit = if filter.limit == 0 {
        DEFAULT_FX_LIST_LIMIT
    } else {
        filter.limit.min(MAX_FX_LIST_LIMIT)
    };
    let limit_idx = params_vec.len() + 1;
    params_vec.push(SqlValue::Integer(i64::from(limit)));

    let sql = format!(
        "SELECT
             fx.id,
             fx.from_currency,
             fx.to_currency,
             fx.rate_decimal,
             fx.rate_type,
             fx.observed_at,
             fx.source,
             (fx.source = 'manual' AND NOT EXISTS (
                 SELECT 1 FROM postings p WHERE p.fx_rate_id = fx.id
             )) AS can_delete
         FROM fx_rates fx
         WHERE {}
         ORDER BY fx.observed_at DESC, fx.id DESC
         LIMIT ?{limit_idx}",
        clauses.join(" AND ")
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| map_sqlite_error("failed to prepare FX rate listing query", &err))?;

    let rows = stmt
        .query_map(params_from_iter(params_vec.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, bool>(7)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute FX rate listing query", &err))?;

    let mut items = Vec::new();
    for row_res in rows {
        let (
            id,
            from_currency,
            to_currency,
            rate_decimal,
            rate_type_raw,
            observed_at,
            source,
            can_delete,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read FX rate row", &err))?;
        items.push(FxRateRecord {
            id,
            from_currency,
            to_currency,
            rate_decimal,
            rate_type: FxRateType::from_str_db(&rate_type_raw)?,
            observed_at,
            source,
            can_delete,
        });
    }

    Ok(items)
}

/// Deletes an unreferenced manual FX rate by `rate_id`.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidFxRate`] if the rate does not exist, is system-generated, or is
/// referenced by postings, or [`FinncaError::StorageError`] on DB failure.
pub fn delete_fx_rate(conn: &Connection, rate_id: &str) -> Result<(), FinncaError> {
    let trimmed = rate_id.trim();
    let row_opt: Option<(String, bool)> = conn
        .query_row(
            "SELECT
                 source,
                 EXISTS(SELECT 1 FROM postings WHERE fx_rate_id = fx_rates.id)
             FROM fx_rates
             WHERE id = ?1",
            params![trimmed],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to look up FX rate for deletion", &err))?;

    let Some((source, is_referenced)) = row_opt else {
        return Err(FinncaError::InvalidFxRate {
            reason: format!("FX rate '{trimmed}' was not found"),
        });
    };

    if source != "manual" {
        return Err(FinncaError::InvalidFxRate {
            reason: "only manually recorded FX rates can be deleted".to_string(),
        });
    }
    if is_referenced {
        return Err(FinncaError::InvalidFxRate {
            reason: "FX rate is referenced by ledger postings and cannot be deleted".to_string(),
        });
    }

    conn.execute("DELETE FROM fx_rates WHERE id = ?1", params![trimmed])
        .map_err(|err| map_sqlite_error("failed to delete FX rate", &err))?;
    Ok(())
}

/// Computes native and base-currency FX exposure across all active non-`Draft` ledger currencies.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`], [`FinncaError::InvalidFxRate`], or [`FinncaError::StorageError`].
/// Computes net asset/liability/trading exposure per currency converted at latest market rates.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`], [`FinncaError::InvalidFxRate`], or [`FinncaError::StorageError`].
pub fn get_fx_exposure(conn: &Connection) -> Result<FxExposureReport, FinncaError> {
    get_fx_exposure_as_of(conn, None)
}

/// Computes net asset/liability/trading exposure per currency as of optional `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`], [`FinncaError::InvalidFxRate`], or [`FinncaError::StorageError`].
pub fn get_fx_exposure_as_of(
    conn: &Connection,
    as_of_date: Option<&str>,
) -> Result<FxExposureReport, FinncaError> {
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let (resolved_cutoff, pref) = match as_of_date.map(str::trim).filter(|s| !s.is_empty()) {
        Some(date) => {
            validate_iso_date(date)?;
            (Some(date.to_string()), FxRatePreference::Closing)
        }
        None => (None, FxRatePreference::Spot),
    };
    let rate_cutoff = resolved_cutoff.as_deref().unwrap_or("9999-12-31");
    let graph = super::load_active_fx_graph(conn)?;
    let by_currency = load_exposure_by_currency(conn, resolved_cutoff.as_deref())?;

    let mut items = Vec::with_capacity(by_currency.len());
    let mut missing_set = BTreeSet::new();

    for (code, acc) in by_currency {
        let net_native_minor = acc
            .assets_minor
            .checked_sub(acc.liabilities_minor)
            .ok_or_else(|| FinncaError::InvalidAmount {
                input: acc.assets_minor.to_string(),
                reason: "net native FX exposure overflowed i64".to_string(),
            })?;

        let base_equivalent_minor = graph.resolve_conversion(
            net_native_minor,
            &code,
            acc.exponent,
            &base_meta.code,
            base_meta.exponent,
            rate_cutoff,
            &base_meta.code,
            pref,
        );
        let latest_rate_decimal = graph
            .resolve_rate_decimal(&code, &base_meta.code, rate_cutoff, &base_meta.code, pref)
            .map(|rate| rate.to_string());

        if code != base_meta.code && base_equivalent_minor.is_none() {
            missing_set.insert(code.clone());
        }

        items.push(CurrencyExposureItem {
            currency_code: code,
            symbol: acc.symbol,
            exponent: acc.exponent,
            assets_minor: acc.assets_minor,
            liabilities_minor: acc.liabilities_minor,
            net_native_minor,
            trading_position_minor: acc.trading_position_minor,
            base_equivalent_minor,
            latest_rate_decimal,
        });
    }

    Ok(FxExposureReport {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        items,
        missing_fx_currencies: missing_set.into_iter().collect(),
    })
}

struct ExposureAccumulator {
    symbol: String,
    exponent: u8,
    assets_minor: i64,
    liabilities_minor: i64,
    trading_position_minor: i64,
}

fn load_exposure_by_currency(
    conn: &Connection,
    date_to: Option<&str>,
) -> Result<BTreeMap<String, ExposureAccumulator>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT
                 p.currency_code,
                 c.symbol,
                 c.exponent,
                 a.account_type,
                 SUM(p.amount_minor)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN accounts a ON a.id = p.account_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE je.status != 'Draft'
               AND (?1 IS NULL OR je.entry_date <= ?1)
               AND a.account_type IN ('Asset', 'Liability', 'Trading')
             GROUP BY p.currency_code, c.symbol, c.exponent, a.account_type
             ORDER BY p.currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare FX exposure query", &err))?;

    let rows = stmt
        .query_map(params![date_to], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute FX exposure query", &err))?;

    let mut by_currency: BTreeMap<String, ExposureAccumulator> = BTreeMap::new();
    for row_res in rows {
        let (code, symbol, exponent_i64, type_raw, raw_sum) =
            row_res.map_err(|err| map_sqlite_error("failed to read FX exposure row", &err))?;
        let exponent = parse_exponent_i64(&code, exponent_i64)?;
        let account_type = account_type_from_str(&type_raw)?;

        let entry = by_currency
            .entry(code)
            .or_insert_with(|| ExposureAccumulator {
                symbol,
                exponent,
                assets_minor: 0,
                liabilities_minor: 0,
                trading_position_minor: 0,
            });

        match account_type {
            AccountType::Asset => {
                entry.assets_minor = entry.assets_minor.checked_add(raw_sum).ok_or_else(|| {
                    FinncaError::InvalidAmount {
                        input: raw_sum.to_string(),
                        reason: "FX exposure asset sum overflowed i64".to_string(),
                    }
                })?;
            }
            AccountType::Liability => {
                let liability_mag =
                    raw_sum
                        .checked_neg()
                        .ok_or_else(|| FinncaError::InvalidAmount {
                            input: raw_sum.to_string(),
                            reason: "FX exposure liability negation overflowed i64".to_string(),
                        })?;
                entry.liabilities_minor = entry
                    .liabilities_minor
                    .checked_add(liability_mag)
                    .ok_or_else(|| FinncaError::InvalidAmount {
                        input: liability_mag.to_string(),
                        reason: "FX exposure liability sum overflowed i64".to_string(),
                    })?;
            }
            AccountType::Trading => {
                entry.trading_position_minor = entry
                    .trading_position_minor
                    .checked_add(raw_sum)
                    .ok_or_else(|| FinncaError::InvalidAmount {
                        input: raw_sum.to_string(),
                        reason: "FX exposure trading sum overflowed i64".to_string(),
                    })?;
            }
            AccountType::Equity | AccountType::Income | AccountType::Expense => {}
        }
    }

    Ok(by_currency)
}

fn parse_posting_count_i64(code: &str, count_i64: i64) -> Result<u32, FinncaError> {
    u32::try_from(count_i64).map_err(|err| FinncaError::StorageError {
        message: format!("posting count for currency '{code}' exceeds u32 ({count_i64}): {err}"),
    })
}

fn load_vault_currency_item(
    conn: &Connection,
    code: &str,
    base_currency: &str,
) -> Result<VaultCurrencyItem, FinncaError> {
    let row_opt: Option<(String, String, String, i64, i64, i64, i64)> = conn
        .query_row(
            "SELECT
                 c.code,
                 c.name,
                 c.symbol,
                 c.exponent,
                 c.is_custom,
                 c.is_active,
                 (SELECT COUNT(*) FROM postings p WHERE p.currency_code = c.code)
             FROM currencies c
             WHERE c.code = ?1",
            params![code],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load currency record", &err))?;

    let Some((resolved_code, name, symbol, exponent_i64, is_custom_i64, is_active_i64, count_i64)) =
        row_opt
    else {
        return Err(FinncaError::CurrencyNotFound {
            code: code.to_string(),
        });
    };

    let exponent = parse_exponent_i64(&resolved_code, exponent_i64)?;
    let posting_count = parse_posting_count_i64(&resolved_code, count_i64)?;
    let is_base = resolved_code == base_currency;
    Ok(VaultCurrencyItem {
        code: resolved_code,
        name,
        symbol,
        exponent,
        is_custom: is_custom_i64 != 0,
        is_active: is_active_i64 != 0,
        is_base,
        posting_count,
    })
}

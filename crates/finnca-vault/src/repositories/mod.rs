//! Persistence repositories and shared double-entry database helpers.

pub mod account_register;
pub mod accounts;
pub mod audit;
pub mod currencies;
pub mod ledger;
pub mod planning;
pub mod reconciliation;
pub mod reports;
pub mod rules;
pub mod tags;

use std::collections::HashMap;

use crate::time::{today_local_iso, utc_now_iso};
use finnca_core::{
    AccountPath, AccountType, CashFlowActivity, FinncaError, FxGraph, FxRatePoint,
    FxRatePreference, FxRateType, validate_custom_exponent, validate_iso_date,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const OPENING_BALANCES_PATH: &str = "Equity:Opening-Balances";
const OPENING_BALANCES_CANONICAL: &str = "equity:opening-balances";

/// Compact currency metadata resolved from the vault `currencies` table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CurrencyMeta {
    /// Canonical uppercase ISO-4217 or custom currency code.
    pub code: String,
    /// Display currency symbol (e.g. `$`, `Rp`).
    pub symbol: String,
    /// Minor-unit decimal exponent (`0..=8`).
    pub exponent: u8,
}

/// Verifies inside `SQLite` that `entry_id` has at least two postings and sums to zero per currency.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`] if fewer than 2 postings exist for `entry_id`,
/// [`FinncaError::UnbalancedJournal`] if any currency sum is non-zero, or
/// [`FinncaError::StorageError`] if querying `postings` fails.
pub fn verify_entry_balanced_in_db(conn: &Connection, entry_id: &str) -> Result<(), FinncaError> {
    let posting_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM postings WHERE entry_id = ?1",
            params![entry_id],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to count journal postings", &err))?;

    if posting_count < 2 {
        return Err(FinncaError::InvalidAmount {
            input: format!("{posting_count} posting(s)"),
            reason: "journal entry must contain at least 2 postings".to_string(),
        });
    }

    let mut stmt = conn
        .prepare(
            "SELECT currency_code, SUM(amount_minor)
             FROM postings
             WHERE entry_id = ?1
             GROUP BY currency_code
             HAVING SUM(amount_minor) != 0
             ORDER BY currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare zero-sum verification query", &err))?;

    let mut rows = stmt
        .query(params![entry_id])
        .map_err(|err| map_sqlite_error("failed to execute zero-sum verification query", &err))?;

    if let Some(row) = rows
        .next()
        .map_err(|err| map_sqlite_error("failed to read zero-sum verification row", &err))?
    {
        let currency: String = row
            .get(0)
            .map_err(|err| map_sqlite_error("failed to read unbalanced currency code", &err))?;
        let delta_minor: i64 = row
            .get(1)
            .map_err(|err| map_sqlite_error("failed to read unbalanced delta", &err))?;
        return Err(FinncaError::UnbalancedJournal {
            currency,
            delta_minor,
        });
    }

    Ok(())
}

/// Ensures `Equity:Opening-Balances` exists and is unarchived, returning its account identifier.
///
/// # Errors
///
/// Returns [`FinncaError::AccountArchived`] if `Equity:Opening-Balances` exists and is archived,
/// or [`FinncaError::StorageError`] if querying or inserting into `accounts` fails.
pub fn ensure_opening_balances_account(tx: &Transaction<'_>) -> Result<String, FinncaError> {
    ensure_opening_balances_account_for_currency(tx, None)
}

pub(crate) fn ensure_opening_balances_account_for_currency(
    tx: &Transaction<'_>,
    currency_code: Option<&str>,
) -> Result<String, FinncaError> {
    let existing_opt: Option<(String, String, Option<String>, i64, i64)> = tx
        .query_row(
            "SELECT id, path, currency_code, is_archived, is_placeholder
             FROM accounts
             WHERE canonical_path = ?1",
            params![OPENING_BALANCES_CANONICAL],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()
        .map_err(|err| {
            map_sqlite_error("failed to look up Equity:Opening-Balances account", &err)
        })?;

    if let Some((existing_id, existing_path, pinned_ccy, is_archived, is_placeholder)) =
        existing_opt
    {
        if is_archived != 0 {
            return Err(FinncaError::AccountArchived {
                path: existing_path,
            });
        }
        if is_placeholder != 0 {
            return Err(FinncaError::InvalidAccountPath {
                path: existing_path,
                reason: "placeholder accounts cannot receive opening balance postings".to_string(),
            });
        }
        if let (Some(expected), Some(actual)) = (pinned_ccy.as_deref(), currency_code)
            && expected != actual
        {
            return Err(FinncaError::CurrencyMismatch {
                account_path: existing_path,
                expected: expected.to_string(),
                actual: actual.to_string(),
            });
        }
        return Ok(existing_id);
    }

    let parsed = AccountPath::parse(OPENING_BALANCES_PATH)?;
    let new_id = Uuid::now_v7().to_string();
    let now_iso = utc_now_iso();

    tx.execute(
        "INSERT INTO accounts
            (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at, cash_flow_activity, is_cash_equivalent)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, 0, 0, ?6, ?7, 0)",
        params![
            new_id,
            parsed.as_str(),
            parsed.canonical_key(),
            account_type_to_str(AccountType::Equity),
            "Opening balance equity offset",
            now_iso,
            CashFlowActivity::Financing.as_str(),
        ],
    )
    .map_err(|err| map_sqlite_error("failed to provision Equity:Opening-Balances account", &err))?;

    Ok(new_id)
}

/// Ensures `Trading:FX:<CCY>` exists as a system clearing account and returns its identifier.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`] if `currency_code` does not exist in `currencies`,
/// [`FinncaError::InvalidAccountPath`] if the derived path fails validation, or
/// [`FinncaError::StorageError`] if database operations fail.
pub fn ensure_trading_fx_account(
    tx: &Transaction<'_>,
    currency_code: &str,
) -> Result<String, FinncaError> {
    let meta = lookup_currency(tx, currency_code)?;
    let path_str = format!("Trading:FX:{}", meta.code);
    let parsed = AccountPath::parse(&path_str)?;
    let canonical = parsed.canonical_key();

    if let Some(existing_id) = find_account_id_by_canonical(tx, &canonical)? {
        return Ok(existing_id);
    }

    let new_id = Uuid::now_v7().to_string();
    let now_iso = utc_now_iso();
    let description = format!("System FX trading clearing account for {}", meta.code);

    tx.execute(
        "INSERT INTO accounts
            (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at, cash_flow_activity, is_cash_equivalent)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 0, ?7, ?8, 0)",
        params![
            new_id,
            parsed.as_str(),
            canonical,
            account_type_to_str(AccountType::Trading),
            meta.code,
            description,
            now_iso,
            CashFlowActivity::Operating.as_str(),
        ],
    )
    .map_err(|err| map_sqlite_error("failed to provision Trading:FX clearing account", &err))?;

    Ok(new_id)
}

/// Looks up normalized currency metadata from the vault `currencies` table.
///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`] if `code` is empty or missing from `currencies`,
/// or [`FinncaError::StorageError`] if the database query or stored exponent is invalid.
pub fn lookup_currency(conn: &Connection, code: &str) -> Result<CurrencyMeta, FinncaError> {
    let normalized = code.trim().to_ascii_uppercase();
    if normalized.is_empty() {
        return Err(FinncaError::CurrencyNotFound { code: normalized });
    }

    let row_opt: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT code, symbol, exponent FROM currencies WHERE code = ?1",
            params![normalized],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to query currency metadata", &err))?;

    let Some((resolved_code, symbol, exponent_i64)) = row_opt else {
        return Err(FinncaError::CurrencyNotFound { code: normalized });
    };

    let exponent = parse_exponent_i64(&resolved_code, exponent_i64)?;

    Ok(CurrencyMeta {
        code: resolved_code,
        symbol,
        exponent,
    })
}

/// Converts `amount_minor` from `from_ccy` into `to_ccy` using the latest recorded `fx_rates` row
/// (direct, exact inverse, or 1-hop triangulation).
///
/// Returns `Ok(Some(amount_minor))` when `from_ccy == to_ccy`, `Ok(None)` when no reachable rate
/// exists in `fx_rates`, or the exact `Decimal`-rounded minor-unit conversion.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`] if exponents or converted output overflow,
/// [`FinncaError::InvalidFxRate`] if a stored FX rate is malformed, non-positive, or overflows,
/// or [`FinncaError::StorageError`] if querying `fx_rates` fails.
pub fn convert_minor_using_latest_fx(
    conn: &Connection,
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    to_ccy: &str,
    to_exp: u8,
) -> Result<Option<i64>, FinncaError> {
    validate_custom_exponent(from_exp)?;
    validate_custom_exponent(to_exp)?;

    let from = from_ccy.trim().to_ascii_uppercase();
    let to = to_ccy.trim().to_ascii_uppercase();

    if from == to {
        if from_exp != to_exp {
            return Err(FinncaError::InvalidAmount {
                input: to_exp.to_string(),
                reason: format!(
                    "mismatched exponents ({from_exp} vs {to_exp}) for currency {from}"
                ),
            });
        }
        return Ok(Some(amount_minor));
    }

    let graph = load_active_fx_graph(conn)?;
    let target = CurrencyMeta {
        code: to,
        symbol: String::new(),
        exponent: to_exp,
    };
    convert_to_base_with_graph(
        &graph,
        amount_minor,
        &from,
        from_exp,
        &target,
        "9999-12-31",
        FxRatePreference::Spot,
    )
}

pub(crate) fn convert_to_base_with_graph(
    graph: &FxGraph,
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    to_meta: &CurrencyMeta,
    as_of_date: &str,
    pref: FxRatePreference,
) -> Result<Option<i64>, FinncaError> {
    validate_custom_exponent(from_exp)?;
    validate_custom_exponent(to_meta.exponent)?;

    let from = from_ccy.trim().to_ascii_uppercase();
    let to = to_meta.code.trim().to_ascii_uppercase();

    if from == to {
        if from_exp != to_meta.exponent {
            return Err(FinncaError::InvalidAmount {
                input: to_meta.exponent.to_string(),
                reason: format!(
                    "mismatched exponents ({from_exp} vs {}) for currency {from}",
                    to_meta.exponent
                ),
            });
        }
        return Ok(Some(amount_minor));
    }

    let converted = graph.resolve_conversion(
        amount_minor,
        &from,
        from_exp,
        &to,
        to_meta.exponent,
        as_of_date,
        &to,
        pref,
    );
    if converted.is_some() {
        return Ok(converted);
    }

    if graph
        .resolve_rate_decimal(&from, &to, as_of_date, &to, pref)
        .is_some()
    {
        return Err(FinncaError::InvalidAmount {
            input: amount_minor.to_string(),
            reason: format!("FX conversion overflowed 64-bit minor units for {from}/{to}"),
        });
    }

    Ok(None)
}

pub(crate) fn lookup_currency_cached(
    conn: &Connection,
    cache: &mut HashMap<String, CurrencyMeta>,
    code: &str,
) -> Result<CurrencyMeta, FinncaError> {
    let normalized = code.trim().to_ascii_uppercase();
    if let Some(cached) = cache.get(&normalized) {
        return Ok(cached.clone());
    }
    let meta = lookup_currency(conn, &normalized)?;
    cache.insert(meta.code.clone(), meta.clone());
    Ok(meta)
}

pub(crate) const fn account_type_to_str(kind: AccountType) -> &'static str {
    kind.as_str()
}

pub(crate) fn account_type_from_str(raw: &str) -> Result<AccountType, FinncaError> {
    AccountType::from_str_db(raw)
}

pub(crate) fn map_sqlite_error(context: &str, err: &rusqlite::Error) -> FinncaError {
    FinncaError::StorageError {
        message: format!("{context}: {err}"),
    }
}

pub(crate) fn normalize_optional(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|s| !s.is_empty())
}

pub(crate) fn escape_like_pattern(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Returns inclusive-start and exclusive-end B-tree range bounds (`"{p}:"`, `"{p};"`) matching
/// every descendant `canonical_path` under `canonical_path` without `LIKE ... ESCAPE`.
pub(crate) fn canonical_subtree_bounds(canonical_path: &str) -> (String, String) {
    (format!("{canonical_path}:"), format!("{canonical_path};"))
}

pub(crate) fn resolve_as_of_date(as_of_date: Option<&str>) -> Result<String, FinncaError> {
    match normalize_optional(as_of_date) {
        Some(raw) => {
            validate_iso_date(raw)?;
            Ok(raw.to_string())
        }
        None => Ok(today_local_iso()),
    }
}

pub(crate) fn checked_add_i64(acc: i64, val: i64, context: &str) -> Result<i64, FinncaError> {
    acc.checked_add(val)
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: val.to_string(),
            reason: format!("{context} overflowed signed 64-bit minor units"),
        })
}

pub(crate) fn checked_sub_i64(lhs: i64, rhs: i64, context: &str) -> Result<i64, FinncaError> {
    lhs.checked_sub(rhs)
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: rhs.to_string(),
            reason: format!("{context} overflowed signed 64-bit minor units"),
        })
}

pub(crate) fn checked_neg_i64(val: i64, context: &str) -> Result<i64, FinncaError> {
    val.checked_neg().ok_or_else(|| FinncaError::InvalidAmount {
        input: val.to_string(),
        reason: format!("{context} negation overflowed signed 64-bit minor units"),
    })
}

/// Live single-shot workspace status telemetry for UI headers and statuslines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultTelemetry {
    /// `true` when every non-`Draft` posting across every currency sums to zero.
    pub books_balanced: bool,
    /// Currency codes with non-zero global ledger drift (empty when balanced).
    pub drift_currencies: Vec<String>,
    /// Number of non-system, non-archived user accounts.
    pub account_count: u32,
    /// Number of active scheduled entries due on or before today (local date).
    pub due_scheduled_count: u32,
    /// Total journal entries in the vault.
    pub entry_count: u32,
}

/// Computes compact vault status telemetry in lightweight indexed SQL queries.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `SQLite` queries fail.
pub fn get_vault_telemetry(conn: &Connection) -> Result<VaultTelemetry, FinncaError> {
    get_vault_telemetry_with_balance(conn, None)
}

/// Computes compact vault status telemetry, optionally reusing a precomputed `(books_balanced, drift_currencies)`
/// result so repeated statusline polls avoid full-ledger balance scans while the vault is unchanged.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `SQLite` queries fail.
pub fn get_vault_telemetry_with_balance(
    conn: &Connection,
    precomputed_balance: Option<(bool, Vec<String>)>,
) -> Result<VaultTelemetry, FinncaError> {
    let (books_balanced, drift_currencies) = match precomputed_balance {
        Some(cached) => cached,
        None => ledger::check_books_balanced(conn)?,
    };
    let acct_i64: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM accounts WHERE is_system = 0 AND is_archived = 0",
            [],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to count user accounts", &err))?;
    let account_count = parse_count_u32("user account count", acct_i64)?;
    let entry_i64: i64 = conn
        .query_row("SELECT COUNT(*) FROM journal_entries", [], |row| row.get(0))
        .map_err(|err| map_sqlite_error("failed to count journal entries", &err))?;
    let entry_count = parse_count_u32("journal entry count", entry_i64)?;
    let today = today_local_iso();
    let due_scheduled_count = planning::count_due_scheduled(conn, &today)?;

    Ok(VaultTelemetry {
        books_balanced,
        drift_currencies,
        account_count,
        due_scheduled_count,
        entry_count,
    })
}

pub(crate) fn parse_count_u32(label: &str, count_i64: i64) -> Result<u32, FinncaError> {
    u32::try_from(count_i64).map_err(|err| FinncaError::StorageError {
        message: format!("{label} count out of u32 range ({count_i64}): {err}"),
    })
}

fn find_account_id_by_canonical(
    conn: &Connection,
    canonical_path: &str,
) -> Result<Option<String>, FinncaError> {
    conn.query_row(
        "SELECT id FROM accounts WHERE canonical_path = ?1",
        params![canonical_path],
        |row| row.get(0),
    )
    .optional()
    .map_err(|err| map_sqlite_error("failed to look up account by canonical path", &err))
}

pub(crate) fn ensure_account_eligible(
    path: &str,
    is_system: bool,
    is_placeholder: bool,
    is_archived: bool,
    disallowed_context: &str,
) -> Result<(), FinncaError> {
    if is_system {
        return Err(FinncaError::InvalidAccountPath {
            path: path.to_string(),
            reason: format!("system accounts cannot be {disallowed_context}"),
        });
    }
    if is_placeholder {
        return Err(FinncaError::InvalidAccountPath {
            path: path.to_string(),
            reason: format!("placeholder group accounts cannot be {disallowed_context}"),
        });
    }
    if is_archived {
        return Err(FinncaError::AccountArchived {
            path: path.to_string(),
        });
    }
    Ok(())
}

pub(crate) fn parse_exponent_i64(code: &str, exponent_i64: i64) -> Result<u8, FinncaError> {
    let exponent = u8::try_from(exponent_i64).map_err(|err| FinncaError::StorageError {
        message: format!("currency '{code}' has invalid exponent {exponent_i64}: {err}"),
    })?;
    validate_custom_exponent(exponent)?;
    Ok(exponent)
}

pub(crate) fn load_active_fx_graph(conn: &Connection) -> Result<FxGraph, FinncaError> {
    load_active_fx_graph_for_entry(conn, None)
}

pub(crate) fn load_active_fx_graph_for_entry(
    conn: &Connection,
    include_draft_entry_id: Option<&str>,
) -> Result<FxGraph, FinncaError> {
    let rates = load_active_fx_rate_points_for_entry(conn, include_draft_entry_id)?;
    Ok(FxGraph::new(&rates))
}

fn load_active_fx_rate_points_for_entry(
    conn: &Connection,
    include_draft_entry_id: Option<&str>,
) -> Result<Vec<FxRatePoint>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT from_currency, to_currency, rate_decimal, observed_at, rate_type
             FROM fx_rates
             WHERE (
                 source != 'transaction'
                 OR EXISTS (
                     SELECT 1 FROM postings p
                     JOIN journal_entries je ON je.id = p.entry_id
                     WHERE p.fx_rate_id = fx_rates.id
                       AND (je.status != 'Draft' OR (?1 IS NOT NULL AND je.id = ?1))
                 )
             )
             ORDER BY observed_at DESC, id DESC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare active FX rate query", &err))?;

    let rows = stmt
        .query_map(params![include_draft_entry_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute active FX rate query", &err))?;

    let mut points = Vec::new();
    for row_res in rows {
        let (from_currency, to_currency, raw_rate, observed_at, rate_type_raw) =
            row_res.map_err(|err| map_sqlite_error("failed to read FX rate row", &err))?;
        let trimmed_rate = raw_rate.trim();
        if trimmed_rate.contains('_') {
            return Err(FinncaError::InvalidFxRate {
                reason: format!(
                    "stored FX rate '{raw_rate}' for {from_currency}/{to_currency} contains underscores"
                ),
            });
        }
        let rate = Decimal::from_str_exact(trimmed_rate).map_err(|err| FinncaError::InvalidFxRate {
            reason: format!(
                "stored FX rate '{raw_rate}' for {from_currency}/{to_currency} is invalid: {err}"
            ),
        })?;
        if rate <= Decimal::ZERO {
            return Err(FinncaError::InvalidFxRate {
                reason: format!(
                    "stored FX rate '{raw_rate}' for {from_currency}/{to_currency} must be positive"
                ),
            });
        }
        validate_iso_date(observed_at.trim())?;
        let rate_type = FxRateType::from_str_db(&rate_type_raw)?;
        points.push(FxRatePoint {
            from_currency,
            to_currency,
            rate_decimal: rate.normalize().to_string(),
            observed_at,
            rate_type: Some(rate_type),
        });
    }

    Ok(points)
}

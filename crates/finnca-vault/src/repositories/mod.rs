//! Persistence repositories and shared double-entry database helpers.

pub mod accounts;
pub mod ledger;
pub mod tags;

use chrono::Utc;
use finnca_core::{
    AccountPath, AccountType, FinncaError, parse_decimal_to_minor, validate_custom_exponent,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use rust_decimal::{Decimal, RoundingStrategy};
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
    let existing_opt: Option<(String, String, Option<String>, i64)> = tx
        .query_row(
            "SELECT id, path, currency_code, is_archived
             FROM accounts
             WHERE canonical_path = ?1",
            params![OPENING_BALANCES_CANONICAL],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|err| {
            map_sqlite_error("failed to look up Equity:Opening-Balances account", &err)
        })?;

    if let Some((existing_id, existing_path, pinned_ccy, is_archived)) = existing_opt {
        if is_archived != 0 {
            return Err(FinncaError::AccountArchived {
                path: existing_path,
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
    let now_iso = Utc::now().to_rfc3339();

    tx.execute(
        "INSERT INTO accounts
            (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5, 0, 0, ?6)",
        params![
            new_id,
            parsed.as_str(),
            parsed.canonical_key(),
            account_type_to_str(AccountType::Equity),
            "Opening balance equity offset",
            now_iso,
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
    let now_iso = Utc::now().to_rfc3339();
    let description = format!("System FX trading clearing account for {}", meta.code);

    tx.execute(
        "INSERT INTO accounts
            (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 0, ?7)",
        params![
            new_id,
            parsed.as_str(),
            canonical,
            account_type_to_str(AccountType::Trading),
            meta.code,
            description,
            now_iso,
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

    let exponent = u8::try_from(exponent_i64).map_err(|err| FinncaError::StorageError {
        message: format!("currency '{resolved_code}' has invalid exponent {exponent_i64}: {err}"),
    })?;
    validate_custom_exponent(exponent)?;

    Ok(CurrencyMeta {
        code: resolved_code,
        symbol,
        exponent,
    })
}

/// Converts `amount_minor` from `from_ccy` into `to_ccy` using the latest recorded `fx_rates` row.
///
/// Returns `Ok(Some(amount_minor))` when `from_ccy == to_ccy`, `Ok(None)` when no direct or
/// inverse rate exists in `fx_rates`, or the exact `Decimal`-rounded minor-unit conversion.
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

    let effective_rate = if let Some(direct_rate) = query_latest_fx_rate(conn, &from, &to)? {
        direct_rate
    } else if let Some(inverse_rate) = query_latest_fx_rate(conn, &to, &from)? {
        Decimal::ONE
            .checked_div(inverse_rate)
            .ok_or_else(|| FinncaError::InvalidFxRate {
                reason: format!("failed to invert FX rate for {to}/{from}"),
            })?
    } else {
        return Ok(None);
    };

    let from_major = Decimal::new(amount_minor, u32::from(from_exp));
    let converted_major =
        from_major
            .checked_mul(effective_rate)
            .ok_or_else(|| FinncaError::InvalidFxRate {
                reason: format!("FX conversion overflowed for {from}/{to}"),
            })?;
    let rounded = converted_major
        .round_dp_with_strategy(u32::from(to_exp), RoundingStrategy::MidpointAwayFromZero);
    let converted_minor = parse_decimal_to_minor(&rounded.to_string(), to_exp)?;
    Ok(Some(converted_minor))
}

pub(crate) const fn account_type_to_str(kind: AccountType) -> &'static str {
    match kind {
        AccountType::Asset => "Asset",
        AccountType::Liability => "Liability",
        AccountType::Equity => "Equity",
        AccountType::Income => "Income",
        AccountType::Expense => "Expense",
        AccountType::Trading => "Trading",
    }
}

pub(crate) fn account_type_from_str(raw: &str) -> Result<AccountType, FinncaError> {
    match raw {
        "Asset" => Ok(AccountType::Asset),
        "Liability" => Ok(AccountType::Liability),
        "Equity" => Ok(AccountType::Equity),
        "Income" => Ok(AccountType::Income),
        "Expense" => Ok(AccountType::Expense),
        "Trading" => Ok(AccountType::Trading),
        _ => Err(FinncaError::StorageError {
            message: format!("invalid account_type value '{raw}'"),
        }),
    }
}

pub(crate) fn map_sqlite_error(context: &str, err: &rusqlite::Error) -> FinncaError {
    FinncaError::StorageError {
        message: format!("{context}: {err}"),
    }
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

fn query_latest_fx_rate(
    conn: &Connection,
    from_ccy: &str,
    to_ccy: &str,
) -> Result<Option<Decimal>, FinncaError> {
    let raw_opt: Option<String> = conn
        .query_row(
            "SELECT rate_decimal
             FROM fx_rates
             WHERE from_currency = ?1 AND to_currency = ?2
               AND (
                 source != 'transaction'
                 OR EXISTS (
                   SELECT 1 FROM postings p
                   JOIN journal_entries je ON je.id = p.entry_id
                   WHERE p.fx_rate_id = fx_rates.id AND je.status != 'Draft'
                 )
               )
             ORDER BY observed_at DESC, id DESC
             LIMIT 1",
            params![from_ccy, to_ccy],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to query latest FX rate", &err))?;

    let Some(raw_rate) = raw_opt else {
        return Ok(None);
    };

    let rate =
        Decimal::from_str_exact(raw_rate.trim()).map_err(|err| FinncaError::InvalidFxRate {
            reason: format!(
                "stored FX rate '{raw_rate}' for {from_ccy}/{to_ccy} is invalid: {err}"
            ),
        })?;
    if rate <= Decimal::ZERO {
        return Err(FinncaError::InvalidFxRate {
            reason: format!("stored FX rate '{raw_rate}' for {from_ccy}/{to_ccy} must be positive"),
        });
    }

    Ok(Some(rate))
}

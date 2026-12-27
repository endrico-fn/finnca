//! Multi-currency Trial Balance statement builder verifying per-currency debit/credit equality.

use std::collections::BTreeMap;

use finnca_core::{FinncaError, validate_iso_date};
use rusqlite::{Connection, params};

use crate::repositories::{
    account_type_from_str, checked_add_i64, checked_sub_i64, map_sqlite_error, parse_exponent_i64,
};

use super::super::{TrialBalanceCurrencyTotal, TrialBalanceReport, TrialBalanceRow};

/// Computes the native per-currency Trial Balance as of `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates or storage errors.
pub fn get_trial_balance(
    conn: &Connection,
    as_of_date: &str,
) -> Result<TrialBalanceReport, FinncaError> {
    let as_of = as_of_date.trim().to_string();
    validate_iso_date(&as_of)?;

    let mut stmt = conn
        .prepare(
            "SELECT
                 a.id,
                 a.path,
                 a.account_type,
                 a.is_system,
                 p.currency_code,
                 c.symbol,
                 c.exponent,
                 COALESCE(SUM(CASE WHEN p.amount_minor > 0 THEN p.amount_minor ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN p.amount_minor < 0 THEN -p.amount_minor ELSE 0 END), 0)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN accounts a ON a.id = p.account_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE je.status != 'Draft'
               AND je.entry_date <= ?1
             GROUP BY a.id, a.path, a.account_type, a.is_system, p.currency_code, c.symbol, c.exponent
             ORDER BY a.path ASC, p.currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare trial balance query", &err))?;

    let raw_rows = stmt
        .query_map(params![as_of], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute trial balance query", &err))?;

    let mut rows = Vec::new();
    let mut totals_by_ccy: BTreeMap<String, (String, u8, i64, i64)> = BTreeMap::new();

    for row_res in raw_rows {
        let (
            account_id,
            path,
            type_raw,
            is_system_i64,
            currency_code,
            symbol,
            exponent_i64,
            debit_minor,
            credit_minor,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read trial balance row", &err))?;

        let exponent = parse_exponent_i64(&currency_code, exponent_i64)?;
        let account_type = account_type_from_str(&type_raw)?;
        let ending_balance_minor =
            checked_sub_i64(debit_minor, credit_minor, "trial balance ending balance")?;

        let entry = totals_by_ccy
            .entry(currency_code.clone())
            .or_insert_with(|| (symbol.clone(), exponent, 0, 0));
        entry.2 = checked_add_i64(entry.2, debit_minor, "trial balance currency debit total")?;
        entry.3 = checked_add_i64(entry.3, credit_minor, "trial balance currency credit total")?;

        rows.push(TrialBalanceRow {
            account_id,
            path,
            account_type,
            is_system: is_system_i64 != 0,
            currency_code,
            symbol,
            exponent,
            debit_minor,
            credit_minor,
            ending_balance_minor,
        });
    }

    let mut totals = Vec::with_capacity(totals_by_ccy.len());
    for (currency_code, (symbol, exponent, total_debit_minor, total_credit_minor)) in totals_by_ccy
    {
        totals.push(TrialBalanceCurrencyTotal {
            currency_code,
            symbol,
            exponent,
            total_debit_minor,
            total_credit_minor,
            balanced: total_debit_minor == total_credit_minor,
        });
    }
    let all_balanced = totals.iter().all(|total| total.balanced);

    Ok(TrialBalanceReport {
        as_of_date: as_of,
        rows,
        totals,
        all_balanced,
    })
}

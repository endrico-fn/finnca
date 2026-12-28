//! Immutable posting-time base-currency valuation snapshots.

use finnca_core::{FinncaError, FxRatePreference, FxRateType, parse_decimal_to_minor};
use rusqlite::{Connection, OptionalExtension, params};
use rust_decimal::{Decimal, RoundingStrategy};

use crate::settings::load_settings;

use super::super::{
    load_active_fx_graph_for_entry, lookup_currency, map_sqlite_error, parse_exponent_i64,
};

/// Persists missing base-currency snapshots for every posting of a `Draft` entry.
///
/// Snapshots are written once, before the entry becomes `Posted`, so historical
/// reports remain reproducible even if FX observations are later corrected or
/// removed. Postings without a reachable rate stay `NULL` and reports fall back
/// to live conversion while surfacing the currency as missing.
pub(crate) fn persist_missing_posting_valuations(
    conn: &Connection,
    entry_id: &str,
) -> Result<(), FinncaError> {
    let entry_date: String = conn
        .query_row(
            "SELECT entry_date FROM journal_entries WHERE id = ?1",
            params![entry_id],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to load entry date for valuation", &err))?;

    let pending = load_unvalued_postings(conn, entry_id)?;
    if pending.is_empty() {
        return Ok(());
    }

    let settings = load_settings(conn)?;
    let base = lookup_currency(conn, &settings.base_currency)?;
    // Include this entry's own transaction FX rates even though status is still 'Draft'
    // prior to the immutable transition to 'Posted'.
    let graph = load_active_fx_graph_for_entry(conn, Some(entry_id))?;

    let mut update = conn
        .prepare(
            "UPDATE postings
             SET base_amount_minor = ?2,
                 base_currency_code = ?3,
                 fx_rate_type = ?4,
                 fx_rate_decimal = ?5
             WHERE id = ?1",
        )
        .map_err(|err| map_sqlite_error("failed to prepare posting valuation update", &err))?;

    for (posting_id, currency_code, exponent_i64, amount_minor, fx_rate_id) in pending {
        let exponent = parse_exponent_i64(&currency_code, exponent_i64)?;
        let (base_amount, rate, rate_type) = if currency_code == base.code {
            (amount_minor, Decimal::ONE, FxRateType::Executed)
        } else if let Some((converted, executed_rate)) = try_direct_executed_conversion(
            conn,
            fx_rate_id.as_deref(),
            amount_minor,
            &currency_code,
            exponent,
            &base.code,
            base.exponent,
        )? {
            (converted, executed_rate, FxRateType::Executed)
        } else {
            let Some(rate) = graph.resolve_rate_decimal(
                &currency_code,
                &base.code,
                &entry_date,
                &base.code,
                FxRatePreference::Spot,
            ) else {
                continue;
            };
            let Some(converted) = graph.resolve_conversion(
                amount_minor,
                &currency_code,
                exponent,
                &base.code,
                base.exponent,
                &entry_date,
                &base.code,
                FxRatePreference::Spot,
            ) else {
                return Err(FinncaError::InvalidAmount {
                    input: amount_minor.to_string(),
                    reason: format!(
                        "FX conversion overflowed 64-bit minor units for {currency_code}/{}",
                        base.code
                    ),
                });
            };
            (converted, rate, FxRateType::Spot)
        };

        update
            .execute(params![
                posting_id,
                base_amount,
                base.code,
                rate_type.as_str(),
                rate.normalize().to_string(),
            ])
            .map_err(|err| map_sqlite_error("failed to persist posting valuation", &err))?;
    }

    Ok(())
}

fn try_direct_executed_conversion(
    conn: &Connection,
    fx_rate_id: Option<&str>,
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    base_ccy: &str,
    base_exp: u8,
) -> Result<Option<(i64, Decimal)>, FinncaError> {
    let Some(rate_id) = fx_rate_id else {
        return Ok(None);
    };
    let row: Option<(String, String, String)> = conn
        .query_row(
            "SELECT from_currency, to_currency, rate_decimal FROM fx_rates WHERE id = ?1",
            params![rate_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load posting executed FX rate", &err))?;

    let Some((rate_from, rate_to, raw_decimal)) = row else {
        return Ok(None);
    };
    let Ok(rate_val) = Decimal::from_str_exact(raw_decimal.trim()) else {
        return Ok(None);
    };
    if rate_val <= Decimal::ZERO {
        return Ok(None);
    }

    let from_major = Decimal::new(amount_minor, u32::from(from_exp));
    let (converted_major, effective_rate) = if rate_from == from_ccy && rate_to == base_ccy {
        let Some(major) = from_major.checked_mul(rate_val) else {
            return Err(FinncaError::InvalidAmount {
                input: amount_minor.to_string(),
                reason: format!("FX conversion overflowed for {from_ccy}/{base_ccy}"),
            });
        };
        (major, rate_val)
    } else if rate_from == base_ccy && rate_to == from_ccy {
        let Some(major) = from_major.checked_div(rate_val) else {
            return Err(FinncaError::InvalidAmount {
                input: amount_minor.to_string(),
                reason: format!("FX conversion overflowed for {from_ccy}/{base_ccy}"),
            });
        };
        let Some(inv_rate) = Decimal::ONE.checked_div(rate_val) else {
            return Ok(None);
        };
        (major, inv_rate)
    } else {
        return Ok(None);
    };

    let rounded = converted_major
        .round_dp_with_strategy(u32::from(base_exp), RoundingStrategy::MidpointAwayFromZero);
    let minor = parse_decimal_to_minor(&rounded.to_string(), base_exp).map_err(|_| {
        FinncaError::InvalidAmount {
            input: amount_minor.to_string(),
            reason: format!(
                "FX conversion overflowed 64-bit minor units for {from_ccy}/{base_ccy}"
            ),
        }
    })?;
    Ok(Some((minor, effective_rate)))
}

type PendingPosting = (String, String, i64, i64, Option<String>);

fn load_unvalued_postings(
    conn: &Connection,
    entry_id: &str,
) -> Result<Vec<PendingPosting>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.currency_code, c.exponent, p.amount_minor, p.fx_rate_id
             FROM postings p
             JOIN currencies c ON c.code = p.currency_code
             WHERE p.entry_id = ?1 AND p.base_amount_minor IS NULL
             ORDER BY p.sort_order ASC, p.id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare unvalued posting query", &err))?;
    let rows = stmt
        .query_map(params![entry_id], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute unvalued posting query", &err))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| map_sqlite_error("failed to read unvalued posting", &err))?);
    }
    Ok(out)
}

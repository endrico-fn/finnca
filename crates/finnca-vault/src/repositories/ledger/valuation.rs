//! Immutable posting-time base-currency valuation snapshots.

use finnca_core::{FinncaError, FxRatePreference, FxRateType};
use rusqlite::{Connection, params};
use rust_decimal::Decimal;

use crate::settings::load_settings;

use super::super::{load_active_fx_graph, lookup_currency, map_sqlite_error, parse_exponent_i64};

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
    let graph = load_active_fx_graph(conn)?;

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

    for (posting_id, currency_code, exponent_i64, amount_minor) in pending {
        let exponent = parse_exponent_i64(&currency_code, exponent_i64)?;
        let (base_amount, rate, rate_type) = if currency_code == base.code {
            (amount_minor, Decimal::ONE, FxRateType::Executed)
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

type PendingPosting = (String, String, i64, i64);

fn load_unvalued_postings(
    conn: &Connection,
    entry_id: &str,
) -> Result<Vec<PendingPosting>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.currency_code, c.exponent, p.amount_minor
             FROM postings p
             JOIN currencies c ON c.code = p.currency_code
             WHERE p.entry_id = ?1 AND p.base_amount_minor IS NULL
             ORDER BY p.sort_order ASC, p.id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare unvalued posting query", &err))?;
    let rows = stmt
        .query_map(params![entry_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute unvalued posting query", &err))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| map_sqlite_error("failed to read unvalued posting", &err))?);
    }
    Ok(out)
}

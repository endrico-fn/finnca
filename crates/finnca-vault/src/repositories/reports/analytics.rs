//! Visual spending breakdown, burn rate, liquidity runway, and currency exposure reports.

use std::collections::{BTreeMap, BTreeSet};

use finnca_core::{AccountType, FinncaError, FxGraph};
use jiff::civil::Date;
use rusqlite::Connection;
use rust_decimal::{Decimal, RoundingStrategy};

use crate::settings::load_settings;
use crate::time::{days_between, parse_date};

use super::super::currencies::get_fx_exposure_as_of;
use super::super::{CurrencyMeta, load_active_fx_graph, lookup_currency};
use super::{
    DailySpendPoint, MAX_DAILY_GAPFILL_DAYS, ReportPostingRow, VisualAnalyticsReport,
    build_breakdown_items, checked_add_i64, compute_liquid_cash_as_of,
    compute_period_months_decimal, convert_posting_historical, load_postings_filtered,
    sum_income_expense_range, validate_date_range,
};

/// Computes visual spending analytics, burn rate, runway, and FX exposure over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing currencies, invalid FX rates, or storage errors.
pub fn get_visual_analytics(
    conn: &Connection,
    date_from: &str,
    date_to: &str,
) -> Result<VisualAnalyticsReport, FinncaError> {
    get_visual_analytics_filtered(conn, date_from, date_to, None, None)
}

/// Computes visual spending analytics, burn rate, runway, and FX exposure over `[date_from, date_to]`
/// optionally filtered by tag name and/or currency code.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing currencies, invalid FX rates, or storage errors.
pub fn get_visual_analytics_filtered(
    conn: &Connection,
    date_from: &str,
    date_to: &str,
    tag_name: Option<&str>,
    currency_code: Option<&str>,
) -> Result<VisualAnalyticsReport, FinncaError> {
    let (from_str, to_str) = validate_date_range(date_from, date_to)?;
    let d_from = parse_date(&from_str)?;
    let d_to = parse_date(&to_str)?;

    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;
    let all_postings_to_end =
        load_postings_filtered(conn, None, &to_str, tag_name, currency_code, false)?;

    let mut missing_fx = BTreeSet::new();
    let (_, total_expense_minor, expense_by_prefix) = sum_income_expense_range(
        all_postings_to_end
            .iter()
            .filter(|row| row.entry_date >= from_str && row.entry_date <= to_str),
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let daily_spending = build_daily_spending_series(
        &all_postings_to_end,
        (d_from, d_to, &from_str, &to_str),
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    // Liquid cash runway must measure actual cash reserves as of `to_str` (not scoped by
    // expense tags, which rarely appear on cash deposits and would falsely collapse runway to 0).
    let liquidity_postings = if tag_name.is_some_and(|t| !t.trim().is_empty()) {
        Some(load_postings_filtered(
            conn,
            None,
            &to_str,
            None,
            currency_code,
            false,
        )?)
    } else {
        None
    };
    let liquidity_slice = liquidity_postings
        .as_deref()
        .unwrap_or(&all_postings_to_end);
    let liquid_assets_minor = compute_liquid_cash_as_of(
        liquidity_slice.iter(),
        &to_str,
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;
    let (avg_monthly_burn_minor, runway_months) =
        compute_burn_and_runway(total_expense_minor, liquid_assets_minor, d_from, d_to)?;

    let exposure = get_fx_exposure_as_of(conn, Some(&to_str))?;
    for ccy in exposure.missing_fx_currencies {
        missing_fx.insert(ccy);
    }

    Ok(VisualAnalyticsReport {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        date_from: from_str,
        date_to: to_str,
        expense_breakdown: build_breakdown_items(expense_by_prefix, total_expense_minor),
        daily_spending,
        currency_exposure: exposure.items,
        avg_monthly_burn_minor,
        liquid_assets_minor,
        runway_months,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

fn build_daily_spending_series(
    postings: &[ReportPostingRow],
    span: (Date, Date, &str, &str),
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<Vec<DailySpendPoint>, FinncaError> {
    let (d_from, d_to, from_str, to_str) = span;
    let mut daily_totals: BTreeMap<String, i64> = BTreeMap::new();
    for row in postings {
        if row.account_type != AccountType::Expense
            || row.entry_date.as_str() < from_str
            || row.entry_date.as_str() > to_str
        {
            continue;
        }
        let Some(converted) = convert_posting_historical(row, base_meta, graph, missing_fx)? else {
            continue;
        };
        let acc = daily_totals.entry(row.entry_date.clone()).or_insert(0);
        *acc = checked_add_i64(*acc, converted, "visual analytics daily spend")?;
    }

    let span_days = days_between(d_from, d_to) + 1;
    let mut daily_spending = Vec::new();
    if span_days <= MAX_DAILY_GAPFILL_DAYS {
        let mut cur = d_from;
        while cur <= d_to {
            let key = cur.to_string();
            let outflow_minor = daily_totals.get(&key).copied().unwrap_or(0);
            daily_spending.push(DailySpendPoint {
                date: key,
                outflow_minor,
            });
            let Ok(next) = cur.tomorrow() else {
                break;
            };
            cur = next;
        }
    } else {
        for (date, outflow_minor) in daily_totals {
            daily_spending.push(DailySpendPoint {
                date,
                outflow_minor,
            });
        }
    }
    Ok(daily_spending)
}

fn compute_burn_and_runway(
    total_expense_minor: i64,
    liquid_assets_minor: i64,
    d_from: Date,
    d_to: Date,
) -> Result<(i64, Option<String>), FinncaError> {
    let months_divisor = compute_period_months_decimal(d_from, d_to)?;
    let avg_monthly_burn_minor = if total_expense_minor <= 0 {
        0
    } else {
        let avg_dec = (Decimal::from(total_expense_minor) / months_divisor)
            .round_dp_with_strategy(0, RoundingStrategy::MidpointAwayFromZero);
        i64::try_from(avg_dec).map_err(|_| FinncaError::InvalidAmount {
            input: total_expense_minor.to_string(),
            reason: "average monthly burn overflows signed 64-bit minor units".to_string(),
        })?
    };

    let runway_months = if avg_monthly_burn_minor <= 0 {
        None
    } else {
        let mut runway = (Decimal::from(liquid_assets_minor.max(0))
            / Decimal::from(avg_monthly_burn_minor))
        .round_dp_with_strategy(1, RoundingStrategy::MidpointAwayFromZero);
        runway.rescale(1);
        Some(runway.to_string())
    };

    Ok((avg_monthly_burn_minor, runway_months))
}

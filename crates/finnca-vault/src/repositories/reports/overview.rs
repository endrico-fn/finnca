//! Executive overview KPIs, period deltas, and net worth / cashflow time-series builders.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{Datelike, Months, NaiveDate, TimeDelta};
use finnca_core::{
    AccountType, FinncaError, FxRatePreference, compute_delta_pct, compute_savings_rate_pct,
    fiscal_year_start_date,
};
use rusqlite::Connection;

use crate::settings::load_settings;

use super::super::{load_active_fx_graph, lookup_currency};
use super::statements::earliest_non_draft_date;
use super::{
    CashflowPoint, CashflowSeries, NetWorthPoint, NetWorthSeries, OverviewMetrics,
    TOP_EXPENSE_PATHS_LIMIT, TimeRange, build_breakdown_items, checked_add_i64, checked_neg_i64,
    checked_sub_i64, compute_asset_liability_snapshot, compute_prior_period,
    convert_amount_or_track, convert_posting_to_base, last_day_of_month, load_liquidity_accounts,
    load_postings_in_range, parse_naive_date, resolve_as_of_date, sum_income_expense_range,
};

/// Computes executive overview metrics as of `as_of_date` (defaults to today UTC).
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing base currency, invalid FX rates, or storage errors.
pub fn get_overview_metrics(
    conn: &Connection,
    as_of_date: Option<&str>,
) -> Result<OverviewMetrics, FinncaError> {
    get_overview_metrics_for_range(conn, TimeRange::OneMonth, as_of_date)
}

/// Computes executive overview metrics with inflow/outflow/savings/expense breakdown scoped to `range`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing base currency, invalid FX rates, or storage errors.
pub fn get_overview_metrics_for_range(
    conn: &Connection,
    range: TimeRange,
    as_of_date: Option<&str>,
) -> Result<OverviewMetrics, FinncaError> {
    let as_of = resolve_as_of_date(as_of_date)?;
    let as_of_naive = parse_naive_date(&as_of)?;
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;
    let postings = load_postings_in_range(conn, None, &as_of)?;

    let (curr_from, prev_snapshot_date, prior_from, prior_to) = resolve_overview_range_windows(
        range,
        as_of_naive,
        &as_of,
        postings.first().map(|r| r.entry_date.as_str()),
        settings.fiscal_year_start_month,
    )?;

    let mut missing_fx = BTreeSet::new();
    let current_snapshot = compute_asset_liability_snapshot(
        postings.iter().filter(|row| row.entry_date <= as_of),
        &as_of,
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;
    let prior_snapshot = compute_asset_liability_snapshot(
        postings
            .iter()
            .filter(|row| row.entry_date <= prev_snapshot_date),
        &prev_snapshot_date,
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let net_worth_minor = checked_sub_i64(
        current_snapshot.total_assets_minor,
        current_snapshot.total_liabilities_minor,
        "overview net worth",
    )?;
    let prior_net_worth_minor = checked_sub_i64(
        prior_snapshot.total_assets_minor,
        prior_snapshot.total_liabilities_minor,
        "prior overview net worth",
    )?;

    let (period_inflow_minor, period_outflow_minor, expense_by_prefix) = sum_income_expense_range(
        postings
            .iter()
            .filter(|row| row.entry_date >= curr_from && row.entry_date <= as_of),
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let (inflow_delta_pct, outflow_delta_pct) =
        if let (Some(pf), Some(pt)) = (prior_from.as_deref(), prior_to.as_deref()) {
            let (pi, po, _) = sum_income_expense_range(
                postings
                    .iter()
                    .filter(|row| row.entry_date.as_str() >= pf && row.entry_date.as_str() <= pt),
                &base_meta,
                &graph,
                &mut missing_fx,
            )?;
            (
                compute_delta_pct(period_inflow_minor, pi),
                compute_delta_pct(period_outflow_minor, po),
            )
        } else {
            (None, None)
        };

    let net_cashflow_minor = checked_sub_i64(
        period_inflow_minor,
        period_outflow_minor,
        "overview net cashflow",
    )?;
    let savings_rate_pct = compute_savings_rate_pct(period_inflow_minor, period_outflow_minor);
    let net_worth_delta_pct = compute_delta_pct(net_worth_minor, prior_net_worth_minor);

    let mut top_expense_paths = build_breakdown_items(expense_by_prefix, period_outflow_minor);
    top_expense_paths.truncate(TOP_EXPENSE_PATHS_LIMIT);

    let liquidity_accounts =
        load_liquidity_accounts(conn, &postings, &as_of, &base_meta, &graph, &mut missing_fx)?;

    Ok(OverviewMetrics {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        as_of_date: as_of,
        net_worth_minor,
        total_assets_minor: current_snapshot.total_assets_minor,
        total_liabilities_minor: current_snapshot.total_liabilities_minor,
        period_inflow_minor,
        period_outflow_minor,
        net_cashflow_minor,
        savings_rate_pct,
        net_worth_delta_pct,
        inflow_delta_pct,
        outflow_delta_pct,
        top_expense_paths,
        liquidity_accounts,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

fn resolve_overview_range_windows(
    range: TimeRange,
    as_of_naive: NaiveDate,
    as_of_str: &str,
    earliest_date: Option<&str>,
    fiscal_year_start_month: u8,
) -> Result<(String, String, Option<String>, Option<String>), FinncaError> {
    if range == TimeRange::OneMonth {
        let (_, curr_from, prev_snapshot_end, prev_start, prev_mtd_end) =
            resolve_overview_period_dates(Some(as_of_str))?;
        return Ok((
            curr_from,
            prev_snapshot_end,
            Some(prev_start),
            Some(prev_mtd_end),
        ));
    }

    let (_, _, prev_month_end, _, _) = resolve_overview_period_dates(Some(as_of_str))?;
    if range == TimeRange::All {
        let start = earliest_date.unwrap_or(as_of_str).to_string();
        return Ok((start, prev_month_end, None, None));
    }

    let start_naive = resolve_series_start_date(
        range,
        as_of_naive,
        as_of_str,
        earliest_date.unwrap_or(as_of_str),
        fiscal_year_start_month,
    )?;
    let start_str = start_naive.format("%Y-%m-%d").to_string();
    let (pf, pt) = compute_prior_period(&start_str, as_of_str)?;
    Ok((start_str, pt.clone(), Some(pf), Some(pt)))
}

fn resolve_overview_period_dates(
    as_of_date: Option<&str>,
) -> Result<(String, String, String, String, String), FinncaError> {
    let as_of = resolve_as_of_date(as_of_date)?;
    let as_of_naive = parse_naive_date(&as_of)?;
    let month_start = format!("{:04}-{:02}-01", as_of_naive.year(), as_of_naive.month());
    let prev_month_end_naive =
        parse_naive_date(&month_start)?
            .pred_opt()
            .ok_or_else(|| FinncaError::StorageError {
                message: format!("date underflow before '{month_start}'"),
            })?;
    let prev_month_end = prev_month_end_naive.format("%Y-%m-%d").to_string();
    let prev_month_start = format!(
        "{:04}-{:02}-01",
        prev_month_end_naive.year(),
        prev_month_end_naive.month()
    );
    let prev_elapsed_day = as_of_naive.day().min(prev_month_end_naive.day());
    let prev_mtd_end = NaiveDate::from_ymd_opt(
        prev_month_end_naive.year(),
        prev_month_end_naive.month(),
        prev_elapsed_day,
    )
    .ok_or_else(|| FinncaError::StorageError {
        message: "invalid prior elapsed date".to_string(),
    })?
    .format("%Y-%m-%d")
    .to_string();
    Ok((
        as_of,
        month_start,
        prev_month_end,
        prev_month_start,
        prev_mtd_end,
    ))
}

/// Computes net worth time series for `range` ending at `as_of_date` (defaults to today UTC).
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing base currency, invalid FX rates, or storage errors.
pub fn get_net_worth_series(
    conn: &Connection,
    range: TimeRange,
    as_of_date: Option<&str>,
) -> Result<NetWorthSeries, FinncaError> {
    let as_of = resolve_as_of_date(as_of_date)?;
    let end_naive = parse_naive_date(&as_of)?;
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;

    let Some(earliest_date) = earliest_non_draft_date(conn, &as_of)? else {
        return Ok(NetWorthSeries {
            base_currency: base_meta.code,
            base_symbol: base_meta.symbol,
            base_exponent: base_meta.exponent,
            points: Vec::new(),
            missing_fx_currencies: Vec::new(),
        });
    };

    let start_naive = resolve_series_start_date(
        range,
        end_naive,
        &as_of,
        &earliest_date,
        settings.fiscal_year_start_month,
    )?;
    let bucket_dates = build_net_worth_bucket_dates(range, start_naive, end_naive)?;

    let postings = load_postings_in_range(conn, None, &as_of)?;
    let mut missing_fx = BTreeSet::new();
    let mut balances: HashMap<(String, AccountType, String, u8), i64> = HashMap::new();
    let mut cursor = 0usize;
    let mut points = Vec::with_capacity(bucket_dates.len());

    for bucket_date in bucket_dates {
        while cursor < postings.len() && postings[cursor].entry_date <= bucket_date {
            let row = &postings[cursor];
            if matches!(
                row.account_type,
                AccountType::Asset | AccountType::Liability
            ) {
                let key = (
                    row.account_id.clone(),
                    row.account_type,
                    row.currency_code.clone(),
                    row.exponent,
                );
                let bal = balances.entry(key).or_insert(0);
                *bal = checked_add_i64(*bal, row.amount_minor, "net worth series running balance")?;
            }
            cursor += 1;
        }

        let mut assets_minor = 0i64;
        let mut liabilities_minor = 0i64;
        for ((_, acct_type, ccy, exp), &native_raw) in &balances {
            if native_raw == 0 {
                continue;
            }
            let Some(converted) = convert_amount_or_track(
                native_raw,
                ccy,
                *exp,
                &base_meta,
                &bucket_date,
                &graph,
                FxRatePreference::Closing,
                &mut missing_fx,
            )?
            else {
                continue;
            };
            match acct_type {
                AccountType::Asset => {
                    assets_minor =
                        checked_add_i64(assets_minor, converted, "net worth series assets")?;
                }
                AccountType::Liability => {
                    let mag = checked_neg_i64(converted, "net worth series liability")?;
                    liabilities_minor =
                        checked_add_i64(liabilities_minor, mag, "net worth series liabilities")?;
                }
                _ => {}
            }
        }

        let net_worth_minor =
            checked_sub_i64(assets_minor, liabilities_minor, "net worth series point")?;
        points.push(NetWorthPoint {
            date: bucket_date,
            net_worth_minor,
            assets_minor,
            liabilities_minor,
        });
    }

    Ok(NetWorthSeries {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        points,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

/// Computes periodic inflow/outflow cashflow buckets for `range` ending at `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing base currency, invalid FX rates, or storage errors.
pub fn get_cashflow_series(
    conn: &Connection,
    range: TimeRange,
    as_of_date: Option<&str>,
) -> Result<CashflowSeries, FinncaError> {
    let as_of = resolve_as_of_date(as_of_date)?;
    let end_naive = parse_naive_date(&as_of)?;
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;

    let Some(earliest_date) = earliest_non_draft_date(conn, &as_of)? else {
        return Ok(CashflowSeries {
            base_currency: base_meta.code,
            base_symbol: base_meta.symbol,
            base_exponent: base_meta.exponent,
            points: Vec::new(),
            missing_fx_currencies: Vec::new(),
        });
    };

    let (start_str, bucket_keys, daily_mode) = resolve_cashflow_buckets(
        range,
        end_naive,
        &as_of,
        &earliest_date,
        settings.fiscal_year_start_month,
    )?;

    let postings = load_postings_in_range(conn, Some(&start_str), &as_of)?;
    let mut missing_fx = BTreeSet::new();
    let mut buckets: BTreeMap<String, (i64, i64)> = bucket_keys
        .iter()
        .map(|key| (key.clone(), (0i64, 0i64)))
        .collect();

    for row in &postings {
        if !matches!(row.account_type, AccountType::Income | AccountType::Expense) {
            continue;
        }
        let Some(converted) = convert_posting_to_base(
            row,
            &base_meta,
            &graph,
            FxRatePreference::Average,
            &mut missing_fx,
        )?
        else {
            continue;
        };
        let period_key = if daily_mode {
            row.entry_date.clone()
        } else {
            row.entry_date[0..7].to_string()
        };
        if let Some((inflow, outflow)) = buckets.get_mut(&period_key) {
            match row.account_type {
                AccountType::Income => {
                    let rev = checked_neg_i64(converted, "cashflow series income")?;
                    *inflow = checked_add_i64(*inflow, rev, "cashflow series inflow")?;
                }
                AccountType::Expense => {
                    *outflow = checked_add_i64(*outflow, converted, "cashflow series outflow")?;
                }
                _ => {}
            }
        }
    }

    let mut points = Vec::with_capacity(bucket_keys.len());
    for period in bucket_keys {
        let (inflow_minor, outflow_minor) = buckets.get(&period).copied().unwrap_or((0, 0));
        let net_minor = checked_sub_i64(inflow_minor, outflow_minor, "cashflow series net")?;
        points.push(CashflowPoint {
            period,
            inflow_minor,
            outflow_minor,
            net_minor,
        });
    }

    Ok(CashflowSeries {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        points,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

fn resolve_series_start_date(
    range: TimeRange,
    end_naive: NaiveDate,
    as_of: &str,
    earliest_date: &str,
    fiscal_year_start_month: u8,
) -> Result<NaiveDate, FinncaError> {
    let earliest_naive = parse_naive_date(earliest_date)?;
    let raw_start = match range {
        TimeRange::OneMonth => end_naive
            .checked_sub_months(Months::new(1))
            .ok_or_else(|| FinncaError::StorageError {
                message: "date underflow computing 1M start".to_string(),
            })?,
        TimeRange::ThreeMonths => {
            end_naive
                .checked_sub_months(Months::new(3))
                .ok_or_else(|| FinncaError::StorageError {
                    message: "date underflow computing 3M start".to_string(),
                })?
        }
        TimeRange::SixMonths => end_naive
            .checked_sub_months(Months::new(6))
            .ok_or_else(|| FinncaError::StorageError {
                message: "date underflow computing 6M start".to_string(),
            })?,
        TimeRange::YearToDate => {
            let fy = fiscal_year_start_date(as_of, fiscal_year_start_month)?;
            parse_naive_date(&fy)?
        }
        TimeRange::OneYear => end_naive
            .checked_sub_months(Months::new(12))
            .ok_or_else(|| FinncaError::StorageError {
                message: "date underflow computing 1Y start".to_string(),
            })?,
        TimeRange::All => earliest_naive,
    };
    Ok(raw_start.min(end_naive))
}

fn build_net_worth_bucket_dates(
    range: TimeRange,
    start_naive: NaiveDate,
    end_naive: NaiveDate,
) -> Result<Vec<String>, FinncaError> {
    let mut dates = Vec::new();
    match range {
        TimeRange::OneMonth => {
            let mut cur = start_naive;
            while cur <= end_naive {
                dates.push(cur.format("%Y-%m-%d").to_string());
                let Some(next) = cur.succ_opt() else {
                    break;
                };
                cur = next;
            }
        }
        TimeRange::ThreeMonths => {
            let mut cur = start_naive;
            while cur < end_naive {
                dates.push(cur.format("%Y-%m-%d").to_string());
                let Some(next) = cur.checked_add_signed(TimeDelta::days(7)) else {
                    break;
                };
                cur = next;
            }
            dates.push(end_naive.format("%Y-%m-%d").to_string());
        }
        TimeRange::SixMonths | TimeRange::YearToDate | TimeRange::OneYear | TimeRange::All => {
            if start_naive < end_naive {
                dates.push(start_naive.format("%Y-%m-%d").to_string());
            }
            let mut cursor_month =
                NaiveDate::from_ymd_opt(start_naive.year(), start_naive.month(), 1).ok_or_else(
                    || FinncaError::StorageError {
                        message: "failed to construct bucket start month".to_string(),
                    },
                )?;
            let end_month = NaiveDate::from_ymd_opt(end_naive.year(), end_naive.month(), 1)
                .ok_or_else(|| FinncaError::StorageError {
                    message: "failed to construct bucket end month".to_string(),
                })?;

            while cursor_month <= end_month {
                let month_end = last_day_of_month(cursor_month.year(), cursor_month.month())?;
                if month_end > start_naive && month_end < end_naive {
                    dates.push(month_end.format("%Y-%m-%d").to_string());
                }
                let Some(next_month) = cursor_month.checked_add_months(Months::new(1)) else {
                    break;
                };
                cursor_month = next_month;
            }
            dates.push(end_naive.format("%Y-%m-%d").to_string());
        }
    }
    dates.dedup();
    Ok(dates)
}

fn resolve_cashflow_buckets(
    range: TimeRange,
    end_naive: NaiveDate,
    as_of: &str,
    earliest_date: &str,
    fiscal_year_start_month: u8,
) -> Result<(String, Vec<String>, bool), FinncaError> {
    if range == TimeRange::OneMonth {
        let start = end_naive
            .checked_sub_months(Months::new(1))
            .ok_or_else(|| FinncaError::StorageError {
                message: "date underflow computing 1M cashflow start".to_string(),
            })?;
        let mut keys = Vec::new();
        let mut cur = start;
        while cur <= end_naive {
            keys.push(cur.format("%Y-%m-%d").to_string());
            let Some(next) = cur.succ_opt() else {
                break;
            };
            cur = next;
        }
        return Ok((start.format("%Y-%m-%d").to_string(), keys, true));
    }

    let end_month =
        NaiveDate::from_ymd_opt(end_naive.year(), end_naive.month(), 1).ok_or_else(|| {
            FinncaError::StorageError {
                message: "failed to construct cashflow end month".to_string(),
            }
        })?;

    let start_month = match range {
        TimeRange::ThreeMonths => {
            end_month
                .checked_sub_months(Months::new(2))
                .ok_or_else(|| FinncaError::StorageError {
                    message: "date underflow computing 3M cashflow start".to_string(),
                })?
        }
        TimeRange::SixMonths => end_month
            .checked_sub_months(Months::new(5))
            .ok_or_else(|| FinncaError::StorageError {
                message: "date underflow computing 6M cashflow start".to_string(),
            })?,
        TimeRange::OneYear => end_month
            .checked_sub_months(Months::new(11))
            .ok_or_else(|| FinncaError::StorageError {
                message: "date underflow computing 1Y cashflow start".to_string(),
            })?,
        TimeRange::YearToDate => {
            let fy = fiscal_year_start_date(as_of, fiscal_year_start_month)?;
            parse_naive_date(&fy)?
        }
        TimeRange::All => {
            let earliest = parse_naive_date(earliest_date)?;
            NaiveDate::from_ymd_opt(earliest.year(), earliest.month(), 1).ok_or_else(|| {
                FinncaError::StorageError {
                    message: "failed to construct cashflow earliest month".to_string(),
                }
            })?
        }
        TimeRange::OneMonth => end_month,
    };

    let effective_start = start_month.min(end_month);
    let mut keys = Vec::new();
    let mut cur = effective_start;
    while cur <= end_month {
        keys.push(format!("{:04}-{:02}", cur.year(), cur.month()));
        let Some(next) = cur.checked_add_months(Months::new(1)) else {
            break;
        };
        cur = next;
    }

    Ok((effective_start.format("%Y-%m-%d").to_string(), keys, false))
}

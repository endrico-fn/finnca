//! Balance Sheet (Statement of Financial Position) builder with independent CTA and equation check.

use std::collections::{BTreeMap, BTreeSet};

use finnca_core::{
    AccountType, FinncaError, FxGraph, FxRatePreference, fiscal_year_start_date, validate_iso_date,
};
use rusqlite::Connection;

use crate::repositories::{
    CurrencyMeta, checked_add_i64, checked_neg_i64, checked_sub_i64, load_active_fx_graph,
    lookup_currency,
};
use crate::settings::load_settings;

use super::super::{
    AccountAggregation, BalanceSheetReport, ReportPostingRow, StatementLine,
    compute_asset_liability_snapshot, convert_amount_or_track, convert_posting_historical,
    load_postings_in_range,
};

/// Computes the multi-currency Balance Sheet as of `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing currencies, invalid FX rates, or storage errors.
pub fn get_balance_sheet(
    conn: &Connection,
    as_of_date: &str,
) -> Result<BalanceSheetReport, FinncaError> {
    let as_of = as_of_date.trim().to_string();
    validate_iso_date(&as_of)?;

    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let fiscal_year_start = fiscal_year_start_date(&as_of, settings.fiscal_year_start_month)?;
    let graph = load_active_fx_graph(conn)?;
    let postings = load_postings_in_range(conn, None, &as_of)?;
    let native_books_balanced = check_native_books_balanced(&postings);

    let mut missing_fx = BTreeSet::new();
    let al_snapshot = compute_asset_liability_snapshot(
        postings.iter(),
        &as_of,
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let (
        equity_lines,
        total_equity_minor,
        retained_earnings_minor,
        current_period_net_income_minor,
    ) = compute_equity_and_retained_earnings(
        &postings,
        &fiscal_year_start,
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let pre_translation_total = checked_add_i64(
        checked_add_i64(
            al_snapshot.total_liabilities_minor,
            total_equity_minor,
            "liabilities + equity",
        )?,
        checked_add_i64(
            retained_earnings_minor,
            current_period_net_income_minor,
            "retained earnings + current income",
        )?,
        "pre-translation liabilities and equity",
    )?;

    let translation_adjustment_minor =
        compute_independent_cta(&postings, &as_of, &base_meta, &graph, &mut missing_fx)?;
    let total_liabilities_and_equity_minor = checked_add_i64(
        pre_translation_total,
        translation_adjustment_minor,
        "total liabilities and equity",
    )?;
    let equation_balanced = missing_fx.is_empty()
        && native_books_balanced
        && al_snapshot.total_assets_minor == total_liabilities_and_equity_minor;

    Ok(BalanceSheetReport {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        as_of_date: as_of,
        fiscal_year_start,
        asset_lines: al_snapshot.asset_lines,
        liability_lines: al_snapshot.liability_lines,
        equity_lines,
        total_assets_minor: al_snapshot.total_assets_minor,
        total_liabilities_minor: al_snapshot.total_liabilities_minor,
        total_equity_minor,
        retained_earnings_minor,
        current_period_net_income_minor,
        translation_adjustment_minor,
        total_liabilities_and_equity_minor,
        equation_balanced,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

fn compute_equity_and_retained_earnings(
    postings: &[ReportPostingRow],
    fiscal_year_start: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<(Vec<StatementLine>, i64, i64, i64), FinncaError> {
    let mut equity_accounts: BTreeMap<String, AccountAggregation> = BTreeMap::new();
    let mut retained_earnings_minor = 0i64;
    let mut current_period_net_income_minor = 0i64;

    for row in postings {
        match row.account_type {
            AccountType::Equity => {
                let Some(converted) =
                    convert_posting_historical(row, base_meta, graph, missing_fx)?
                else {
                    continue;
                };
                let norm_native = checked_neg_i64(row.amount_minor, "equity native amount")?;
                let norm_base = checked_neg_i64(converted, "equity base amount")?;
                let entry = equity_accounts
                    .entry(row.account_id.clone())
                    .or_insert_with(|| AccountAggregation::new(row));
                entry.record(row, norm_native, norm_base)?;
            }
            AccountType::Income | AccountType::Expense => {
                let Some(converted) =
                    convert_posting_historical(row, base_meta, graph, missing_fx)?
                else {
                    continue;
                };
                let net_contribution = checked_neg_i64(converted, "balance sheet net income")?;
                if row.entry_date.as_str() < fiscal_year_start {
                    retained_earnings_minor = checked_add_i64(
                        retained_earnings_minor,
                        net_contribution,
                        "virtual retained earnings",
                    )?;
                } else {
                    current_period_net_income_minor = checked_add_i64(
                        current_period_net_income_minor,
                        net_contribution,
                        "current period net income",
                    )?;
                }
            }
            AccountType::Asset | AccountType::Liability | AccountType::Trading => {}
        }
    }

    let mut equity_lines = Vec::new();
    let mut total_equity_minor = 0i64;
    for (account_id, agg) in equity_accounts {
        if agg.base_minor == 0 && agg.single_native_minor().unwrap_or(0) == 0 {
            continue;
        }
        total_equity_minor = checked_add_i64(total_equity_minor, agg.base_minor, "total equity")?;
        equity_lines.push(agg.into_statement_line(Some(account_id), None, None));
    }
    equity_lines.sort_by(|a, b| a.path.cmp(&b.path));

    Ok((
        equity_lines,
        total_equity_minor,
        retained_earnings_minor,
        current_period_net_income_minor,
    ))
}

fn check_native_books_balanced(postings: &[ReportPostingRow]) -> bool {
    let mut totals: BTreeMap<&str, i128> = BTreeMap::new();
    for row in postings {
        let entry = totals.entry(row.currency_code.as_str()).or_insert(0);
        *entry += i128::from(row.amount_minor);
    }
    totals.values().all(|&sum| sum == 0)
}

struct AccountCtaBucket<'a> {
    currency_code: &'a str,
    exponent: u8,
    native_sum: i64,
    hist_base_sum: i64,
    fx_ok: bool,
}

fn revalue_al_buckets_for_cta(
    al_buckets: BTreeMap<(&str, &str), AccountCtaBucket<'_>>,
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<i64, FinncaError> {
    let mut delta_total = 0_i64;
    for bucket in al_buckets.into_values() {
        if !bucket.fx_ok {
            continue;
        }
        let closing_base = if bucket.native_sum == 0 {
            0
        } else {
            let Some(converted) = convert_amount_or_track(
                bucket.native_sum,
                bucket.currency_code,
                bucket.exponent,
                base_meta,
                as_of_date,
                graph,
                FxRatePreference::Closing,
                missing_fx,
            )?
            else {
                continue;
            };
            converted
        };
        let delta = checked_sub_i64(
            closing_base,
            bucket.hist_base_sum,
            "asset/liability CTA delta",
        )?;
        delta_total = checked_add_i64(delta_total, delta, "independent CTA accumulator")?;
    }
    Ok(delta_total)
}

fn compute_independent_cta(
    postings: &[ReportPostingRow],
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<i64, FinncaError> {
    let mut entries: BTreeMap<&str, Vec<&ReportPostingRow>> = BTreeMap::new();
    for row in postings {
        entries.entry(row.entry_id.as_str()).or_default().push(row);
    }

    let mut al_buckets: BTreeMap<(&str, &str), AccountCtaBucket<'_>> = BTreeMap::new();
    let mut cta_minor = 0i64;

    for entry_rows in entries.values() {
        let mut currency_sums: BTreeMap<&str, i128> = BTreeMap::new();
        let mut touches_foreign = false;
        for row in entry_rows {
            if row.currency_code != base_meta.code {
                touches_foreign = true;
            }
            let sum = currency_sums.entry(row.currency_code.as_str()).or_insert(0);
            *sum += i128::from(row.amount_minor);
        }
        let entry_natively_balanced = currency_sums.values().all(|&sum| sum == 0);
        let mut entry_all_hist = 0i64;
        let mut entry_fx_ok = true;

        for &row in entry_rows {
            let Some(hist_base) = convert_posting_historical(row, base_meta, graph, missing_fx)?
            else {
                entry_fx_ok = false;
                if matches!(
                    row.account_type,
                    AccountType::Asset | AccountType::Liability
                ) {
                    let bucket = al_buckets
                        .entry((row.account_id.as_str(), row.currency_code.as_str()))
                        .or_insert(AccountCtaBucket {
                            currency_code: row.currency_code.as_str(),
                            exponent: row.exponent,
                            native_sum: 0,
                            hist_base_sum: 0,
                            fx_ok: true,
                        });
                    bucket.fx_ok = false;
                }
                continue;
            };
            entry_all_hist =
                checked_add_i64(entry_all_hist, hist_base, "independent CTA historical sum")?;

            if row.account_type == AccountType::Trading {
                let trading_cta =
                    checked_neg_i64(hist_base, "trading FX translation contribution")?;
                cta_minor = checked_add_i64(cta_minor, trading_cta, "trading FX CTA accumulator")?;
            }

            if matches!(
                row.account_type,
                AccountType::Asset | AccountType::Liability
            ) {
                let bucket = al_buckets
                    .entry((row.account_id.as_str(), row.currency_code.as_str()))
                    .or_insert(AccountCtaBucket {
                        currency_code: row.currency_code.as_str(),
                        exponent: row.exponent,
                        native_sum: 0,
                        hist_base_sum: 0,
                        fx_ok: true,
                    });
                bucket.native_sum =
                    checked_add_i64(bucket.native_sum, row.amount_minor, "CTA native sum")?;
                bucket.hist_base_sum =
                    checked_add_i64(bucket.hist_base_sum, hist_base, "CTA historical sum")?;
            }
        }

        if entry_fx_ok && entry_natively_balanced && touches_foreign && entry_all_hist != 0 {
            cta_minor = checked_add_i64(
                cta_minor,
                entry_all_hist,
                "balanced multi-leg FX translation rounding",
            )?;
        }
    }

    let revaluation_delta =
        revalue_al_buckets_for_cta(al_buckets, as_of_date, base_meta, graph, missing_fx)?;
    checked_add_i64(cta_minor, revaluation_delta, "independent CTA total")
}

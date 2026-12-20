//! Financial statements: Income Statement, Balance Sheet, Direct Cash Flow, Trial Balance, and Multi-Period P&L.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{Datelike, Months, NaiveDate};
use finnca_core::{
    AccountType, FinncaError, FxGraph, FxRatePreference, compute_delta_pct, fiscal_year_start_date,
    path_group_prefix, validate_iso_date,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::settings::load_settings;

use super::super::{
    CurrencyMeta, account_type_from_str, load_active_fx_graph, lookup_currency, map_sqlite_error,
    parse_exponent_i64,
};
use super::{
    AccountAggregation, BalanceSheetReport, CashFlowStatementReport, IncomeStatementReport,
    MultiPeriodPnlReport, MultiPeriodPnlRow, ReportPostingRow, StatementLine,
    TrialBalanceCurrencyTotal, TrialBalanceReport, TrialBalanceRow, aggregate_pnl_accounts,
    append_realized_fx_pnl_lines, build_breakdown_items, build_pnl_statement_lines,
    checked_add_i64, checked_neg_i64, checked_sub_i64, compute_asset_liability_snapshot,
    compute_liquid_cash_as_of, compute_prior_period, convert_amount_or_track,
    convert_posting_to_base, is_non_cash_asset, load_postings_filtered, load_postings_in_range,
    parse_naive_date, validate_date_range,
};

/// Computes the Income Statement (Profit & Loss) over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing currencies, invalid FX rates, or storage errors.
pub fn get_income_statement(
    conn: &Connection,
    date_from: &str,
    date_to: &str,
    compare_prior: bool,
) -> Result<IncomeStatementReport, FinncaError> {
    get_income_statement_filtered(conn, date_from, date_to, compare_prior, None, None)
}

/// Computes the Income Statement (Profit & Loss) over `[date_from, date_to]` optionally scoped
/// by tag name and/or posting currency code.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing currencies, invalid FX rates, or storage errors.
pub fn get_income_statement_filtered(
    conn: &Connection,
    date_from: &str,
    date_to: &str,
    compare_prior: bool,
    tag_name: Option<&str>,
    currency_code: Option<&str>,
) -> Result<IncomeStatementReport, FinncaError> {
    let (from_str, to_str) = validate_date_range(date_from, date_to)?;
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;

    let (prior_from, prior_to) = if compare_prior {
        let (pf, pt) = compute_prior_period(&from_str, &to_str)?;
        (Some(pf), Some(pt))
    } else {
        (None, None)
    };

    let query_start = prior_from.as_deref().unwrap_or(&from_str);
    let postings = load_postings_filtered(
        conn,
        Some(query_start),
        &to_str,
        tag_name,
        currency_code,
        false,
    )?;

    let mut missing_fx = BTreeSet::new();
    let (current_acc, current_fx_pnl) = aggregate_pnl_accounts(
        postings
            .iter()
            .filter(|row| row.entry_date >= from_str && row.entry_date <= to_str),
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let prior_result = if let (Some(pf), Some(pt)) = (&prior_from, &prior_to) {
        Some(aggregate_pnl_accounts(
            postings
                .iter()
                .filter(|row| row.entry_date >= *pf && row.entry_date <= *pt),
            &base_meta,
            &graph,
            &mut missing_fx,
        )?)
    } else {
        None
    };
    let prior_acc = prior_result.as_ref().map(|(acc, _)| acc);
    let prior_fx_pnl = prior_result.as_ref().map_or(0, |(_, fx)| *fx);

    let (mut income_lines, mut total_income_minor, mut prior_income_total) =
        build_pnl_statement_lines(AccountType::Income, &current_acc, prior_acc)?;
    let (mut expense_lines, mut total_expense_minor, mut prior_expense_total) =
        build_pnl_statement_lines(AccountType::Expense, &current_acc, prior_acc)?;

    append_realized_fx_pnl_lines(
        current_fx_pnl,
        compare_prior.then_some(prior_fx_pnl),
        &mut income_lines,
        &mut expense_lines,
        &mut total_income_minor,
        &mut total_expense_minor,
        &mut prior_income_total,
        &mut prior_expense_total,
    )?;

    let net_income_minor = checked_sub_i64(
        total_income_minor,
        total_expense_minor,
        "income statement net income",
    )?;
    let prior_net_income_minor = if compare_prior {
        Some(checked_sub_i64(
            prior_income_total,
            prior_expense_total,
            "income statement prior net income",
        )?)
    } else {
        None
    };
    let net_income_delta_pct =
        prior_net_income_minor.and_then(|prior| compute_delta_pct(net_income_minor, prior));

    Ok(IncomeStatementReport {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        date_from: from_str,
        date_to: to_str,
        prior_date_from: prior_from,
        prior_date_to: prior_to,
        income_lines,
        expense_lines,
        total_income_minor,
        total_expense_minor,
        net_income_minor,
        prior_net_income_minor,
        net_income_delta_pct,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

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

/// Computes the direct Cash Flow Statement over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing currencies, invalid FX rates, or storage errors.
pub fn get_cash_flow_statement(
    conn: &Connection,
    date_from: &str,
    date_to: &str,
) -> Result<CashFlowStatementReport, FinncaError> {
    get_cash_flow_statement_filtered(conn, date_from, date_to, None, None)
}

/// Computes the direct Cash Flow Statement over `[date_from, date_to]` optionally scoped by tag
/// name and/or currency.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing currencies, invalid FX rates, or storage errors.
pub fn get_cash_flow_statement_filtered(
    conn: &Connection,
    date_from: &str,
    date_to: &str,
    tag_name: Option<&str>,
    currency_code: Option<&str>,
) -> Result<CashFlowStatementReport, FinncaError> {
    let (from_str, to_str) = validate_date_range(date_from, date_to)?;
    let from_naive = parse_naive_date(&from_str)?;
    let prior_end = from_naive
        .pred_opt()
        .map(|d| d.format("%Y-%m-%d").to_string());
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;
    let all_postings = load_postings_filtered(conn, None, &to_str, tag_name, currency_code, true)?;

    let mut missing_fx = BTreeSet::new();
    let beginning_cash_minor = match prior_end.as_deref() {
        Some(cutoff) => compute_liquid_cash_as_of(
            all_postings
                .iter()
                .filter(|row| row.entry_date.as_str() <= cutoff),
            cutoff,
            &base_meta,
            &graph,
            &mut missing_fx,
        )?,
        None => 0,
    };
    let ending_cash_minor = compute_liquid_cash_as_of(
        all_postings.iter(),
        &to_str,
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let mut cash_accounts: BTreeMap<String, AccountAggregation> = BTreeMap::new();
    let mut entries: BTreeMap<String, Vec<&ReportPostingRow>> = BTreeMap::new();

    for row in &all_postings {
        if row.entry_date >= from_str && row.entry_date <= to_str {
            entries.entry(row.entry_id.clone()).or_default().push(row);
        }
    }

    let mut inflow_by_prefix: BTreeMap<String, i64> = BTreeMap::new();
    let mut outflow_by_prefix: BTreeMap<String, i64> = BTreeMap::new();
    let mut activity_nets = CashFlowActivityNets::default();
    for entry_rows in entries.values() {
        attribute_cash_flow_entry(
            entry_rows,
            &base_meta,
            &graph,
            &mut missing_fx,
            &mut cash_accounts,
            &mut inflow_by_prefix,
            &mut outflow_by_prefix,
            &mut activity_nets,
        )?;
    }

    let mut cash_account_lines: Vec<StatementLine> = cash_accounts
        .into_iter()
        .map(|(account_id, agg)| agg.into_statement_line(Some(account_id), None, None))
        .collect();
    cash_account_lines.sort_by(|a, b| a.path.cmp(&b.path));

    let total_inflow_minor = inflow_by_prefix
        .values()
        .try_fold(0i64, |acc, &v| checked_add_i64(acc, v, "total cash inflow"))?;
    let total_outflow_minor = outflow_by_prefix.values().try_fold(0i64, |acc, &v| {
        checked_add_i64(acc, v, "total cash outflow")
    })?;
    let net_cash_change_minor =
        checked_sub_i64(total_inflow_minor, total_outflow_minor, "net cash change")?;
    let fx_effect_minor = if missing_fx.is_empty() {
        checked_sub_i64(
            ending_cash_minor,
            checked_add_i64(
                beginning_cash_minor,
                net_cash_change_minor,
                "cash flow beginning + net change",
            )?,
            "cash flow FX effect",
        )?
    } else {
        0
    };

    Ok(CashFlowStatementReport {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        date_from: from_str,
        date_to: to_str,
        cash_account_lines,
        inflow_categories: build_breakdown_items(inflow_by_prefix, total_inflow_minor),
        outflow_categories: build_breakdown_items(outflow_by_prefix, total_outflow_minor),
        total_inflow_minor,
        total_outflow_minor,
        net_cash_change_minor,
        beginning_cash_minor,
        ending_cash_minor,
        operating_net_minor: activity_nets.operating,
        investing_net_minor: activity_nets.investing,
        financing_net_minor: activity_nets.financing,
        fx_effect_minor,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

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

/// Computes a multi-month horizontal Profit & Loss matrix over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, spans exceeding 36 months, missing currencies,
/// FX overflow, or storage errors.
pub fn get_multi_period_income_statement(
    conn: &Connection,
    date_from: &str,
    date_to: &str,
    tag_name: Option<&str>,
    currency_code: Option<&str>,
) -> Result<MultiPeriodPnlReport, FinncaError> {
    let (from_str, to_str) = validate_date_range(date_from, date_to)?;
    let d_from = parse_naive_date(&from_str)?;
    let d_to = parse_naive_date(&to_str)?;
    let months = build_month_columns(d_from, d_to)?;
    let month_idx: HashMap<&str, usize> = months
        .iter()
        .enumerate()
        .map(|(i, m)| (m.as_str(), i))
        .collect();

    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;
    let postings = load_postings_filtered(
        conn,
        Some(&from_str),
        &to_str,
        tag_name,
        currency_code,
        false,
    )?;

    let mut missing_fx = BTreeSet::new();
    let cols = months.len();
    let mut income_by_acct: BTreeMap<String, (Option<String>, String, Vec<i64>)> = BTreeMap::new();
    let mut expense_by_acct: BTreeMap<String, (Option<String>, String, Vec<i64>)> = BTreeMap::new();
    let mut fx_by_month = vec![0_i64; cols];

    for row in &postings {
        let Some(&idx) = month_idx.get(&row.entry_date[0..7]) else {
            continue;
        };
        let pref = if row.account_type == AccountType::Trading {
            FxRatePreference::Spot
        } else {
            FxRatePreference::Average
        };
        if row.account_type == AccountType::Trading {
            if let Some(conv) =
                convert_posting_to_base(row, &base_meta, &graph, pref, &mut missing_fx)?
            {
                let net = checked_neg_i64(conv, "multi-period realized FX")?;
                fx_by_month[idx] = checked_add_i64(fx_by_month[idx], net, "multi-period FX total")?;
            }
            continue;
        }
        let is_inc = match row.account_type {
            AccountType::Income => true,
            AccountType::Expense => false,
            _ => continue,
        };
        let Some(converted) =
            convert_posting_to_base(row, &base_meta, &graph, pref, &mut missing_fx)?
        else {
            continue;
        };
        let val = if is_inc {
            checked_neg_i64(converted, "multi-period income")?
        } else {
            converted
        };
        let target_map = if is_inc {
            &mut income_by_acct
        } else {
            &mut expense_by_acct
        };
        let entry = target_map.entry(row.path.clone()).or_insert_with(|| {
            (
                Some(row.account_id.clone()),
                row.path.clone(),
                vec![0_i64; cols],
            )
        });
        entry.2[idx] = checked_add_i64(entry.2[idx], val, "multi-period account bucket")?;
    }

    let (
        income_rows,
        monthly_income_totals,
        expense_rows,
        monthly_expense_totals,
        monthly_net_totals,
    ) = finalize_multi_period_rows(cols, income_by_acct, expense_by_acct, &fx_by_month)?;

    Ok(MultiPeriodPnlReport {
        base_currency: base_meta.code,
        base_symbol: base_meta.symbol,
        base_exponent: base_meta.exponent,
        date_from: from_str,
        date_to: to_str,
        months,
        income_rows,
        expense_rows,
        monthly_income_totals,
        monthly_expense_totals,
        monthly_net_totals,
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

fn build_month_columns(d_from: NaiveDate, d_to: NaiveDate) -> Result<Vec<String>, FinncaError> {
    const MAX_MULTI_PERIOD_MONTHS: usize = 36;
    let mut months = Vec::new();
    let mut cur = NaiveDate::from_ymd_opt(d_from.year(), d_from.month(), 1).ok_or_else(|| {
        FinncaError::StorageError {
            message: "invalid multi-period start month".to_string(),
        }
    })?;
    let end_month = NaiveDate::from_ymd_opt(d_to.year(), d_to.month(), 1).ok_or_else(|| {
        FinncaError::StorageError {
            message: "invalid multi-period end month".to_string(),
        }
    })?;

    while cur <= end_month {
        if months.len() >= MAX_MULTI_PERIOD_MONTHS {
            return Err(FinncaError::StorageError {
                message: format!(
                    "Multi-period P&L range cannot exceed {MAX_MULTI_PERIOD_MONTHS} months"
                ),
            });
        }
        months.push(format!("{:04}-{:02}", cur.year(), cur.month()));
        cur = cur
            .checked_add_months(Months::new(1))
            .ok_or_else(|| FinncaError::StorageError {
                message: "date overflow building multi-period month columns".to_string(),
            })?;
    }
    Ok(months)
}

#[allow(clippy::type_complexity)]
fn finalize_multi_period_rows(
    cols: usize,
    income_by_acct: BTreeMap<String, (Option<String>, String, Vec<i64>)>,
    expense_by_acct: BTreeMap<String, (Option<String>, String, Vec<i64>)>,
    fx_by_month: &[i64],
) -> Result<
    (
        Vec<MultiPeriodPnlRow>,
        Vec<i64>,
        Vec<MultiPeriodPnlRow>,
        Vec<i64>,
        Vec<i64>,
    ),
    FinncaError,
> {
    let mut monthly_income_totals = vec![0_i64; cols];
    let mut monthly_expense_totals = vec![0_i64; cols];
    let mut income_rows = Vec::new();
    let mut expense_rows = Vec::new();

    for (acct_id, path, monthly_minors) in income_by_acct.into_values() {
        let mut total_minor = 0_i64;
        for (i, &val) in monthly_minors.iter().enumerate() {
            total_minor = checked_add_i64(total_minor, val, "multi-period row income sum")?;
            monthly_income_totals[i] =
                checked_add_i64(monthly_income_totals[i], val, "multi-period month income")?;
        }
        if total_minor != 0 || monthly_minors.iter().any(|&v| v != 0) {
            income_rows.push(MultiPeriodPnlRow {
                account_id: acct_id,
                group_prefix: path_group_prefix(&path, 2),
                path,
                monthly_minors,
                total_minor,
            });
        }
    }

    for (acct_id, path, monthly_minors) in expense_by_acct.into_values() {
        let mut total_minor = 0_i64;
        for (i, &val) in monthly_minors.iter().enumerate() {
            total_minor = checked_add_i64(total_minor, val, "multi-period row expense sum")?;
            monthly_expense_totals[i] =
                checked_add_i64(monthly_expense_totals[i], val, "multi-period month expense")?;
        }
        if total_minor != 0 || monthly_minors.iter().any(|&v| v != 0) {
            expense_rows.push(MultiPeriodPnlRow {
                account_id: acct_id,
                group_prefix: path_group_prefix(&path, 2),
                path,
                monthly_minors,
                total_minor,
            });
        }
    }

    let fx_gains: Vec<i64> = fx_by_month.iter().map(|&v| v.max(0)).collect();
    if fx_gains.iter().any(|&v| v > 0) {
        let mut total_gain = 0_i64;
        for (i, &v) in fx_gains.iter().enumerate() {
            total_gain = checked_add_i64(total_gain, v, "multi-period FX gain")?;
            monthly_income_totals[i] =
                checked_add_i64(monthly_income_totals[i], v, "multi-period income FX")?;
        }
        income_rows.push(MultiPeriodPnlRow {
            account_id: None,
            group_prefix: "Trading:FX".to_string(),
            path: "Trading:FX:Realized-Gain".to_string(),
            monthly_minors: fx_gains,
            total_minor: total_gain,
        });
    }

    let fx_losses: Vec<i64> = fx_by_month.iter().map(|&v| (-v).max(0)).collect();
    if fx_losses.iter().any(|&v| v > 0) {
        let mut total_loss = 0_i64;
        for (i, &v) in fx_losses.iter().enumerate() {
            total_loss = checked_add_i64(total_loss, v, "multi-period FX loss")?;
            monthly_expense_totals[i] =
                checked_add_i64(monthly_expense_totals[i], v, "multi-period expense FX")?;
        }
        expense_rows.push(MultiPeriodPnlRow {
            account_id: None,
            group_prefix: "Trading:FX".to_string(),
            path: "Trading:FX:Realized-Loss".to_string(),
            monthly_minors: fx_losses,
            total_minor: total_loss,
        });
    }

    let mut monthly_net_totals = vec![0_i64; cols];
    for i in 0..cols {
        monthly_net_totals[i] = checked_sub_i64(
            monthly_income_totals[i],
            monthly_expense_totals[i],
            "multi-period net income",
        )?;
    }

    Ok((
        income_rows,
        monthly_income_totals,
        expense_rows,
        monthly_expense_totals,
        monthly_net_totals,
    ))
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
                let Some(converted) = convert_posting_to_base(
                    row,
                    base_meta,
                    graph,
                    FxRatePreference::Spot,
                    missing_fx,
                )?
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
            AccountType::Income | AccountType::Expense | AccountType::Trading => {
                let pref = if row.account_type == AccountType::Trading {
                    FxRatePreference::Spot
                } else {
                    FxRatePreference::Average
                };
                let Some(converted) =
                    convert_posting_to_base(row, base_meta, graph, pref, missing_fx)?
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
            AccountType::Asset | AccountType::Liability => {}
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

#[derive(Default)]
struct CashFlowActivityNets {
    operating: i64,
    investing: i64,
    financing: i64,
}

#[derive(Clone, Copy)]
enum CashFlowActivity {
    Operating,
    Investing,
    Financing,
}

pub(super) fn is_cash_asset_row(row: &ReportPostingRow) -> bool {
    row.account_type == AccountType::Asset && !is_non_cash_asset(&row.path)
}

fn classify_cash_flow_activity(account_type: AccountType, path: &str) -> CashFlowActivity {
    match account_type {
        AccountType::Income | AccountType::Expense | AccountType::Trading => {
            CashFlowActivity::Operating
        }
        AccountType::Equity => CashFlowActivity::Financing,
        AccountType::Asset => {
            let is_operating = path.split(':').skip(1).any(|seg| {
                matches!(
                    seg.to_ascii_lowercase().as_str(),
                    "receivable" | "accountsreceivable" | "ar" | "inventory" | "prepaid"
                )
            });
            if is_operating {
                CashFlowActivity::Operating
            } else {
                CashFlowActivity::Investing
            }
        }
        AccountType::Liability => {
            let is_financing = path.split(':').skip(1).any(|seg| {
                matches!(
                    seg.to_ascii_lowercase().as_str(),
                    "loan" | "loans" | "mortgage" | "debt" | "note" | "notes"
                )
            });
            if is_financing {
                CashFlowActivity::Financing
            } else {
                CashFlowActivity::Operating
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn attribute_cash_flow_entry(
    entry_rows: &[&ReportPostingRow],
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
    cash_accounts: &mut BTreeMap<String, AccountAggregation>,
    inflow_by_prefix: &mut BTreeMap<String, i64>,
    outflow_by_prefix: &mut BTreeMap<String, i64>,
    activity_nets: &mut CashFlowActivityNets,
) -> Result<(), FinncaError> {
    if !entry_rows.iter().any(|row| is_cash_asset_row(row)) {
        return Ok(());
    }

    let mut cash_net_base = 0i64;
    let mut entry_fx_complete = true;
    let mut cash_rows: Vec<(&ReportPostingRow, i64)> = Vec::new();
    let mut counterparties: Vec<(String, i64, CashFlowActivity)> = Vec::new();

    for &row in entry_rows {
        let Some(base_amt) =
            convert_posting_to_base(row, base_meta, graph, FxRatePreference::Average, missing_fx)?
        else {
            entry_fx_complete = false;
            continue;
        };
        if is_cash_asset_row(row) {
            cash_net_base = checked_add_i64(cash_net_base, base_amt, "cash flow asset net")?;
            cash_rows.push((row, base_amt));
        } else if row.account_type != AccountType::Trading {
            let cash_effect = checked_neg_i64(base_amt, "cash flow counterparty effect")?;
            let activity = classify_cash_flow_activity(row.account_type, &row.path);
            counterparties.push((path_group_prefix(&row.path, 2), cash_effect, activity));
        }
    }

    if !entry_fx_complete || (cash_net_base == 0 && counterparties.is_empty()) {
        return Ok(());
    }

    for (row, base_delta) in cash_rows {
        let agg = cash_accounts
            .entry(row.account_id.clone())
            .or_insert_with(|| AccountAggregation::new(row));
        agg.record(row, row.amount_minor, base_delta)?;
    }

    let mut counter_sum = 0i64;
    for (prefix, cash_effect, activity) in counterparties {
        counter_sum = checked_add_i64(counter_sum, cash_effect, "cash flow counterparty sum")?;
        record_cash_flow_category(prefix, cash_effect, inflow_by_prefix, outflow_by_prefix)?;
        match activity {
            CashFlowActivity::Operating => {
                activity_nets.operating =
                    checked_add_i64(activity_nets.operating, cash_effect, "operating cash net")?;
            }
            CashFlowActivity::Investing => {
                activity_nets.investing =
                    checked_add_i64(activity_nets.investing, cash_effect, "investing cash net")?;
            }
            CashFlowActivity::Financing => {
                activity_nets.financing =
                    checked_add_i64(activity_nets.financing, cash_effect, "financing cash net")?;
            }
        }
    }

    let residual = checked_sub_i64(cash_net_base, counter_sum, "cash flow FX residual")?;
    if residual != 0 {
        record_cash_flow_category(
            "Trading:FX".to_string(),
            residual,
            inflow_by_prefix,
            outflow_by_prefix,
        )?;
        activity_nets.operating =
            checked_add_i64(activity_nets.operating, residual, "operating fx residual")?;
    }

    Ok(())
}

fn record_cash_flow_category(
    prefix: String,
    cash_effect: i64,
    inflow_by_prefix: &mut BTreeMap<String, i64>,
    outflow_by_prefix: &mut BTreeMap<String, i64>,
) -> Result<(), FinncaError> {
    if cash_effect > 0 {
        let acc = inflow_by_prefix.entry(prefix).or_insert(0);
        *acc = checked_add_i64(*acc, cash_effect, "cash flow inflow category")?;
    } else if cash_effect < 0 {
        let mag = checked_neg_i64(cash_effect, "cash flow outflow magnitude")?;
        let acc = outflow_by_prefix.entry(prefix).or_insert(0);
        *acc = checked_add_i64(*acc, mag, "cash flow outflow category")?;
    }
    Ok(())
}

pub(super) fn earliest_non_draft_date(
    conn: &Connection,
    as_of_date: &str,
) -> Result<Option<String>, FinncaError> {
    conn.query_row(
        "SELECT MIN(entry_date)
         FROM journal_entries
         WHERE status != 'Draft' AND entry_date <= ?1",
        params![as_of_date],
        |row| row.get(0),
    )
    .optional()
    .map_err(|err| map_sqlite_error("failed to query earliest ledger entry date", &err))
    .map(Option::flatten)
}

fn check_native_books_balanced(postings: &[ReportPostingRow]) -> bool {
    let mut totals: BTreeMap<&str, i128> = BTreeMap::new();
    for row in postings {
        let entry = totals.entry(row.currency_code.as_str()).or_insert(0);
        *entry += i128::from(row.amount_minor);
    }
    totals.values().all(|&sum| sum == 0)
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
            let hist_pref =
                if matches!(row.account_type, AccountType::Income | AccountType::Expense) {
                    FxRatePreference::Average
                } else {
                    FxRatePreference::Spot
                };
            let Some(hist_base) =
                convert_posting_to_base(row, base_meta, graph, hist_pref, missing_fx)?
            else {
                entry_fx_ok = false;
                continue;
            };
            entry_all_hist =
                checked_add_i64(entry_all_hist, hist_base, "independent CTA historical sum")?;

            if matches!(
                row.account_type,
                AccountType::Asset | AccountType::Liability
            ) {
                let Some(closing_base) = convert_amount_or_track(
                    row.amount_minor,
                    &row.currency_code,
                    row.exponent,
                    base_meta,
                    as_of_date,
                    graph,
                    FxRatePreference::Closing,
                    missing_fx,
                )?
                else {
                    entry_fx_ok = false;
                    continue;
                };
                let delta = checked_sub_i64(closing_base, hist_base, "asset/liability CTA delta")?;
                cta_minor = checked_add_i64(cta_minor, delta, "independent CTA accumulator")?;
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

    Ok(cta_minor)
}

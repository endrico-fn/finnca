//! Multi-period monthly Profit & Loss matrix report builder.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use finnca_core::{AccountType, FinncaError, path_group_prefix};
use jiff::civil::Date;
use rusqlite::Connection;

use crate::repositories::{
    checked_add_i64, checked_neg_i64, checked_sub_i64, load_active_fx_graph, lookup_currency,
};
use crate::settings::load_settings;
use crate::time::{checked_add_months, date_from_ymd, parse_date};

use super::super::{
    MultiPeriodPnlReport, MultiPeriodPnlRow, convert_posting_historical, load_postings_filtered,
    validate_date_range,
};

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
    let d_from = parse_date(&from_str)?;
    let d_to = parse_date(&to_str)?;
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

    for row in &postings {
        let Some(&idx) = month_idx.get(&row.entry_date[0..7]) else {
            continue;
        };
        let is_inc = match row.account_type {
            AccountType::Income => true,
            AccountType::Expense => false,
            _ => continue,
        };
        let Some(converted) = convert_posting_historical(row, &base_meta, &graph, &mut missing_fx)?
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
    ) = finalize_multi_period_rows(cols, income_by_acct, expense_by_acct)?;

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

fn build_month_columns(d_from: Date, d_to: Date) -> Result<Vec<String>, FinncaError> {
    const MAX_MULTI_PERIOD_MONTHS: usize = 36;
    let mut months = Vec::new();
    let mut cur = date_from_ymd(
        d_from.year(),
        d_from.month(),
        1,
        "invalid multi-period start month",
    )?;
    let end_month = date_from_ymd(
        d_to.year(),
        d_to.month(),
        1,
        "invalid multi-period end month",
    )?;

    while cur <= end_month {
        if months.len() >= MAX_MULTI_PERIOD_MONTHS {
            return Err(FinncaError::StorageError {
                message: format!(
                    "Multi-period P&L range cannot exceed {MAX_MULTI_PERIOD_MONTHS} months"
                ),
            });
        }
        months.push(format!("{:04}-{:02}", cur.year(), cur.month()));
        cur = checked_add_months(cur, 1).ok_or_else(|| FinncaError::StorageError {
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

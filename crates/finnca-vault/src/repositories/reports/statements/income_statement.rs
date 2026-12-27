//! Income Statement (Profit & Loss) report builder with optional tag, currency, and prior-period comparison.

use std::collections::BTreeSet;

use finnca_core::{AccountType, FinncaError, compute_delta_pct};
use rusqlite::Connection;

use crate::repositories::{checked_sub_i64, load_active_fx_graph, lookup_currency};
use crate::settings::load_settings;

use super::super::{
    IncomeStatementReport, aggregate_pnl_accounts, build_pnl_statement_lines, compute_prior_period,
    load_postings_filtered, validate_date_range,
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
    let current_acc = aggregate_pnl_accounts(
        postings
            .iter()
            .filter(|row| row.entry_date >= from_str && row.entry_date <= to_str),
        &base_meta,
        &graph,
        &mut missing_fx,
    )?;

    let prior_acc = if let (Some(pf), Some(pt)) = (&prior_from, &prior_to) {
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
    let prior_acc_ref = prior_acc.as_ref();

    let (income_lines, total_income_minor, prior_income_total) =
        build_pnl_statement_lines(AccountType::Income, &current_acc, prior_acc_ref)?;
    let (expense_lines, total_expense_minor, prior_expense_total) =
        build_pnl_statement_lines(AccountType::Expense, &current_acc, prior_acc_ref)?;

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

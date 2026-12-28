//! Direct-method Cash Flow Statement builder (IAS 7 / ASC 230) with mixed-split counterparty allocation.

use std::collections::{BTreeMap, BTreeSet};

use finnca_core::{AccountType, CashFlowActivity, FinncaError, FxGraph, path_group_prefix};
use rusqlite::{Connection, OptionalExtension, params};

use crate::repositories::{
    CurrencyMeta, checked_add_i64, checked_neg_i64, checked_sub_i64, load_active_fx_graph,
    lookup_currency, map_sqlite_error,
};
use crate::settings::load_settings;
use crate::time::parse_date;

use super::super::{
    AccountAggregation, CashFlowStatementReport, ReportPostingRow, StatementLine,
    build_breakdown_items, compute_liquid_cash_as_of, convert_posting_historical,
    load_postings_filtered, validate_date_range,
};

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
    let from_naive = parse_date(&from_str)?;
    let prior_end = from_naive.yesterday().ok().map(|d| d.to_string());
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let graph = load_active_fx_graph(conn)?;
    let norm_ccy = currency_code
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);
    let all_postings = load_postings_filtered(conn, None, &to_str, tag_name, currency_code, true)?;

    let mut missing_fx = BTreeSet::new();
    let (beginning_cash_minor, ending_cash_minor) = compute_period_cash_bounds(
        &all_postings,
        prior_end.as_deref(),
        &to_str,
        norm_ccy.as_deref(),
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
            norm_ccy.as_deref(),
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

#[derive(Default)]
struct CashFlowActivityNets {
    operating: i64,
    investing: i64,
    financing: i64,
}

pub(in crate::repositories::reports) fn is_cash_asset_row(row: &ReportPostingRow) -> bool {
    row.account_type == AccountType::Asset && row.is_cash_equivalent
}

#[allow(clippy::too_many_arguments)]
fn attribute_cash_flow_entry(
    entry_rows: &[&ReportPostingRow],
    currency_filter: Option<&str>,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
    cash_accounts: &mut BTreeMap<String, AccountAggregation>,
    inflow_by_prefix: &mut BTreeMap<String, i64>,
    outflow_by_prefix: &mut BTreeMap<String, i64>,
    activity_nets: &mut CashFlowActivityNets,
) -> Result<(), FinncaError> {
    let matches_cash = |row: &ReportPostingRow| {
        is_cash_asset_row(row) && currency_filter.is_none_or(|ccy| row.currency_code == ccy)
    };
    if !entry_rows.iter().any(|row| matches_cash(row)) {
        return Ok(());
    }

    let mut cash_net_base = 0i64;
    let mut entry_fx_complete = true;
    let mut cash_rows: Vec<(&ReportPostingRow, i64)> = Vec::new();
    let mut counterparties: Vec<(String, i64, CashFlowActivity)> = Vec::new();

    for &row in entry_rows {
        let Some(base_amt) = convert_posting_historical(row, base_meta, graph, missing_fx)? else {
            entry_fx_complete = false;
            continue;
        };
        if matches_cash(row) {
            cash_net_base = checked_add_i64(cash_net_base, base_amt, "cash flow asset net")?;
            cash_rows.push((row, base_amt));
        } else if !is_cash_asset_row(row) && row.account_type != AccountType::Trading {
            let cash_effect = checked_neg_i64(base_amt, "cash flow counterparty effect")?;
            counterparties.push((
                path_group_prefix(&row.path, 2),
                cash_effect,
                row.cash_flow_activity,
            ));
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

    if cash_net_base == 0 {
        return Ok(());
    }

    let attributed = allocate_cash_flow_counterparties(cash_net_base, counterparties)?;

    for (prefix, cash_effect, activity) in attributed {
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

    Ok(())
}

fn compute_period_cash_bounds(
    all_postings: &[ReportPostingRow],
    prior_end: Option<&str>,
    to_str: &str,
    norm_ccy: Option<&str>,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<(i64, i64), FinncaError> {
    let beginning_cash_minor = match prior_end {
        Some(cutoff) => compute_liquid_cash_as_of(
            all_postings.iter().filter(|row| {
                row.entry_date.as_str() <= cutoff
                    && norm_ccy.is_none_or(|ccy| row.currency_code == ccy)
            }),
            cutoff,
            base_meta,
            graph,
            missing_fx,
        )?,
        None => 0,
    };
    let ending_cash_minor = compute_liquid_cash_as_of(
        all_postings
            .iter()
            .filter(|row| norm_ccy.is_none_or(|ccy| row.currency_code == ccy)),
        to_str,
        base_meta,
        graph,
        missing_fx,
    )?;
    Ok((beginning_cash_minor, ending_cash_minor))
}

fn allocate_cash_flow_counterparties(
    cash_net_base: i64,
    counterparties: Vec<(String, i64, CashFlowActivity)>,
) -> Result<Vec<(String, i64, CashFlowActivity)>, FinncaError> {
    let same_sign: Vec<(String, i64, CashFlowActivity)> = counterparties
        .iter()
        .filter(|(_, eff, _)| (cash_net_base > 0 && *eff > 0) || (cash_net_base < 0 && *eff < 0))
        .cloned()
        .collect();
    let has_opposite_sign = counterparties
        .iter()
        .any(|(_, eff, _)| (cash_net_base > 0 && *eff < 0) || (cash_net_base < 0 && *eff > 0));

    if !has_opposite_sign || same_sign.is_empty() {
        return Ok(counterparties);
    }

    let total_weight: i128 = same_sign
        .iter()
        .map(|(_, eff, _)| i128::from(eff.abs()))
        .sum();
    let target_abs = i128::from(cash_net_base.abs());
    let sign = if cash_net_base < 0 { -1_i64 } else { 1_i64 };
    let mut allocated = 0_i128;
    let mut out = Vec::with_capacity(same_sign.len());
    for (idx, (prefix, eff, activity)) in same_sign.iter().enumerate() {
        let share_abs = if idx + 1 == same_sign.len() {
            target_abs.saturating_sub(allocated)
        } else if total_weight > 0 {
            (target_abs * i128::from(eff.abs())) / total_weight
        } else {
            0
        };
        allocated += share_abs;
        let share_i64 = i64::try_from(share_abs).map_err(|_| FinncaError::InvalidAmount {
            input: share_abs.to_string(),
            reason: "cash flow proportional allocation overflowed i64".to_string(),
        })?;
        let signed_share =
            share_i64
                .checked_mul(sign)
                .ok_or_else(|| FinncaError::InvalidAmount {
                    input: share_i64.to_string(),
                    reason: "cash flow signed allocation overflowed i64".to_string(),
                })?;
        if signed_share != 0 {
            out.push((prefix.clone(), signed_share, *activity));
        }
    }
    Ok(out)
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

pub(crate) fn earliest_non_draft_date(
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

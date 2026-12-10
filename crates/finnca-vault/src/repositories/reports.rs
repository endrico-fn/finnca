//! Double-entry financial statements, overview telemetry, time-series analytics, and trial balance.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{Datelike, Months, NaiveDate, TimeDelta, Utc};
use finnca_core::{
    AccountType, FinncaError, FxRatePoint, compute_delta_pct, compute_savings_rate_pct,
    fiscal_year_start_date, path_group_prefix, resolve_fx_conversion, resolve_fx_rate_decimal,
    validate_iso_date,
};
use rusqlite::{Connection, OptionalExtension, params};
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};

use crate::settings::load_settings;

use super::currencies::{CurrencyExposureItem, get_fx_exposure};
use super::{
    CurrencyMeta, account_type_from_str, load_active_fx_rate_points, lookup_currency,
    map_sqlite_error, parse_exponent_i64,
};

const MAX_DAILY_GAPFILL_DAYS: i64 = 366;
const TOP_EXPENSE_PATHS_LIMIT: usize = 5;

/// Relative time-window presets for net worth and cashflow time-series charts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum TimeRange {
    /// Trailing 1-month window.
    OneMonth,
    /// Trailing 3-month window.
    ThreeMonths,
    /// Trailing 6-month window.
    SixMonths,
    /// Current fiscal year to `as_of_date`.
    YearToDate,
    /// Trailing 12-month window.
    OneYear,
    /// Full ledger history since the earliest non-`Draft` entry.
    All,
}

/// Aggregated category spending or inflow share row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PathBreakdownItem {
    /// Colon-delimited category prefix (typically depth 2, e.g. `Expenses:Business`).
    pub path_prefix: String,
    /// Signed base-currency minor units for this category.
    pub amount_minor: i64,
    /// Percentage share of total formatted to 1 decimal place (e.g. `"42.5"`).
    pub share_pct: String,
}

/// Asset or liability liquidity snapshot for [`OverviewMetrics`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountLiquidityItem {
    /// Unique account identifier.
    pub account_id: String,
    /// Flat colon-delimited account path.
    pub path: String,
    /// `Asset` or `Liability`.
    pub account_type: AccountType,
    /// Native currency code of the account.
    pub native_currency: String,
    /// Native currency display symbol.
    pub native_symbol: String,
    /// Native currency exponent (`0..=8`).
    pub native_exponent: u8,
    /// Exact signed native balance (`Debit > 0`, `Credit < 0`).
    pub native_minor: i64,
    /// Equivalent in `base_currency` at closing rate `<= as_of_date`, or `None` if rate missing.
    pub base_equivalent_minor: Option<i64>,
}

/// Executive overview KPI metrics and top-line breakdowns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OverviewMetrics {
    /// Base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Valuation date (`YYYY-MM-DD`).
    pub as_of_date: String,
    /// Consolidated net worth (`total_assets_minor - total_liabilities_minor`).
    pub net_worth_minor: i64,
    /// Consolidated asset balance as of `as_of_date`.
    pub total_assets_minor: i64,
    /// Consolidated liability obligation magnitude as of `as_of_date`.
    pub total_liabilities_minor: i64,
    /// Period-to-date operating income (`Income` accounts) in `base_currency`.
    pub period_inflow_minor: i64,
    /// Period-to-date operating expenses (`Expense` accounts) in `base_currency`.
    pub period_outflow_minor: i64,
    /// Net period cashflow (`period_inflow_minor - period_outflow_minor`).
    pub net_cashflow_minor: i64,
    /// Exact savings rate percentage (`(inflow - outflow) / inflow * 100`) to 1 decimal place.
    pub savings_rate_pct: Option<String>,
    /// Percentage delta vs prior month end net worth.
    pub net_worth_delta_pct: Option<String>,
    /// Percentage delta vs prior month inflow.
    pub inflow_delta_pct: Option<String>,
    /// Percentage delta vs prior month outflow.
    pub outflow_delta_pct: Option<String>,
    /// Top expense groups for the current period.
    pub top_expense_paths: Vec<PathBreakdownItem>,
    /// Non-archived asset and liability accounts ordered by balance relevance.
    pub liquidity_accounts: Vec<AccountLiquidityItem>,
    /// Foreign currencies lacking reachable FX rates during valuation.
    pub missing_fx_currencies: Vec<String>,
}

/// Single point in [`NetWorthSeries`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetWorthPoint {
    /// Valuation date (`YYYY-MM-DD`).
    pub date: String,
    /// Net worth (`assets_minor - liabilities_minor`) in `base_currency`.
    pub net_worth_minor: i64,
    /// Total assets in `base_currency`.
    pub assets_minor: i64,
    /// Total liabilities magnitude in `base_currency`.
    pub liabilities_minor: i64,
}

/// Chronological net worth time series returned by [`get_net_worth_series`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetWorthSeries {
    /// Base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Ordered valuation points.
    pub points: Vec<NetWorthPoint>,
    /// Currencies missing reachable FX rates across the series.
    pub missing_fx_currencies: Vec<String>,
}

/// Single bucket in [`CashflowSeries`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CashflowPoint {
    /// Period label (`YYYY-MM` or `YYYY-MM-DD` for 1-month daily granularity).
    pub period: String,
    /// Operating inflow (`Income`) in `base_currency`.
    pub inflow_minor: i64,
    /// Operating outflow (`Expense`) in `base_currency`.
    pub outflow_minor: i64,
    /// Net period surplus (`inflow_minor - outflow_minor`).
    pub net_minor: i64,
}

/// Chronological cashflow series returned by [`get_cashflow_series`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CashflowSeries {
    /// Base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Ordered period buckets.
    pub points: Vec<CashflowPoint>,
    /// Currencies missing reachable FX rates across the series.
    pub missing_fx_currencies: Vec<String>,
}

/// Line item used across Income Statement, Balance Sheet, and Cash Flow Statement reports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StatementLine {
    /// Underlying account ID when representing a single ledger account.
    pub account_id: Option<String>,
    /// Full colon-delimited account path.
    pub path: String,
    /// Category prefix (`path_group_prefix(path, 2)`).
    pub group_prefix: String,
    /// Single native currency code when unambiguous for this account.
    pub native_currency: Option<String>,
    /// Native display symbol when `native_currency` is present.
    pub native_symbol: Option<String>,
    /// Native exponent when `native_currency` is present.
    pub native_exponent: Option<u8>,
    /// Native signed/normalized minor balance when single-currency.
    pub native_minor: Option<i64>,
    /// Base-currency amount in minor units.
    pub base_minor: i64,
    /// Comparative prior-period base amount when requested.
    pub prior_base_minor: Option<i64>,
    /// Percentage delta vs `prior_base_minor`.
    pub delta_pct: Option<String>,
}

/// Period Profit & Loss / Income Statement report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IncomeStatementReport {
    /// Base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Inclusive period start (`YYYY-MM-DD`).
    pub date_from: String,
    /// Inclusive period end (`YYYY-MM-DD`).
    pub date_to: String,
    /// Prior comparison start date, if `compare_prior` was requested.
    pub prior_date_from: Option<String>,
    /// Prior comparison end date, if `compare_prior` was requested.
    pub prior_date_to: Option<String>,
    /// Revenue account lines sorted by path.
    pub income_lines: Vec<StatementLine>,
    /// Expense account lines sorted by path.
    pub expense_lines: Vec<StatementLine>,
    /// Sum of `income_lines` in `base_currency`.
    pub total_income_minor: i64,
    /// Sum of `expense_lines` in `base_currency`.
    pub total_expense_minor: i64,
    /// Net income (`total_income_minor - total_expense_minor`).
    pub net_income_minor: i64,
    /// Prior period net income, if `compare_prior` was requested.
    pub prior_net_income_minor: Option<i64>,
    /// Percentage change in net income vs prior period.
    pub net_income_delta_pct: Option<String>,
    /// Foreign currencies missing reachable FX rates.
    pub missing_fx_currencies: Vec<String>,
}

/// Point-in-time Balance Sheet with virtual retained earnings and FX translation adjustment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BalanceSheetReport {
    /// Base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Valuation date (`YYYY-MM-DD`).
    pub as_of_date: String,
    /// Fiscal year start date (`YYYY-MM-01`) derived from `settings.fiscal_year_start_month`.
    pub fiscal_year_start: String,
    /// Asset account lines valued at closing FX rate `<= as_of_date`.
    pub asset_lines: Vec<StatementLine>,
    /// Liability account lines valued at closing FX rate `<= as_of_date`.
    pub liability_lines: Vec<StatementLine>,
    /// Explicit `Equity` account lines valued at historical `entry_date` FX rates.
    pub equity_lines: Vec<StatementLine>,
    /// Consolidated total assets.
    pub total_assets_minor: i64,
    /// Consolidated total liabilities magnitude.
    pub total_liabilities_minor: i64,
    /// Consolidated explicit equity balance.
    pub total_equity_minor: i64,
    /// Virtual retained earnings (`Income - Expenses` strictly prior to `fiscal_year_start`).
    pub retained_earnings_minor: i64,
    /// Current fiscal year net income (`fiscal_year_start ..= as_of_date`).
    pub current_period_net_income_minor: i64,
    /// Cumulative currency translation / unrealized FX adjustment balancing historical equity & P&L to closing net assets.
    pub translation_adjustment_minor: i64,
    /// Sum of liabilities, equity, retained earnings, current net income, and translation adjustment.
    pub total_liabilities_and_equity_minor: i64,
    /// `true` when `missing_fx_currencies` is empty and `total_assets_minor == total_liabilities_and_equity_minor`.
    pub equation_balanced: bool,
    /// Foreign currencies missing reachable FX rates.
    pub missing_fx_currencies: Vec<String>,
}

/// Direct Cash Flow Statement over `[date_from, date_to]`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CashFlowStatementReport {
    /// Base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Inclusive period start (`YYYY-MM-DD`).
    pub date_from: String,
    /// Inclusive period end (`YYYY-MM-DD`).
    pub date_to: String,
    /// Period net movement per `Asset` account.
    pub cash_account_lines: Vec<StatementLine>,
    /// External cash inflow counterparty categories.
    pub inflow_categories: Vec<PathBreakdownItem>,
    /// External cash outflow counterparty categories.
    pub outflow_categories: Vec<PathBreakdownItem>,
    /// Total external cash inflows in `base_currency`.
    pub total_inflow_minor: i64,
    /// Total external cash outflows in `base_currency`.
    pub total_outflow_minor: i64,
    /// Net change in consolidated cash assets (`total_inflow_minor - total_outflow_minor`).
    pub net_cash_change_minor: i64,
    /// Foreign currencies missing reachable FX rates.
    pub missing_fx_currencies: Vec<String>,
}

/// Native per-currency row in [`TrialBalanceReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialBalanceRow {
    /// Account identifier.
    pub account_id: String,
    /// Colon-delimited account path.
    pub path: String,
    /// Account classification.
    pub account_type: AccountType,
    /// Whether this is a system-managed account (e.g. `Trading:FX:<CCY>`).
    pub is_system: bool,
    /// Posting currency code.
    pub currency_code: String,
    /// Currency display symbol.
    pub symbol: String,
    /// Currency minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Cumulative positive debits (`>= 0`).
    pub debit_minor: i64,
    /// Cumulative positive credit magnitude (`>= 0`).
    pub credit_minor: i64,
    /// Net ending balance (`debit_minor - credit_minor`).
    pub ending_balance_minor: i64,
}

/// Per-currency debit/credit footing check in [`TrialBalanceReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialBalanceCurrencyTotal {
    /// Currency code.
    pub currency_code: String,
    /// Display symbol.
    pub symbol: String,
    /// Minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Sum of debits across all accounts in `currency_code`.
    pub total_debit_minor: i64,
    /// Sum of credits across all accounts in `currency_code`.
    pub total_credit_minor: i64,
    /// `true` when `total_debit_minor == total_credit_minor`.
    pub balanced: bool,
}

/// Native multi-currency Trial Balance as of `as_of_date`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrialBalanceReport {
    /// Valuation cutoff date (`YYYY-MM-DD`).
    pub as_of_date: String,
    /// Account rows ordered by `path ASC, currency_code ASC`.
    pub rows: Vec<TrialBalanceRow>,
    /// Per-currency debit/credit parity summaries.
    pub totals: Vec<TrialBalanceCurrencyTotal>,
    /// `true` when every currency total is balanced.
    pub all_balanced: bool,
}

/// Single daily outflow point in [`VisualAnalyticsReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DailySpendPoint {
    /// Entry date (`YYYY-MM-DD`).
    pub date: String,
    /// Net expense outflow on `date` in `base_currency`.
    pub outflow_minor: i64,
}

/// Visual spending analytics, runway, and FX exposure bundle for analytics dashboards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VisualAnalyticsReport {
    /// Base reporting currency code.
    pub base_currency: String,
    /// Display symbol of `base_currency`.
    pub base_symbol: String,
    /// Minor-unit exponent of `base_currency`.
    pub base_exponent: u8,
    /// Inclusive period start (`YYYY-MM-DD`).
    pub date_from: String,
    /// Inclusive period end (`YYYY-MM-DD`).
    pub date_to: String,
    /// Expense breakdown grouped by 2-segment path prefix.
    pub expense_breakdown: Vec<PathBreakdownItem>,
    /// Daily spending series over `[date_from, date_to]`.
    pub daily_spending: Vec<DailySpendPoint>,
    /// Multi-currency asset/liability/trading exposure.
    pub currency_exposure: Vec<CurrencyExposureItem>,
    /// Average monthly expense burn in `base_currency`.
    pub avg_monthly_burn_minor: i64,
    /// Consolidated assets as of `date_to`.
    pub liquid_assets_minor: i64,
    /// Estimated cash runway in months formatted to 1 decimal place, or `None` when burn `<= 0`.
    pub runway_months: Option<String>,
    /// Foreign currencies missing reachable FX rates.
    pub missing_fx_currencies: Vec<String>,
}

struct ReportPostingRow {
    entry_id: String,
    entry_date: String,
    account_id: String,
    path: String,
    account_type: AccountType,
    currency_code: String,
    symbol: String,
    exponent: u8,
    amount_minor: i64,
}

#[derive(Default)]
struct AssetLiabilitySnapshot {
    asset_lines: Vec<StatementLine>,
    liability_lines: Vec<StatementLine>,
    total_assets_minor: i64,
    total_liabilities_minor: i64,
}

/// Computes executive overview metrics as of `as_of_date` (defaults to today UTC).
///
/// # Errors
///
/// Returns [`FinncaError`] on invalid dates, missing base currency, invalid FX rates, or storage errors.
pub fn get_overview_metrics(
    conn: &Connection,
    as_of_date: Option<&str>,
) -> Result<OverviewMetrics, FinncaError> {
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

    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let rates = load_active_fx_rate_points(conn)?;
    let postings = load_postings_in_range(conn, None, &as_of)?;

    let mut missing_fx = BTreeSet::new();
    let current_snapshot = compute_asset_liability_snapshot(
        postings.iter().filter(|row| row.entry_date <= as_of),
        &as_of,
        &base_meta,
        &rates,
        &mut missing_fx,
    )?;

    let mut prior_missing_fx = BTreeSet::new();
    let prior_snapshot = compute_asset_liability_snapshot(
        postings
            .iter()
            .filter(|row| row.entry_date <= prev_month_end),
        &prev_month_end,
        &base_meta,
        &rates,
        &mut prior_missing_fx,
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
            .filter(|row| row.entry_date >= month_start && row.entry_date <= as_of),
        &base_meta,
        &rates,
        &mut missing_fx,
    )?;

    let (prior_inflow_minor, prior_outflow_minor, _) = sum_income_expense_range(
        postings
            .iter()
            .filter(|row| row.entry_date >= prev_month_start && row.entry_date <= prev_month_end),
        &base_meta,
        &rates,
        &mut prior_missing_fx,
    )?;

    let net_cashflow_minor = checked_sub_i64(
        period_inflow_minor,
        period_outflow_minor,
        "overview net cashflow",
    )?;
    let savings_rate_pct = compute_savings_rate_pct(period_inflow_minor, period_outflow_minor);
    let net_worth_delta_pct = compute_delta_pct(net_worth_minor, prior_net_worth_minor);
    let inflow_delta_pct = compute_delta_pct(period_inflow_minor, prior_inflow_minor);
    let outflow_delta_pct = compute_delta_pct(period_outflow_minor, prior_outflow_minor);

    let mut top_expense_paths = build_breakdown_items(expense_by_prefix, period_outflow_minor);
    top_expense_paths.truncate(TOP_EXPENSE_PATHS_LIMIT);

    let liquidity_accounts =
        load_liquidity_accounts(conn, &postings, &as_of, &base_meta, &rates, &mut missing_fx)?;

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
    let rates = load_active_fx_rate_points(conn)?;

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
                &rates,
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
    let rates = load_active_fx_rate_points(conn)?;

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
        let Some(converted) = convert_posting_to_base(row, &base_meta, &rates, &mut missing_fx)?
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
    let (from_str, to_str) = validate_date_range(date_from, date_to)?;
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let rates = load_active_fx_rate_points(conn)?;

    let (prior_from, prior_to) = if compare_prior {
        let (pf, pt) = compute_prior_period(&from_str, &to_str)?;
        (Some(pf), Some(pt))
    } else {
        (None, None)
    };

    let query_start = prior_from.as_deref().unwrap_or(&from_str);
    let postings = load_postings_in_range(conn, Some(query_start), &to_str)?;

    let mut missing_fx = BTreeSet::new();
    let current_acc = aggregate_pnl_accounts(
        postings
            .iter()
            .filter(|row| row.entry_date >= from_str && row.entry_date <= to_str),
        &base_meta,
        &rates,
        &mut missing_fx,
    )?;

    let prior_acc = if let (Some(pf), Some(pt)) = (&prior_from, &prior_to) {
        let mut prior_missing = BTreeSet::new();
        Some(aggregate_pnl_accounts(
            postings
                .iter()
                .filter(|row| row.entry_date >= *pf && row.entry_date <= *pt),
            &base_meta,
            &rates,
            &mut prior_missing,
        )?)
    } else {
        None
    };

    let (income_lines, total_income_minor, prior_income_total) =
        build_pnl_statement_lines(AccountType::Income, &current_acc, prior_acc.as_ref())?;
    let (expense_lines, total_expense_minor, prior_expense_total) =
        build_pnl_statement_lines(AccountType::Expense, &current_acc, prior_acc.as_ref())?;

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
    let rates = load_active_fx_rate_points(conn)?;
    let postings = load_postings_in_range(conn, None, &as_of)?;

    let mut missing_fx = BTreeSet::new();
    let al_snapshot = compute_asset_liability_snapshot(
        postings.iter(),
        &as_of,
        &base_meta,
        &rates,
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
        &rates,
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

    let (translation_adjustment_minor, total_liabilities_and_equity_minor, equation_balanced) =
        if missing_fx.is_empty() {
            let cta = checked_sub_i64(
                al_snapshot.total_assets_minor,
                pre_translation_total,
                "currency translation adjustment",
            )?;
            let total_l_e =
                checked_add_i64(pre_translation_total, cta, "total liabilities and equity")?;
            (cta, total_l_e, al_snapshot.total_assets_minor == total_l_e)
        } else {
            (0, pre_translation_total, false)
        };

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
    let (from_str, to_str) = validate_date_range(date_from, date_to)?;
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let rates = load_active_fx_rate_points(conn)?;
    let postings = load_postings_in_range(conn, Some(&from_str), &to_str)?;

    let mut missing_fx = BTreeSet::new();
    let mut cash_accounts: BTreeMap<String, AccountAggregation> = BTreeMap::new();
    let mut entries: BTreeMap<String, Vec<&ReportPostingRow>> = BTreeMap::new();

    for row in &postings {
        entries.entry(row.entry_id.clone()).or_default().push(row);
        if row.account_type == AccountType::Asset {
            let base_delta =
                convert_posting_to_base(row, &base_meta, &rates, &mut missing_fx)?.unwrap_or(0);
            let agg = cash_accounts
                .entry(row.account_id.clone())
                .or_insert_with(|| AccountAggregation::new(row));
            agg.record(row, row.amount_minor, base_delta)?;
        }
    }

    let mut inflow_by_prefix: BTreeMap<String, i64> = BTreeMap::new();
    let mut outflow_by_prefix: BTreeMap<String, i64> = BTreeMap::new();
    for entry_rows in entries.values() {
        attribute_cash_flow_entry(
            entry_rows,
            &base_meta,
            &rates,
            &mut missing_fx,
            &mut inflow_by_prefix,
            &mut outflow_by_prefix,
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
    let (from_str, to_str) = validate_date_range(date_from, date_to)?;
    let d_from = parse_naive_date(&from_str)?;
    let d_to = parse_naive_date(&to_str)?;

    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let rates = load_active_fx_rate_points(conn)?;
    let all_postings_to_end = load_postings_in_range(conn, None, &to_str)?;

    let mut missing_fx = BTreeSet::new();
    let (_, total_expense_minor, expense_by_prefix) = sum_income_expense_range(
        all_postings_to_end
            .iter()
            .filter(|row| row.entry_date >= from_str && row.entry_date <= to_str),
        &base_meta,
        &rates,
        &mut missing_fx,
    )?;

    let daily_spending = build_daily_spending_series(
        &all_postings_to_end,
        (d_from, d_to, &from_str, &to_str),
        &base_meta,
        &rates,
        &mut missing_fx,
    )?;

    let snapshot = compute_asset_liability_snapshot(
        all_postings_to_end.iter(),
        &to_str,
        &base_meta,
        &rates,
        &mut missing_fx,
    )?;
    let liquid_assets_minor = snapshot.total_assets_minor;
    let (avg_monthly_burn_minor, runway_months) =
        compute_burn_and_runway(total_expense_minor, liquid_assets_minor, d_from, d_to)?;

    let exposure = get_fx_exposure(conn)?;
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

fn compute_equity_and_retained_earnings(
    postings: &[ReportPostingRow],
    fiscal_year_start: &str,
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
) -> Result<(Vec<StatementLine>, i64, i64, i64), FinncaError> {
    let mut equity_accounts: BTreeMap<String, AccountAggregation> = BTreeMap::new();
    let mut retained_earnings_minor = 0i64;
    let mut current_period_net_income_minor = 0i64;

    for row in postings {
        match row.account_type {
            AccountType::Equity => {
                let Some(converted) = convert_posting_to_base(row, base_meta, rates, missing_fx)?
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
                let Some(converted) = convert_posting_to_base(row, base_meta, rates, missing_fx)?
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

fn attribute_cash_flow_entry(
    entry_rows: &[&ReportPostingRow],
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
    inflow_by_prefix: &mut BTreeMap<String, i64>,
    outflow_by_prefix: &mut BTreeMap<String, i64>,
) -> Result<(), FinncaError> {
    if !entry_rows
        .iter()
        .any(|row| row.account_type == AccountType::Asset)
    {
        return Ok(());
    }

    let mut asset_net_base = 0i64;
    let mut entry_fx_complete = true;
    let mut counterparties: Vec<(String, i64)> = Vec::new();

    for row in entry_rows {
        let Some(base_amt) = convert_posting_to_base(row, base_meta, rates, missing_fx)? else {
            entry_fx_complete = false;
            continue;
        };
        match row.account_type {
            AccountType::Asset => {
                asset_net_base = checked_add_i64(asset_net_base, base_amt, "cash flow asset net")?;
            }
            AccountType::Trading => {}
            AccountType::Liability
            | AccountType::Equity
            | AccountType::Income
            | AccountType::Expense => {
                let cash_effect = checked_neg_i64(base_amt, "cash flow counterparty effect")?;
                counterparties.push((path_group_prefix(&row.path, 2), cash_effect));
            }
        }
    }

    if !entry_fx_complete || (asset_net_base == 0 && counterparties.is_empty()) {
        return Ok(());
    }

    let mut counter_sum = 0i64;
    for (prefix, cash_effect) in counterparties {
        counter_sum = checked_add_i64(counter_sum, cash_effect, "cash flow counterparty sum")?;
        record_cash_flow_category(prefix, cash_effect, inflow_by_prefix, outflow_by_prefix)?;
    }

    let residual = checked_sub_i64(asset_net_base, counter_sum, "cash flow FX residual")?;
    if residual != 0 {
        record_cash_flow_category(
            "Trading:FX".to_string(),
            residual,
            inflow_by_prefix,
            outflow_by_prefix,
        )?;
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

fn build_daily_spending_series(
    postings: &[ReportPostingRow],
    span: (NaiveDate, NaiveDate, &str, &str),
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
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
        let Some(converted) = convert_posting_to_base(row, base_meta, rates, missing_fx)? else {
            continue;
        };
        let acc = daily_totals.entry(row.entry_date.clone()).or_insert(0);
        *acc = checked_add_i64(*acc, converted, "visual analytics daily spend")?;
    }

    let span_days = (d_to - d_from).num_days() + 1;
    let mut daily_spending = Vec::new();
    if span_days <= MAX_DAILY_GAPFILL_DAYS {
        let mut cur = d_from;
        while cur <= d_to {
            let key = cur.format("%Y-%m-%d").to_string();
            let outflow_minor = daily_totals.get(&key).copied().unwrap_or(0);
            daily_spending.push(DailySpendPoint {
                date: key,
                outflow_minor,
            });
            let Some(next) = cur.succ_opt() else {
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
    d_from: NaiveDate,
    d_to: NaiveDate,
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

struct AccountAggregation {
    path: String,
    account_type: AccountType,
    native_by_ccy: BTreeMap<String, (String, u8, i64)>,
    base_minor: i64,
}

impl AccountAggregation {
    fn new(row: &ReportPostingRow) -> Self {
        Self {
            path: row.path.clone(),
            account_type: row.account_type,
            native_by_ccy: BTreeMap::new(),
            base_minor: 0,
        }
    }

    fn record(
        &mut self,
        row: &ReportPostingRow,
        normalized_native: i64,
        normalized_base: i64,
    ) -> Result<(), FinncaError> {
        self.base_minor = checked_add_i64(
            self.base_minor,
            normalized_base,
            "statement account base sum",
        )?;
        let entry = self
            .native_by_ccy
            .entry(row.currency_code.clone())
            .or_insert_with(|| (row.symbol.clone(), row.exponent, 0));
        entry.2 = checked_add_i64(entry.2, normalized_native, "statement account native sum")?;
        Ok(())
    }

    fn single_native_meta(&self) -> Option<(String, String, u8, i64)> {
        if self.native_by_ccy.len() != 1 {
            return None;
        }
        self.native_by_ccy
            .iter()
            .next()
            .map(|(ccy, (sym, exp, amt))| (ccy.clone(), sym.clone(), *exp, *amt))
    }

    fn single_native_minor(&self) -> Option<i64> {
        self.single_native_meta().map(|(_, _, _, amt)| amt)
    }

    fn into_statement_line(
        self,
        account_id: Option<String>,
        prior_base_minor: Option<i64>,
        delta_pct: Option<String>,
    ) -> StatementLine {
        let single = self.single_native_meta();
        let (native_currency, native_symbol, native_exponent, native_minor) = match single {
            Some((ccy, sym, exp, amt)) => (Some(ccy), Some(sym), Some(exp), Some(amt)),
            None => (None, None, None, None),
        };
        let group_prefix = path_group_prefix(&self.path, 2);
        StatementLine {
            account_id,
            path: self.path,
            group_prefix,
            native_currency,
            native_symbol,
            native_exponent,
            native_minor,
            base_minor: self.base_minor,
            prior_base_minor,
            delta_pct,
        }
    }
}

fn resolve_as_of_date(as_of_date: Option<&str>) -> Result<String, FinncaError> {
    match as_of_date.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            validate_iso_date(raw)?;
            Ok(raw.to_string())
        }
        None => Ok(Utc::now().format("%Y-%m-%d").to_string()),
    }
}

fn validate_date_range(date_from: &str, date_to: &str) -> Result<(String, String), FinncaError> {
    let from = date_from.trim();
    let to = date_to.trim();
    validate_iso_date(from)?;
    validate_iso_date(to)?;
    if from > to {
        return Err(FinncaError::StorageError {
            message: format!("date_from ({from}) must not be after date_to ({to})"),
        });
    }
    Ok((from.to_string(), to.to_string()))
}

fn parse_naive_date(iso: &str) -> Result<NaiveDate, FinncaError> {
    NaiveDate::parse_from_str(iso, "%Y-%m-%d").map_err(|err| FinncaError::StorageError {
        message: format!("invalid ISO date '{iso}': {err}"),
    })
}

fn last_day_of_month(year: i32, month: u32) -> Result<NaiveDate, FinncaError> {
    let first =
        NaiveDate::from_ymd_opt(year, month, 1).ok_or_else(|| FinncaError::StorageError {
            message: format!("invalid year/month {year:04}-{month:02}"),
        })?;
    let next_month =
        first
            .checked_add_months(Months::new(1))
            .ok_or_else(|| FinncaError::StorageError {
                message: format!("month overflow after {year:04}-{month:02}"),
            })?;
    next_month
        .pred_opt()
        .ok_or_else(|| FinncaError::StorageError {
            message: format!("date underflow in {year:04}-{month:02}"),
        })
}

fn compute_prior_period(from_str: &str, to_str: &str) -> Result<(String, String), FinncaError> {
    let d_from = parse_naive_date(from_str)?;
    let d_to = parse_naive_date(to_str)?;
    let month_end = last_day_of_month(d_to.year(), d_to.month())?;

    if d_from.day() == 1 && d_to == month_end {
        let months_span = (d_to.year() - d_from.year()) * 12
            + i32::try_from(d_to.month()).unwrap_or(1)
            - i32::try_from(d_from.month()).unwrap_or(1)
            + 1;
        let span_u32 = u32::try_from(months_span).map_err(|err| FinncaError::StorageError {
            message: format!("prior period month span invalid: {err}"),
        })?;
        let prior_from = d_from
            .checked_sub_months(Months::new(span_u32))
            .ok_or_else(|| FinncaError::StorageError {
                message: format!("prior period underflow before '{from_str}'"),
            })?;
        let prior_to = d_from.pred_opt().ok_or_else(|| FinncaError::StorageError {
            message: format!("prior period underflow before '{from_str}'"),
        })?;
        return Ok((
            prior_from.format("%Y-%m-%d").to_string(),
            prior_to.format("%Y-%m-%d").to_string(),
        ));
    }

    let span_days = (d_to - d_from).num_days();
    let prior_to = d_from.pred_opt().ok_or_else(|| FinncaError::StorageError {
        message: format!("prior period underflow before '{from_str}'"),
    })?;
    let prior_from = prior_to
        .checked_sub_signed(TimeDelta::days(span_days))
        .ok_or_else(|| FinncaError::StorageError {
            message: format!("prior period underflow before '{from_str}'"),
        })?;
    Ok((
        prior_from.format("%Y-%m-%d").to_string(),
        prior_to.format("%Y-%m-%d").to_string(),
    ))
}

fn compute_period_months_decimal(
    d_from: NaiveDate,
    d_to: NaiveDate,
) -> Result<Decimal, FinncaError> {
    let month_end = last_day_of_month(d_to.year(), d_to.month())?;
    if d_from.day() == 1 && d_to == month_end {
        let months = (d_to.year() - d_from.year()) * 12 + i32::try_from(d_to.month()).unwrap_or(1)
            - i32::try_from(d_from.month()).unwrap_or(1)
            + 1;
        return Ok(Decimal::from(months.max(1)));
    }
    let days = (d_to - d_from).num_days() + 1;
    if days <= 31 {
        return Ok(Decimal::ONE);
    }
    Ok(Decimal::from(days) / Decimal::new(304_375, 4))
}

fn load_postings_in_range(
    conn: &Connection,
    date_from: Option<&str>,
    date_to: &str,
) -> Result<Vec<ReportPostingRow>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT
                 p.entry_id,
                 je.entry_date,
                 p.account_id,
                 a.path,
                 a.account_type,
                 p.currency_code,
                 c.symbol,
                 c.exponent,
                 p.amount_minor
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN accounts a ON a.id = p.account_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE je.status != 'Draft'
               AND (?1 IS NULL OR je.entry_date >= ?1)
               AND je.entry_date <= ?2
             ORDER BY je.entry_date ASC, p.entry_id ASC, p.sort_order ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare report postings query", &err))?;

    let rows = stmt
        .query_map(params![date_from, date_to], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute report postings query", &err))?;

    let mut out = Vec::new();
    for row_res in rows {
        let (
            entry_id,
            entry_date,
            account_id,
            path,
            type_raw,
            currency_code,
            symbol,
            exponent_i64,
            amount_minor,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read report posting row", &err))?;
        let exponent = parse_exponent_i64(&currency_code, exponent_i64)?;
        let account_type = account_type_from_str(&type_raw)?;
        out.push(ReportPostingRow {
            entry_id,
            entry_date,
            account_id,
            path,
            account_type,
            currency_code,
            symbol,
            exponent,
            amount_minor,
        });
    }
    Ok(out)
}

fn earliest_non_draft_date(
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

fn convert_posting_to_base(
    row: &ReportPostingRow,
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
) -> Result<Option<i64>, FinncaError> {
    convert_amount_or_track(
        row.amount_minor,
        &row.currency_code,
        row.exponent,
        base_meta,
        &row.entry_date,
        rates,
        missing_fx,
    )
}

fn convert_amount_or_track(
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    base_meta: &CurrencyMeta,
    valuation_date: &str,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
) -> Result<Option<i64>, FinncaError> {
    if let Some(converted) = resolve_fx_conversion(
        amount_minor,
        from_ccy,
        from_exp,
        &base_meta.code,
        base_meta.exponent,
        valuation_date,
        rates,
        &base_meta.code,
    ) {
        return Ok(Some(converted));
    }

    if resolve_fx_rate_decimal(
        from_ccy,
        &base_meta.code,
        valuation_date,
        rates,
        &base_meta.code,
    )
    .is_some()
    {
        return Err(FinncaError::InvalidAmount {
            input: amount_minor.to_string(),
            reason: format!(
                "FX conversion overflowed 64-bit minor units for {from_ccy}/{}",
                base_meta.code
            ),
        });
    }

    if from_ccy != base_meta.code {
        missing_fx.insert(from_ccy.to_string());
    }
    Ok(None)
}

fn compute_asset_liability_snapshot<'a, I>(
    postings: I,
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
) -> Result<AssetLiabilitySnapshot, FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    struct RawAccountBalance {
        path: String,
        account_type: AccountType,
        currency_code: String,
        symbol: String,
        exponent: u8,
        raw_minor: i64,
    }

    let mut by_account: BTreeMap<String, RawAccountBalance> = BTreeMap::new();
    for row in postings {
        if !matches!(
            row.account_type,
            AccountType::Asset | AccountType::Liability
        ) {
            continue;
        }
        let entry = by_account
            .entry(row.account_id.clone())
            .or_insert_with(|| RawAccountBalance {
                path: row.path.clone(),
                account_type: row.account_type,
                currency_code: row.currency_code.clone(),
                symbol: row.symbol.clone(),
                exponent: row.exponent,
                raw_minor: 0,
            });
        entry.raw_minor = checked_add_i64(
            entry.raw_minor,
            row.amount_minor,
            "asset/liability native sum",
        )?;
    }

    let mut snapshot = AssetLiabilitySnapshot::default();
    for (account_id, acc) in by_account {
        if acc.raw_minor == 0 {
            continue;
        }
        let native_normalized = match acc.account_type {
            AccountType::Asset => acc.raw_minor,
            AccountType::Liability => checked_neg_i64(acc.raw_minor, "liability native balance")?,
            _ => continue,
        };
        let Some(base_minor) = convert_amount_or_track(
            native_normalized,
            &acc.currency_code,
            acc.exponent,
            base_meta,
            as_of_date,
            rates,
            missing_fx,
        )?
        else {
            continue;
        };

        let line = StatementLine {
            account_id: Some(account_id),
            group_prefix: path_group_prefix(&acc.path, 2),
            path: acc.path,
            native_currency: Some(acc.currency_code),
            native_symbol: Some(acc.symbol),
            native_exponent: Some(acc.exponent),
            native_minor: Some(native_normalized),
            base_minor,
            prior_base_minor: None,
            delta_pct: None,
        };

        match acc.account_type {
            AccountType::Asset => {
                snapshot.total_assets_minor =
                    checked_add_i64(snapshot.total_assets_minor, base_minor, "total assets")?;
                snapshot.asset_lines.push(line);
            }
            AccountType::Liability => {
                snapshot.total_liabilities_minor = checked_add_i64(
                    snapshot.total_liabilities_minor,
                    base_minor,
                    "total liabilities",
                )?;
                snapshot.liability_lines.push(line);
            }
            _ => {}
        }
    }

    snapshot.asset_lines.sort_by(|a, b| a.path.cmp(&b.path));
    snapshot.liability_lines.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(snapshot)
}

fn sum_income_expense_range<'a, I>(
    postings: I,
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
) -> Result<(i64, i64, BTreeMap<String, i64>), FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    let mut total_inflow = 0i64;
    let mut total_outflow = 0i64;
    let mut expense_by_prefix: BTreeMap<String, i64> = BTreeMap::new();

    for row in postings {
        match row.account_type {
            AccountType::Income => {
                let Some(converted) = convert_posting_to_base(row, base_meta, rates, missing_fx)?
                else {
                    continue;
                };
                let rev = checked_neg_i64(converted, "period income")?;
                total_inflow = checked_add_i64(total_inflow, rev, "period total inflow")?;
            }
            AccountType::Expense => {
                let Some(converted) = convert_posting_to_base(row, base_meta, rates, missing_fx)?
                else {
                    continue;
                };
                total_outflow = checked_add_i64(total_outflow, converted, "period total outflow")?;
                let prefix = path_group_prefix(&row.path, 2);
                let acc = expense_by_prefix.entry(prefix).or_insert(0);
                *acc = checked_add_i64(*acc, converted, "expense prefix total")?;
            }
            _ => {}
        }
    }

    Ok((total_inflow, total_outflow, expense_by_prefix))
}

fn aggregate_pnl_accounts<'a, I>(
    postings: I,
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
) -> Result<BTreeMap<String, AccountAggregation>, FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    let mut by_account: BTreeMap<String, AccountAggregation> = BTreeMap::new();
    for row in postings {
        let is_income = match row.account_type {
            AccountType::Income => true,
            AccountType::Expense => false,
            _ => continue,
        };
        let Some(converted) = convert_posting_to_base(row, base_meta, rates, missing_fx)? else {
            continue;
        };
        let (norm_native, norm_base) = if is_income {
            (
                checked_neg_i64(row.amount_minor, "income native amount")?,
                checked_neg_i64(converted, "income base amount")?,
            )
        } else {
            (row.amount_minor, converted)
        };
        let entry = by_account
            .entry(row.account_id.clone())
            .or_insert_with(|| AccountAggregation::new(row));
        entry.record(row, norm_native, norm_base)?;
    }
    Ok(by_account)
}

fn build_pnl_statement_lines(
    kind: AccountType,
    current_map: &BTreeMap<String, AccountAggregation>,
    prior_map: Option<&BTreeMap<String, AccountAggregation>>,
) -> Result<(Vec<StatementLine>, i64, i64), FinncaError> {
    let mut all_ids = BTreeSet::new();
    for (id, agg) in current_map {
        if agg.account_type == kind {
            all_ids.insert(id.clone());
        }
    }
    if let Some(pmap) = prior_map {
        for (id, agg) in pmap {
            if agg.account_type == kind {
                all_ids.insert(id.clone());
            }
        }
    }

    let mut lines = Vec::new();
    let mut current_total = 0i64;
    let mut prior_total = 0i64;

    for id in all_ids {
        let curr_opt = current_map.get(&id);
        let prior_opt = prior_map.and_then(|pmap| pmap.get(&id));
        let curr_base = curr_opt.map_or(0, |a| a.base_minor);
        let prior_base_opt = prior_map.map(|_| prior_opt.map_or(0, |a| a.base_minor));
        let prior_base = prior_base_opt.unwrap_or(0);

        if curr_base == 0 && prior_base == 0 {
            continue;
        }

        current_total = checked_add_i64(current_total, curr_base, "P&L current section total")?;
        prior_total = checked_add_i64(prior_total, prior_base, "P&L prior section total")?;
        let delta_pct = prior_base_opt.and_then(|prev| compute_delta_pct(curr_base, prev));

        if let Some(curr) = curr_opt {
            let single = curr.single_native_meta();
            let (native_currency, native_symbol, native_exponent, native_minor) = match single {
                Some((ccy, sym, exp, amt)) => (Some(ccy), Some(sym), Some(exp), Some(amt)),
                None => (None, None, None, None),
            };
            lines.push(StatementLine {
                account_id: Some(id),
                group_prefix: path_group_prefix(&curr.path, 2),
                path: curr.path.clone(),
                native_currency,
                native_symbol,
                native_exponent,
                native_minor,
                base_minor: curr_base,
                prior_base_minor: prior_base_opt,
                delta_pct,
            });
        } else if let Some(prior_agg) = prior_opt {
            let single = prior_agg.single_native_meta();
            let (native_currency, native_symbol, native_exponent) = match single {
                Some((ccy, sym, exp, _)) => (Some(ccy), Some(sym), Some(exp)),
                None => (None, None, None),
            };
            let native_minor = native_currency.as_ref().map(|_| 0);
            lines.push(StatementLine {
                account_id: Some(id),
                group_prefix: path_group_prefix(&prior_agg.path, 2),
                path: prior_agg.path.clone(),
                native_currency,
                native_symbol,
                native_exponent,
                native_minor,
                base_minor: 0,
                prior_base_minor: prior_base_opt,
                delta_pct,
            });
        }
    }

    lines.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((lines, current_total, prior_total))
}

fn load_liquidity_accounts(
    conn: &Connection,
    postings: &[ReportPostingRow],
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    rates: &[FxRatePoint],
    missing_fx: &mut BTreeSet<String>,
) -> Result<Vec<AccountLiquidityItem>, FinncaError> {
    let mut native_balances: HashMap<&str, i64> = HashMap::new();
    for row in postings {
        if matches!(
            row.account_type,
            AccountType::Asset | AccountType::Liability
        ) {
            let bal = native_balances.entry(row.account_id.as_str()).or_insert(0);
            *bal = checked_add_i64(*bal, row.amount_minor, "liquidity account native balance")?;
        }
    }

    let mut stmt = conn
        .prepare(
            "SELECT
                 a.id,
                 a.path,
                 a.account_type,
                 c.code,
                 c.symbol,
                 c.exponent
             FROM accounts a
             JOIN currencies c ON c.code = a.currency_code
             WHERE a.is_archived = 0
               AND a.account_type IN ('Asset', 'Liability')
             ORDER BY a.path ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare liquidity accounts query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute liquidity accounts query", &err))?;

    let mut items = Vec::new();
    for row_res in rows {
        let (account_id, path, type_raw, native_currency, native_symbol, exp_i64) = row_res
            .map_err(|err| map_sqlite_error("failed to read liquidity account row", &err))?;
        let native_exponent = parse_exponent_i64(&native_currency, exp_i64)?;
        let account_type = account_type_from_str(&type_raw)?;
        let native_minor = native_balances
            .get(account_id.as_str())
            .copied()
            .unwrap_or(0);

        let base_equivalent_minor = resolve_fx_conversion(
            native_minor,
            &native_currency,
            native_exponent,
            &base_meta.code,
            base_meta.exponent,
            as_of_date,
            rates,
            &base_meta.code,
        );
        if native_minor != 0 && base_equivalent_minor.is_none() && native_currency != base_meta.code
        {
            missing_fx.insert(native_currency.clone());
        }

        items.push(AccountLiquidityItem {
            account_id,
            path,
            account_type,
            native_currency,
            native_symbol,
            native_exponent,
            native_minor,
            base_equivalent_minor,
        });
    }

    items.sort_by(|a, b| {
        let type_rank = |t: AccountType| match t {
            AccountType::Asset => 0u8,
            AccountType::Liability => 1u8,
            _ => 2u8,
        };
        let a_mag = a.base_equivalent_minor.unwrap_or(a.native_minor).abs();
        let b_mag = b.base_equivalent_minor.unwrap_or(b.native_minor).abs();
        type_rank(a.account_type)
            .cmp(&type_rank(b.account_type))
            .then_with(|| b_mag.cmp(&a_mag))
            .then_with(|| a.path.cmp(&b.path))
    });

    Ok(items)
}

fn build_breakdown_items(
    totals: BTreeMap<String, i64>,
    denominator: i64,
) -> Vec<PathBreakdownItem> {
    let mut items: Vec<PathBreakdownItem> = totals
        .into_iter()
        .filter(|(_, amount)| *amount > 0)
        .map(|(path_prefix, amount_minor)| PathBreakdownItem {
            path_prefix,
            amount_minor,
            share_pct: compute_share_pct(amount_minor, denominator),
        })
        .collect();
    items.sort_by(|a, b| {
        b.amount_minor
            .cmp(&a.amount_minor)
            .then_with(|| a.path_prefix.cmp(&b.path_prefix))
    });
    items
}

fn compute_share_pct(part_minor: i64, total_minor: i64) -> String {
    if total_minor <= 0 || part_minor <= 0 {
        return "0.0".to_string();
    }
    let Some(num) = Decimal::from(part_minor).checked_mul(Decimal::from(100)) else {
        return "0.0".to_string();
    };
    let Some(pct) = num.checked_div(Decimal::from(total_minor)) else {
        return "0.0".to_string();
    };
    let mut rounded = pct.round_dp_with_strategy(1, RoundingStrategy::MidpointAwayFromZero);
    rounded.rescale(1);
    rounded.to_string()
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

fn checked_add_i64(acc: i64, val: i64, context: &str) -> Result<i64, FinncaError> {
    acc.checked_add(val)
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: val.to_string(),
            reason: format!("{context} overflowed signed 64-bit minor units"),
        })
}

fn checked_sub_i64(lhs: i64, rhs: i64, context: &str) -> Result<i64, FinncaError> {
    lhs.checked_sub(rhs)
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: rhs.to_string(),
            reason: format!("{context} overflowed signed 64-bit minor units"),
        })
}

fn checked_neg_i64(val: i64, context: &str) -> Result<i64, FinncaError> {
    val.checked_neg().ok_or_else(|| FinncaError::InvalidAmount {
        input: val.to_string(),
        reason: format!("{context} negation overflowed signed 64-bit minor units"),
    })
}

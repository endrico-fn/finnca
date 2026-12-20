//! Double-entry financial statements, overview telemetry, time-series analytics, and trial balance.

mod analytics;
mod overview;
mod statements;

pub use analytics::*;
pub use overview::*;
pub use statements::*;

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{Datelike, Months, NaiveDate, TimeDelta, Utc};
use finnca_core::{
    AccountType, FinncaError, FxGraph, FxRatePreference, compute_delta_pct, path_group_prefix,
    validate_iso_date,
};
use rusqlite::{Connection, params};
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};

use statements::is_cash_asset_row;

use super::currencies::CurrencyExposureItem;
use super::{CurrencyMeta, account_type_from_str, map_sqlite_error, parse_exponent_i64};

pub(super) const MAX_DAILY_GAPFILL_DAYS: i64 = 366;
pub(super) const TOP_EXPENSE_PATHS_LIMIT: usize = 5;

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
    /// Period net movement per liquid cash/bank `Asset` account.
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
    /// Cash and cash equivalents balance at start of `[date_from, date_to]`.
    pub beginning_cash_minor: i64,
    /// Cash and cash equivalents balance at `date_to`.
    pub ending_cash_minor: i64,
    /// Net cash flow attributed to operating counterparties (Income, Expenses, Working Capital).
    pub operating_net_minor: i64,
    /// Net cash flow attributed to investing counterparties (Investments, Fixed/Property Assets).
    pub investing_net_minor: i64,
    /// Net cash flow attributed to financing counterparties (Loans, Mortgages, Equity).
    pub financing_net_minor: i64,
    /// Foreign exchange rate effect reconciling beginning + net cash change to ending cash.
    pub fx_effect_minor: i64,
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

/// Account-level row across monthly columns in [`MultiPeriodPnlReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MultiPeriodPnlRow {
    /// Optional account identifier (`None` for virtual `Trading:FX` realized line).
    pub account_id: Option<String>,
    /// Two-segment grouping prefix.
    pub group_prefix: String,
    /// Full colon-delimited account path.
    pub path: String,
    /// Monthly consolidated values aligned 1:1 with `MultiPeriodPnlReport.months`.
    pub monthly_minors: Vec<i64>,
    /// Sum across all included months.
    pub total_minor: i64,
}

/// Monthly multi-column Income Statement comparison report over `[date_from, date_to]`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MultiPeriodPnlReport {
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
    /// Chronological `"YYYY-MM"` bucket labels.
    pub months: Vec<String>,
    /// Revenue/income rows across `months`.
    pub income_rows: Vec<MultiPeriodPnlRow>,
    /// Expense rows across `months`.
    pub expense_rows: Vec<MultiPeriodPnlRow>,
    /// Total income per month aligned with `months`.
    pub monthly_income_totals: Vec<i64>,
    /// Total expenses per month aligned with `months`.
    pub monthly_expense_totals: Vec<i64>,
    /// Net income (`income - expense`) per month aligned with `months`.
    pub monthly_net_totals: Vec<i64>,
    /// Foreign currencies missing reachable FX rates.
    pub missing_fx_currencies: Vec<String>,
}

pub(super) struct ReportPostingRow {
    pub(super) entry_id: String,
    pub(super) entry_date: String,
    pub(super) account_id: String,
    pub(super) path: String,
    pub(super) account_type: AccountType,
    pub(super) currency_code: String,
    pub(super) symbol: String,
    pub(super) exponent: u8,
    pub(super) amount_minor: i64,
}

#[derive(Default)]
pub(super) struct AssetLiabilitySnapshot {
    pub(super) asset_lines: Vec<StatementLine>,
    pub(super) liability_lines: Vec<StatementLine>,
    pub(super) total_assets_minor: i64,
    pub(super) total_liabilities_minor: i64,
}

pub(super) fn is_non_cash_asset(path: &str) -> bool {
    let mut segments = path.split(':');
    let Some(root) = segments.next() else {
        return false;
    };
    if !root.eq_ignore_ascii_case("Assets") {
        return false;
    }
    segments.any(|seg| {
        matches!(
            seg.to_ascii_lowercase().as_str(),
            "receivable"
                | "accountsreceivable"
                | "ar"
                | "investments"
                | "investment"
                | "fixed"
                | "fixedassets"
                | "property"
                | "equipment"
                | "realestate"
                | "inventory"
                | "prepaid"
                | "loan"
                | "loans"
        )
    })
}

pub(super) struct AccountAggregation {
    pub(super) path: String,
    pub(super) account_type: AccountType,
    pub(super) native_by_ccy: BTreeMap<String, (String, u8, i64)>,
    pub(super) base_minor: i64,
}

impl AccountAggregation {
    pub(super) fn new(row: &ReportPostingRow) -> Self {
        Self {
            path: row.path.clone(),
            account_type: row.account_type,
            native_by_ccy: BTreeMap::new(),
            base_minor: 0,
        }
    }

    pub(super) fn record(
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

    pub(super) fn single_native_meta(&self) -> Option<(String, String, u8, i64)> {
        if self.native_by_ccy.len() != 1 {
            return None;
        }
        self.native_by_ccy
            .iter()
            .next()
            .map(|(ccy, (sym, exp, amt))| (ccy.clone(), sym.clone(), *exp, *amt))
    }

    pub(super) fn single_native_minor(&self) -> Option<i64> {
        self.single_native_meta().map(|(_, _, _, amt)| amt)
    }

    pub(super) fn into_statement_line(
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

pub(super) fn resolve_as_of_date(as_of_date: Option<&str>) -> Result<String, FinncaError> {
    match as_of_date.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            validate_iso_date(raw)?;
            Ok(raw.to_string())
        }
        None => Ok(Utc::now().format("%Y-%m-%d").to_string()),
    }
}

pub(super) fn validate_date_range(
    date_from: &str,
    date_to: &str,
) -> Result<(String, String), FinncaError> {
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

pub(super) fn parse_naive_date(iso: &str) -> Result<NaiveDate, FinncaError> {
    NaiveDate::parse_from_str(iso, "%Y-%m-%d").map_err(|err| FinncaError::StorageError {
        message: format!("invalid ISO date '{iso}': {err}"),
    })
}

pub(super) fn last_day_of_month(year: i32, month: u32) -> Result<NaiveDate, FinncaError> {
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

pub(super) fn compute_prior_period(
    from_str: &str,
    to_str: &str,
) -> Result<(String, String), FinncaError> {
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

pub(super) fn compute_period_months_decimal(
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
    Ok(Decimal::from(days.max(1)) / Decimal::new(304_375, 4))
}

pub(super) fn load_postings_in_range(
    conn: &Connection,
    date_from: Option<&str>,
    date_to: &str,
) -> Result<Vec<ReportPostingRow>, FinncaError> {
    load_postings_filtered(conn, date_from, date_to, None, None, false)
}

pub(super) fn load_postings_filtered(
    conn: &Connection,
    date_from: Option<&str>,
    date_to: &str,
    tag_name: Option<&str>,
    currency_code: Option<&str>,
    filter_currency_by_entry: bool,
) -> Result<Vec<ReportPostingRow>, FinncaError> {
    let norm_tag = tag_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let norm_ccy = currency_code
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);
    let ccy_clause = if filter_currency_by_entry {
        "AND (?4 IS NULL OR EXISTS (SELECT 1 FROM postings fp WHERE fp.entry_id = je.id AND fp.currency_code = ?4))"
    } else {
        "AND (?4 IS NULL OR p.currency_code = ?4)"
    };
    let sql = format!(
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
           AND (?3 IS NULL OR EXISTS (
               SELECT 1 FROM entry_tags et
               JOIN tags tg ON tg.id = et.tag_id
               WHERE et.entry_id = je.id
                 AND LOWER(TRIM(tg.name)) = ?3
           ))
           {ccy_clause}
         ORDER BY je.entry_date ASC, p.entry_id ASC, p.sort_order ASC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| map_sqlite_error("failed to prepare report postings query", &err))?;

    let rows = stmt
        .query_map(params![date_from, date_to, norm_tag, norm_ccy], |row| {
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

pub(super) fn convert_posting_to_base(
    row: &ReportPostingRow,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    pref: FxRatePreference,
    missing_fx: &mut BTreeSet<String>,
) -> Result<Option<i64>, FinncaError> {
    convert_amount_or_track(
        row.amount_minor,
        &row.currency_code,
        row.exponent,
        base_meta,
        &row.entry_date,
        graph,
        pref,
        missing_fx,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn convert_amount_or_track(
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    base_meta: &CurrencyMeta,
    valuation_date: &str,
    graph: &FxGraph,
    pref: FxRatePreference,
    missing_fx: &mut BTreeSet<String>,
) -> Result<Option<i64>, FinncaError> {
    if let Some(converted) = graph.resolve_conversion(
        amount_minor,
        from_ccy,
        from_exp,
        &base_meta.code,
        base_meta.exponent,
        valuation_date,
        &base_meta.code,
        pref,
    ) {
        return Ok(Some(converted));
    }

    if graph
        .resolve_rate_decimal(
            from_ccy,
            &base_meta.code,
            valuation_date,
            &base_meta.code,
            pref,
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

pub(super) fn compute_liquid_cash_as_of<'a, I>(
    postings: I,
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<i64, FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    let mut by_account: BTreeMap<String, (String, u8, i64)> = BTreeMap::new();
    for row in postings {
        if !is_cash_asset_row(row) {
            continue;
        }
        let entry = by_account
            .entry(row.account_id.clone())
            .or_insert_with(|| (row.currency_code.clone(), row.exponent, 0));
        entry.2 = checked_add_i64(entry.2, row.amount_minor, "liquid cash native balance")?;
    }

    let mut total_minor = 0i64;
    for (ccy, exp, raw_minor) in by_account.into_values() {
        if raw_minor == 0 {
            continue;
        }
        let Some(base_minor) = convert_amount_or_track(
            raw_minor,
            &ccy,
            exp,
            base_meta,
            as_of_date,
            graph,
            FxRatePreference::Closing,
            missing_fx,
        )?
        else {
            continue;
        };
        total_minor = checked_add_i64(total_minor, base_minor, "total liquid cash")?;
    }
    Ok(total_minor)
}

pub(super) fn compute_asset_liability_snapshot<'a, I>(
    postings: I,
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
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
            graph,
            FxRatePreference::Closing,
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

pub(super) fn sum_income_expense_range<'a, I>(
    postings: I,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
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
                let Some(converted) = convert_posting_to_base(
                    row,
                    base_meta,
                    graph,
                    FxRatePreference::Average,
                    missing_fx,
                )?
                else {
                    continue;
                };
                let rev = checked_neg_i64(converted, "period income")?;
                total_inflow = checked_add_i64(total_inflow, rev, "period total inflow")?;
            }
            AccountType::Expense => {
                let Some(converted) = convert_posting_to_base(
                    row,
                    base_meta,
                    graph,
                    FxRatePreference::Average,
                    missing_fx,
                )?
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

pub(super) fn aggregate_pnl_accounts<'a, I>(
    postings: I,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<(BTreeMap<String, AccountAggregation>, i64), FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    let mut by_account: BTreeMap<String, AccountAggregation> = BTreeMap::new();
    let mut realized_fx_pnl = 0i64;
    for row in postings {
        if row.account_type == AccountType::Trading {
            if let Some(converted) =
                convert_posting_to_base(row, base_meta, graph, FxRatePreference::Spot, missing_fx)?
            {
                let net_fx = checked_neg_i64(converted, "realized FX P&L")?;
                realized_fx_pnl = checked_add_i64(realized_fx_pnl, net_fx, "realized FX sum")?;
            }
            continue;
        }
        let is_income = match row.account_type {
            AccountType::Income => true,
            AccountType::Expense => false,
            _ => continue,
        };
        let Some(converted) =
            convert_posting_to_base(row, base_meta, graph, FxRatePreference::Average, missing_fx)?
        else {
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
    Ok((by_account, realized_fx_pnl))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn append_realized_fx_pnl_lines(
    current_fx_pnl: i64,
    prior_fx_pnl: Option<i64>,
    income_lines: &mut Vec<StatementLine>,
    expense_lines: &mut Vec<StatementLine>,
    total_income_minor: &mut i64,
    total_expense_minor: &mut i64,
    prior_income_total: &mut i64,
    prior_expense_total: &mut i64,
) -> Result<(), FinncaError> {
    let prior_gain = prior_fx_pnl.map(|v| v.max(0));
    let prior_loss = prior_fx_pnl.map(|v| (-v).max(0));
    let curr_gain = current_fx_pnl.max(0);
    let curr_loss = (-current_fx_pnl).max(0);

    if curr_gain > 0 || prior_gain.is_some_and(|p| p > 0) {
        *total_income_minor =
            checked_add_i64(*total_income_minor, curr_gain, "realized FX gain income")?;
        if let Some(pg) = prior_gain {
            *prior_income_total =
                checked_add_i64(*prior_income_total, pg, "prior realized FX gain")?;
        }
        income_lines.push(StatementLine {
            account_id: None,
            group_prefix: "Trading:FX".to_string(),
            path: "Trading:FX:Realized-Gain".to_string(),
            native_currency: None,
            native_symbol: None,
            native_exponent: None,
            native_minor: None,
            base_minor: curr_gain,
            prior_base_minor: prior_gain,
            delta_pct: prior_gain.and_then(|p| compute_delta_pct(curr_gain, p)),
        });
    }

    if curr_loss > 0 || prior_loss.is_some_and(|p| p > 0) {
        *total_expense_minor =
            checked_add_i64(*total_expense_minor, curr_loss, "realized FX loss expense")?;
        if let Some(pl) = prior_loss {
            *prior_expense_total =
                checked_add_i64(*prior_expense_total, pl, "prior realized FX loss")?;
        }
        expense_lines.push(StatementLine {
            account_id: None,
            group_prefix: "Trading:FX".to_string(),
            path: "Trading:FX:Realized-Loss".to_string(),
            native_currency: None,
            native_symbol: None,
            native_exponent: None,
            native_minor: None,
            base_minor: curr_loss,
            prior_base_minor: prior_loss,
            delta_pct: prior_loss.and_then(|p| compute_delta_pct(curr_loss, p)),
        });
    }

    Ok(())
}

pub(super) fn build_pnl_statement_lines(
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

pub(super) fn load_liquidity_accounts(
    conn: &Connection,
    postings: &[ReportPostingRow],
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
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

        let base_equivalent_minor = graph.resolve_conversion(
            native_minor,
            &native_currency,
            native_exponent,
            &base_meta.code,
            base_meta.exponent,
            as_of_date,
            &base_meta.code,
            FxRatePreference::Closing,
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
        let a_mag = a
            .base_equivalent_minor
            .unwrap_or(a.native_minor)
            .unsigned_abs();
        let b_mag = b
            .base_equivalent_minor
            .unwrap_or(b.native_minor)
            .unsigned_abs();
        type_rank(a.account_type)
            .cmp(&type_rank(b.account_type))
            .then_with(|| b_mag.cmp(&a_mag))
            .then_with(|| a.path.cmp(&b.path))
    });

    Ok(items)
}

pub(super) fn build_breakdown_items(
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

pub(super) fn compute_share_pct(part_minor: i64, total_minor: i64) -> String {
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

pub(super) fn checked_add_i64(acc: i64, val: i64, context: &str) -> Result<i64, FinncaError> {
    acc.checked_add(val)
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: val.to_string(),
            reason: format!("{context} overflowed signed 64-bit minor units"),
        })
}

pub(super) fn checked_sub_i64(lhs: i64, rhs: i64, context: &str) -> Result<i64, FinncaError> {
    lhs.checked_sub(rhs)
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: rhs.to_string(),
            reason: format!("{context} overflowed signed 64-bit minor units"),
        })
}

pub(super) fn checked_neg_i64(val: i64, context: &str) -> Result<i64, FinncaError> {
    val.checked_neg().ok_or_else(|| FinncaError::InvalidAmount {
        input: val.to_string(),
        reason: format!("{context} negation overflowed signed 64-bit minor units"),
    })
}

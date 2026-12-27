//! Public report DTOs and financial statement response contracts.

use finnca_core::AccountType;
use serde::{Deserialize, Serialize};

use super::super::currencies::CurrencyExposureItem;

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

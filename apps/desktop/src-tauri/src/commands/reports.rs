//! Financial statements, overview KPIs, time-series analytics, and trial balance IPC handlers.

use finnca_core::FinncaError;
use finnca_vault::{
    BalanceSheetReport, CashFlowStatementReport, CashflowSeries, IncomeStatementReport,
    MultiPeriodPnlReport, NetWorthSeries, OverviewMetrics, TimeRange, TrialBalanceReport,
    VisualAnalyticsReport,
};
use tauri::State;

use crate::state::AppState;

/// Computes executive overview metrics as of `as_of_date` (defaults to today's local date).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_overview_metrics(
    state: State<'_, AppState>,
    as_of_date: Option<String>,
) -> Result<OverviewMetrics, FinncaError> {
    state
        .run_vault(move |manager| manager.get_overview_metrics(as_of_date.as_deref()))
        .await
}

/// Computes executive overview metrics scoped to `range` as of `as_of_date` (defaults to today's local date).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_overview_metrics_for_range(
    state: State<'_, AppState>,
    range: TimeRange,
    as_of_date: Option<String>,
) -> Result<OverviewMetrics, FinncaError> {
    state
        .run_vault(move |manager| {
            manager.get_overview_metrics_for_range(range, as_of_date.as_deref())
        })
        .await
}

/// Computes chronological net worth series for `range` ending at `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_net_worth_series(
    state: State<'_, AppState>,
    range: TimeRange,
    as_of_date: Option<String>,
) -> Result<NetWorthSeries, FinncaError> {
    state
        .run_vault(move |manager| manager.get_net_worth_series(range, as_of_date.as_deref()))
        .await
}

/// Computes periodic inflow/outflow cashflow buckets for `range` ending at `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_cashflow_series(
    state: State<'_, AppState>,
    range: TimeRange,
    as_of_date: Option<String>,
) -> Result<CashflowSeries, FinncaError> {
    state
        .run_vault(move |manager| manager.get_cashflow_series(range, as_of_date.as_deref()))
        .await
}

/// Computes the Income Statement (Profit & Loss) over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_income_statement(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
    compare_prior: bool,
) -> Result<IncomeStatementReport, FinncaError> {
    state
        .run_vault(move |manager| manager.get_income_statement(&date_from, &date_to, compare_prior))
        .await
}

/// Computes the Income Statement over `[date_from, date_to]` optionally filtered by tag name and currency code.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_income_statement_filtered(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
    compare_prior: bool,
    tag_name: Option<String>,
    currency_code: Option<String>,
) -> Result<IncomeStatementReport, FinncaError> {
    state
        .run_vault(move |manager| {
            manager.get_income_statement_filtered(
                &date_from,
                &date_to,
                compare_prior,
                tag_name.as_deref(),
                currency_code.as_deref(),
            )
        })
        .await
}

/// Computes the multi-currency Balance Sheet as of `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_balance_sheet(
    state: State<'_, AppState>,
    as_of_date: String,
) -> Result<BalanceSheetReport, FinncaError> {
    state
        .run_vault(move |manager| manager.get_balance_sheet(&as_of_date))
        .await
}

/// Computes the direct Cash Flow Statement over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_cash_flow_statement(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
) -> Result<CashFlowStatementReport, FinncaError> {
    state
        .run_vault(move |manager| manager.get_cash_flow_statement(&date_from, &date_to))
        .await
}

/// Computes the direct Cash Flow Statement over `[date_from, date_to]` optionally filtered by tag and currency.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_cash_flow_statement_filtered(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
    tag_name: Option<String>,
    currency_code: Option<String>,
) -> Result<CashFlowStatementReport, FinncaError> {
    state
        .run_vault(move |manager| {
            manager.get_cash_flow_statement_filtered(
                &date_from,
                &date_to,
                tag_name.as_deref(),
                currency_code.as_deref(),
            )
        })
        .await
}

/// Computes the native per-currency Trial Balance as of `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date or storage errors.
#[tauri::command]
pub async fn get_trial_balance(
    state: State<'_, AppState>,
    as_of_date: String,
) -> Result<TrialBalanceReport, FinncaError> {
    state
        .run_vault(move |manager| manager.get_trial_balance(&as_of_date))
        .await
}

/// Computes visual spending analytics, burn rate, runway, and FX exposure over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_visual_analytics(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
) -> Result<VisualAnalyticsReport, FinncaError> {
    state
        .run_vault(move |manager| manager.get_visual_analytics(&date_from, &date_to))
        .await
}

/// Computes visual spending analytics over `[date_from, date_to]` optionally filtered by tag and currency.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, FX, or storage errors.
#[tauri::command]
pub async fn get_visual_analytics_filtered(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
    tag_name: Option<String>,
    currency_code: Option<String>,
) -> Result<VisualAnalyticsReport, FinncaError> {
    state
        .run_vault(move |manager| {
            manager.get_visual_analytics_filtered(
                &date_from,
                &date_to,
                tag_name.as_deref(),
                currency_code.as_deref(),
            )
        })
        .await
}

/// Computes a multi-month horizontal Profit & Loss matrix over `[date_from, date_to]`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates date, span, FX, or storage errors.
#[tauri::command]
pub async fn get_multi_period_income_statement(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
    tag_name: Option<String>,
    currency_code: Option<String>,
) -> Result<MultiPeriodPnlReport, FinncaError> {
    state
        .run_vault(move |manager| {
            manager.get_multi_period_income_statement(
                &date_from,
                &date_to,
                tag_name.as_deref(),
                currency_code.as_deref(),
            )
        })
        .await
}

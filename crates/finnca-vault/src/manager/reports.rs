//! Financial statements, dashboards, and analytics.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Computes executive overview KPI metrics for the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_overview_metrics`].
    pub fn get_overview_metrics(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<OverviewMetrics, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_overview_metrics(conn, as_of_date)
    }

    /// Computes executive overview KPI metrics scoped to `range` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_overview_metrics_for_range`].
    pub fn get_overview_metrics_for_range(
        &self,
        range: TimeRange,
        as_of_date: Option<&str>,
    ) -> Result<OverviewMetrics, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_overview_metrics_for_range(conn, range, as_of_date)
    }

    /// Computes chronological net worth series for `range` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_net_worth_series`].
    pub fn get_net_worth_series(
        &self,
        range: TimeRange,
        as_of_date: Option<&str>,
    ) -> Result<NetWorthSeries, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_net_worth_series(conn, range, as_of_date)
    }

    /// Computes chronological cashflow inflow/outflow buckets for `range` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_cashflow_series`].
    pub fn get_cashflow_series(
        &self,
        range: TimeRange,
        as_of_date: Option<&str>,
    ) -> Result<CashflowSeries, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_cashflow_series(conn, range, as_of_date)
    }

    /// Computes the Profit & Loss / Income Statement over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_income_statement`].
    pub fn get_income_statement(
        &self,
        date_from: &str,
        date_to: &str,
        compare_prior: bool,
    ) -> Result<IncomeStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_income_statement(conn, date_from, date_to, compare_prior)
    }

    /// Computes the Profit & Loss / Income Statement over `[date_from, date_to]` optionally filtered by tag and currency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_income_statement_filtered`].
    pub fn get_income_statement_filtered(
        &self,
        date_from: &str,
        date_to: &str,
        compare_prior: bool,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<IncomeStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_income_statement_filtered(
            conn,
            date_from,
            date_to,
            compare_prior,
            tag_name,
            currency_code,
        )
    }

    /// Computes the Balance Sheet as of `as_of_date` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_balance_sheet`].
    pub fn get_balance_sheet(&self, as_of_date: &str) -> Result<BalanceSheetReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_balance_sheet(conn, as_of_date)
    }

    /// Computes the Direct Cash Flow Statement over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_cash_flow_statement`].
    pub fn get_cash_flow_statement(
        &self,
        date_from: &str,
        date_to: &str,
    ) -> Result<CashFlowStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_cash_flow_statement(conn, date_from, date_to)
    }

    /// Computes the Direct Cash Flow Statement over `[date_from, date_to]` optionally filtered by tag and currency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_cash_flow_statement_filtered`].
    pub fn get_cash_flow_statement_filtered(
        &self,
        date_from: &str,
        date_to: &str,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<CashFlowStatementReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_cash_flow_statement_filtered(
            conn,
            date_from,
            date_to,
            tag_name,
            currency_code,
        )
    }

    /// Computes the native per-currency Trial Balance as of `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_trial_balance`].
    pub fn get_trial_balance(&self, as_of_date: &str) -> Result<TrialBalanceReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_trial_balance(conn, as_of_date)
    }

    /// Computes visual spending analytics, burn rate, runway, and FX exposure over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_visual_analytics`].
    pub fn get_visual_analytics(
        &self,
        date_from: &str,
        date_to: &str,
    ) -> Result<VisualAnalyticsReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_visual_analytics(conn, date_from, date_to)
    }

    /// Computes visual spending analytics over `[date_from, date_to]` optionally filtered by tag and currency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_visual_analytics_filtered`].
    pub fn get_visual_analytics_filtered(
        &self,
        date_from: &str,
        date_to: &str,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<VisualAnalyticsReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_visual_analytics_filtered(
            conn,
            date_from,
            date_to,
            tag_name,
            currency_code,
        )
    }

    /// Computes a multi-month horizontal Profit & Loss matrix over `[date_from, date_to]`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reports::get_multi_period_income_statement`].
    pub fn get_multi_period_income_statement(
        &self,
        date_from: &str,
        date_to: &str,
        tag_name: Option<&str>,
        currency_code: Option<&str>,
    ) -> Result<MultiPeriodPnlReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reports::get_multi_period_income_statement(
            conn,
            date_from,
            date_to,
            tag_name,
            currency_code,
        )
    }
}

//! Budgets and recurring scheduled entries.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Lists all budgets with utilization, rollover carry, and threshold status as of `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::list_budgets`].
    pub fn list_budgets(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<Vec<BudgetProgressItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::planning::list_budgets(conn, as_of_date)
    }

    /// Creates or updates a prefix-based budget in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::upsert_budget`].
    pub fn upsert_budget(
        &mut self,
        input: UpsertBudgetInput,
    ) -> Result<BudgetProgressItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::upsert_budget(conn, input)
    }

    /// Deletes a budget from the active vault by `budget_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::delete_budget`].
    pub fn delete_budget(&mut self, budget_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::delete_budget(conn, budget_id)
    }

    /// Lists all scheduled recurring entries with due telemetry relative to `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::list_scheduled`].
    pub fn list_scheduled(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<Vec<ScheduledEntryItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::planning::list_scheduled(conn, as_of_date)
    }

    /// Creates or updates a scheduled recurring entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::upsert_scheduled`].
    pub fn upsert_scheduled(
        &mut self,
        input: UpsertScheduledInput,
    ) -> Result<ScheduledEntryItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::upsert_scheduled(conn, input)
    }

    /// Deletes a scheduled recurring entry from the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::delete_scheduled`].
    pub fn delete_scheduled(&mut self, scheduled_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::delete_scheduled(conn, scheduled_id)
    }

    /// Atomically posts a scheduled entry and advances its `next_due_date` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::post_scheduled_now`].
    pub fn post_scheduled_now(
        &mut self,
        scheduled_id: &str,
        post_date: Option<&str>,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::post_scheduled_now(conn, scheduled_id, post_date)
    }

    /// Skips the current occurrence of a scheduled entry by advancing its `next_due_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::skip_scheduled`].
    pub fn skip_scheduled(
        &mut self,
        scheduled_id: &str,
    ) -> Result<ScheduledEntryItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::skip_scheduled(conn, scheduled_id)
    }

    /// Executes active due `auto_post` scheduled entries up to `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::run_auto_post_due_scheduled`].
    pub fn run_auto_post_due_scheduled(
        &mut self,
        as_of_date: Option<&str>,
    ) -> Result<Vec<LedgerEntryDetail>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::planning::run_auto_post_due_scheduled(conn, as_of_date)
    }

    /// Counts active scheduled entries due on or before `as_of_date` (defaults to today UTC).
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::planning::count_due_scheduled`].
    pub fn count_due_scheduled(&self, as_of_date: Option<&str>) -> Result<u32, FinncaError> {
        let conn = self.active_connection()?.conn();
        let resolved = as_of_date
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(|| Utc::now().format("%Y-%m-%d").to_string(), str::to_string);
        repositories::planning::count_due_scheduled(conn, &resolved)
    }
}

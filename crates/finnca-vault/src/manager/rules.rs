//! Automation rule management.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Lists all automation rules ordered highest priority first.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::rules::list_rules`].
    pub fn list_rules(&self) -> Result<Vec<AutomationRuleItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::rules::list_rules(conn)
    }

    /// Creates or updates a payee/description automation rule in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::rules::upsert_rule`].
    pub fn upsert_rule(
        &mut self,
        input: &UpsertRuleInput,
    ) -> Result<AutomationRuleItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::rules::upsert_rule(conn, input)
    }

    /// Deletes an automation rule from the active vault by `rule_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::rules::delete_rule`].
    pub fn delete_rule(&mut self, rule_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::rules::delete_rule(conn, rule_id)
    }
}

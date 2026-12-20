//! Statement reconciliation sessions and undo.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Loads the statement reconciliation session for a single-currency account.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::get_reconciliation_session`].
    pub fn get_reconciliation_session(
        &self,
        account_id: &str,
    ) -> Result<ReconciliationSession, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reconciliation::get_reconciliation_session(conn, account_id)
    }

    /// Atomically verifies statement balance parity and locks selected postings as `Reconciled`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::complete_reconciliation`].
    pub fn complete_reconciliation(
        &mut self,
        input: CompleteReconciliationInput,
    ) -> Result<ReconciliationRecord, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::reconciliation::complete_reconciliation(conn, input)
    }

    /// Lists historical statement reconciliation records for `account_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::list_reconciliations`].
    pub fn list_reconciliations(
        &self,
        account_id: &str,
    ) -> Result<Vec<ReconciliationRecord>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::reconciliation::list_reconciliations(conn, account_id)
    }

    /// Unlocks postings from a completed reconciliation session in `FlexiblePersonal` mode.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::reconciliation::undo_reconciliation`].
    pub fn undo_reconciliation(&mut self, reconciliation_id: &str) -> Result<u32, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::reconciliation::undo_reconciliation(conn, reconciliation_id)
    }
}

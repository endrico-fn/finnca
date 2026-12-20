//! Account tree queries, register views, and integrity audits.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Runs `SQLCipher` HMAC, `SQLite` B-tree, and double-entry trial-balance verification on the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on query failure.
    pub fn audit_integrity(&self) -> Result<IntegrityReport, FinncaError> {
        let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
        active.conn.verify_integrity()
    }

    /// Lists accounts in the active vault matching `filter`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::list_accounts`].
    pub fn list_accounts(
        &self,
        filter: &AccountFilter,
    ) -> Result<Vec<AccountListItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::accounts::list_accounts(conn, filter)
    }

    /// Fetches account summary metadata, balances, and recent postings for `account_id`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::get_account_detail`].
    pub fn get_account_detail(
        &self,
        account_id: &str,
        recent_limit: u32,
    ) -> Result<AccountDetail, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::accounts::get_account_detail(conn, account_id, recent_limit)
    }

    /// Fetches a checkbook-style register for `account_id` with exact chronological per-currency
    /// running balances, reconciliation summaries, and inline split details.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from
    /// [`repositories::account_register::get_account_register`].
    pub fn get_account_register(
        &self,
        account_id: &str,
        filter: &AccountRegisterFilter,
    ) -> Result<AccountRegisterResponse, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::account_register::get_account_register(conn, account_id, filter)
    }

    /// Creates a new account in the active vault, optionally posting an opening balance entry.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::create_account`].
    pub fn create_account(
        &mut self,
        input: CreateAccountInput,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::create_account(conn, input)
    }

    /// Renames or updates an existing non-system account in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::update_account`].
    pub fn update_account(
        &mut self,
        input: UpdateAccountInput,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::update_account(conn, input)
    }

    /// Archives or unarchives a non-system account in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::archive_account`].
    pub fn archive_account(
        &mut self,
        account_id: &str,
        archived: bool,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::archive_account(conn, account_id, archived)
    }

    /// Archives or unarchives a non-system account with optional cascading to descendant subaccounts.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::archive_account_with_options`].
    pub fn archive_account_with_options(
        &mut self,
        account_id: &str,
        archived: bool,
        cascade_children: bool,
    ) -> Result<AccountListItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::archive_account_with_options(
            conn,
            account_id,
            archived,
            cascade_children,
        )
    }

    /// Permanently deletes an unused non-system account in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::accounts::delete_account`].
    pub fn delete_account(&mut self, account_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::accounts::delete_account(conn, account_id)
    }
}

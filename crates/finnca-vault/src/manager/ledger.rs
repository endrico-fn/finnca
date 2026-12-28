//! Journal entries, tags, payees, audit logs, and telemetry.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Queries paginated ledger journal entry rows matching `filter`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::query_entries`].
    pub fn query_entries(
        &self,
        filter: &LedgerQueryFilter,
    ) -> Result<LedgerQueryPage, FinncaError> {
        let active = self.active_connection()?;
        let books_balanced = active.cached_books_balanced()?;
        repositories::ledger::query_entries_with_balance(
            active.conn(),
            filter,
            Some(books_balanced),
        )
    }

    /// Fetches full details for a single journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::get_entry`].
    pub fn get_entry(&self, entry_id: &str) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::ledger::get_entry(conn, entry_id)
    }

    /// Atomically creates a two-account quick journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::create_quick_entry`].
    pub fn create_quick_entry(
        &mut self,
        input: CreateQuickEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::create_quick_entry(conn, input)
    }

    /// Atomically creates a multi-line split journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::create_split_entry`].
    pub fn create_split_entry(
        &mut self,
        input: CreateSplitEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::create_split_entry(conn, input)
    }

    /// Atomically updates an editable journal entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::update_entry`].
    pub fn update_entry(
        &mut self,
        input: UpdateEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::update_entry(conn, input)
    }

    /// Creates a linked storno reversal for a posted entry in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::reverse_entry`].
    pub fn reverse_entry(
        &mut self,
        input: ReverseEntryInput,
    ) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::reverse_entry(conn, input)
    }

    /// Transitions a balanced `Draft` journal entry to `Posted` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::post_draft_entry`].
    pub fn post_draft_entry(&mut self, entry_id: &str) -> Result<LedgerEntryDetail, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::post_draft_entry(conn, entry_id)
    }

    /// Toggles postings between `Uncleared` and `Cleared` in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::update_posting_reconcile_state`].
    pub fn update_posting_reconcile_state(
        &mut self,
        posting_ids: &[String],
        target_state: ReconcileState,
    ) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::update_posting_reconcile_state(conn, posting_ids, target_state)
    }

    /// Deletes an editable journal entry in the active vault and returns affected `account_id`s.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::ledger::delete_entry`].
    pub fn delete_entry(&mut self, entry_id: &str) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::delete_entry(conn, entry_id)
    }

    /// Lists all tags stored in the active vault ordered by name.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::tags::list_tags`].
    pub fn list_tags(&self) -> Result<Vec<TagItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::tags::list_tags(conn)
    }

    /// Renames a tag and optionally updates its color token in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on duplicate or missing tags.
    pub fn update_tag(
        &mut self,
        tag_id: &str,
        name: &str,
        color_token: Option<&str>,
    ) -> Result<TagItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::tags::update_tag(conn, tag_id, name, color_token)
    }

    /// Merges `source_tag_id` into `target_tag_id`, preserving entry links and updating automation rules.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on invalid IDs or storage errors.
    pub fn merge_tags(
        &mut self,
        source_tag_id: &str,
        target_tag_id: &str,
    ) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::tags::merge_tags(conn, source_tag_id, target_tag_id)
    }

    /// Deletes a tag from the active vault, clearing entry links and automation rule references.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if missing or DB fails.
    pub fn delete_tag(&mut self, tag_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::tags::delete_tag(conn, tag_id)
    }

    /// Lists distinct payees matching `search` ranked by frequency and recency.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::ledger::list_payees`] errors.
    pub fn list_payees(
        &self,
        search: Option<&str>,
        limit: Option<u32>,
    ) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::ledger::list_payees(conn, search, limit)
    }

    /// Atomically posts multiple `Draft` entries in the active vault and returns impacted account IDs.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::ledger::bulk_post_drafts`] errors.
    pub fn bulk_post_drafts(&mut self, entry_ids: &[String]) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::bulk_post_drafts(conn, entry_ids)
    }

    /// Atomically adds or replaces tags across multiple journal entries and returns impacted account IDs.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::ledger::bulk_tag_entries`] errors.
    pub fn bulk_tag_entries(
        &mut self,
        entry_ids: &[String],
        tag_names: &[String],
        replace_existing: bool,
    ) -> Result<Vec<String>, FinncaError> {
        let conn = self.active_connection_mut()?.conn_mut();
        repositories::ledger::bulk_tag_entries(conn, entry_ids, tag_names, replace_existing)
    }

    /// Lists newest-first audit trail entries from the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::audit::list_audit_logs`] errors.
    pub fn list_audit_logs(
        &self,
        limit: Option<u32>,
        offset: Option<u32>,
    ) -> Result<AuditLogPage, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::audit::list_audit_logs(conn, limit, offset)
    }

    /// Computes compact status telemetry (balance parity, counts, due scheduled items) for the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates [`repositories::get_vault_telemetry`] errors.
    pub fn get_vault_telemetry(&self) -> Result<VaultTelemetry, FinncaError> {
        let active = self.active_connection()?;
        let cached_balance = active.cached_books_balanced_with_drift()?;
        repositories::get_vault_telemetry_with_balance(active.conn(), Some(cached_balance))
    }
}

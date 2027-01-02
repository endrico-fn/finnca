//! Per-vault settings read and update.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Loads [`VaultSettings`] for the active unlocked vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on read errors.
    pub fn get_settings(&self) -> Result<VaultSettings, FinncaError> {
        let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
        load_settings(active.conn.conn())
    }

    /// Validates and updates [`VaultSettings`] on the active unlocked vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked,
    /// [`FinncaError::CurrencyNotFound`] if `base_currency` is missing from `currencies`, or
    /// [`FinncaError::StorageError`] if validation or persistence fails.
    pub fn update_settings(
        &mut self,
        settings: VaultSettings,
    ) -> Result<VaultSettings, FinncaError> {
        let active = self.active_vault.as_mut().ok_or(FinncaError::VaultLocked)?;
        let normalized = validate_and_normalize(settings)?;

        let tx = active
            .conn
            .conn_mut()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to start settings update transaction: {err}"),
            })?;

        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM currencies WHERE code = ?1)",
                params![&normalized.base_currency],
                |row| row.get(0),
            )
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to validate base currency in vault: {err}"),
            })?;

        if !exists {
            return Err(FinncaError::CurrencyNotFound {
                code: normalized.base_currency,
            });
        }

        // Ensure the chosen base currency remains active in catalog queries.
        tx.execute(
            "UPDATE currencies SET is_active = 1 WHERE code = ?1 AND is_active = 0",
            params![&normalized.base_currency],
        )
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to activate base currency in vault: {err}"),
        })?;

        save_settings(&tx, &normalized)?;
        repositories::audit::record_audit_log(
            &tx,
            "settings.update",
            "settings",
            "vault",
            &format!(
                "Updated settings (base {}, {:?})",
                normalized.base_currency, normalized.accounting_policy
            ),
        )?;
        tx.commit().map_err(|err| FinncaError::StorageError {
            message: format!("failed to commit settings update transaction: {err}"),
        })?;
        Ok(normalized)
    }
}

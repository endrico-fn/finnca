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
        let active = self.active_vault.as_ref().ok_or(FinncaError::VaultLocked)?;
        let normalized = validate_and_normalize(settings)?;

        let exists: bool = active
            .conn
            .conn()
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

        save_settings(active.conn.conn(), &normalized)?;
        repositories::audit::record_audit_log(
            active.conn.conn(),
            "settings.update",
            "settings",
            "vault",
            &format!(
                "Updated settings (base {}, {:?})",
                normalized.base_currency, normalized.accounting_policy
            ),
        )?;
        Ok(normalized)
    }
}

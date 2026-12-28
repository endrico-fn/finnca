//! Currency catalog administration and FX rate records.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Lists available currencies.
    ///
    /// When unlocked, queries the vault's `currencies` table ordered by `code`.
    /// When locked (such as during initial registration), returns [`iso4217_catalog()`].
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if querying the unlocked `currencies` table fails.
    pub fn list_currencies(&self) -> Result<Vec<CurrencyDef>, FinncaError> {
        let Some(active) = self.active_vault.as_ref() else {
            return Ok(iso4217_catalog());
        };

        let mut stmt = active
            .conn
            .conn()
            .prepare(
                "SELECT code, name, symbol, exponent, is_custom
                 FROM currencies
                 WHERE is_active = 1
                 ORDER BY code ASC",
            )
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to prepare currency query: {err}"),
            })?;

        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            })
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to execute currency query: {err}"),
            })?;

        let mut currencies = Vec::new();
        for row_res in rows {
            let (code, name, symbol, exponent_i64, is_custom_i64) =
                row_res.map_err(|err| FinncaError::StorageError {
                    message: format!("failed to read currency row: {err}"),
                })?;
            let exponent = u8::try_from(exponent_i64).map_err(|err| FinncaError::StorageError {
                message: format!(
                    "currency '{code}' has out-of-range exponent {exponent_i64}: {err}"
                ),
            })?;
            currencies.push(CurrencyDef {
                code,
                name,
                symbol,
                exponent,
                is_custom: is_custom_i64 != 0,
            });
        }

        Ok(currencies)
    }

    /// Lists all currencies in the active vault (active and inactive) ordered by code.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::list_all_currencies`].
    pub fn list_all_currencies(&self) -> Result<Vec<VaultCurrencyItem>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::list_all_currencies(conn)
    }

    /// Activates or deactivates a currency in the active vault catalog.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::set_currency_active`].
    pub fn set_currency_active(
        &mut self,
        code: &str,
        active: bool,
    ) -> Result<VaultCurrencyItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::set_currency_active(conn, code, active)
    }

    /// Adds a new custom currency to the active vault catalog.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::add_custom_currency`].
    pub fn add_custom_currency(
        &mut self,
        input: &AddCustomCurrencyInput,
    ) -> Result<VaultCurrencyItem, FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::add_custom_currency(conn, input)
    }

    /// Records a manual foreign-exchange rate snapshot in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::record_fx_rate`].
    pub fn record_fx_rate(
        &mut self,
        input: &RecordFxRateInput,
    ) -> Result<FxRateRecord, FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::record_fx_rate(conn, input)
    }

    /// Lists non-draft FX rate snapshots matching `filter`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::list_fx_rates`].
    pub fn list_fx_rates(&self, filter: &FxRateFilter) -> Result<Vec<FxRateRecord>, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::list_fx_rates(conn, filter)
    }

    /// Deletes an unreferenced manual FX rate from the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::delete_fx_rate`].
    pub fn delete_fx_rate(&mut self, rate_id: &str) -> Result<(), FinncaError> {
        let conn = self.active_connection_mut()?.conn();
        repositories::currencies::delete_fx_rate(conn, rate_id)
    }

    /// Computes multi-currency asset, liability, and Selinger trading exposure in the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::get_fx_exposure`].
    pub fn get_fx_exposure(&self) -> Result<FxExposureReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::get_fx_exposure(conn)
    }

    /// Computes multi-currency asset, liability, and Selinger trading exposure as of `as_of_date`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`repositories::currencies::get_fx_exposure_as_of`].
    pub fn get_fx_exposure_as_of(
        &self,
        as_of_date: Option<&str>,
    ) -> Result<FxExposureReport, FinncaError> {
        let conn = self.active_connection()?.conn();
        repositories::currencies::get_fx_exposure_as_of(conn, as_of_date)
    }
}

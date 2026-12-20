//! CSV/OFX/Beancount import, export, and encrypted backup.

#[allow(clippy::wildcard_imports)]
use super::*;

impl VaultManager {
    /// Previews a CSV, OFX/QFX, or Beancount import file with rule suggestions and duplicate checks.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::preview_import`].
    pub fn preview_import(
        &self,
        input: &PreviewImportInput,
    ) -> Result<ImportPreviewResult, FinncaError> {
        let conn = self.active_connection()?.conn();
        portability::preview_import(conn, input)
    }

    /// Executes a streaming import of CSV, OFX/QFX, or Beancount entries into the active vault.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::execute_import`].
    pub fn execute_import<F>(
        &mut self,
        input: &ExecuteImportInput,
        on_progress: F,
    ) -> Result<ImportSummary, FinncaError>
    where
        F: FnMut(ImportProgress),
    {
        let conn = self.active_connection_mut()?.conn_mut();
        portability::execute_import(conn, input, on_progress)
    }

    /// Exports the active vault ledger to `output_path` in `Csv`, `Json`, or `Beancount` format.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::export_ledger`].
    pub fn export_ledger<F>(
        &self,
        format: ExportFormat,
        output_path: &Path,
        on_progress: F,
    ) -> Result<ExportSummary, FinncaError>
    where
        F: FnMut(ExportProgress),
    {
        let conn = self.active_connection()?.conn();
        portability::export_ledger(conn, format, output_path, on_progress)
    }

    /// Exports the active vault ledger over an optional `[date_from, date_to]` range to `output_path`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::export::export_ledger_range`].
    pub fn export_ledger_range<F>(
        &self,
        format: ExportFormat,
        output_path: &Path,
        date_from: Option<&str>,
        date_to: Option<&str>,
        on_progress: F,
    ) -> Result<ExportSummary, FinncaError>
    where
        F: FnMut(ExportProgress),
    {
        let conn = self.active_connection()?.conn();
        portability::export::export_ledger_range(
            conn,
            format,
            output_path,
            date_from,
            date_to,
            on_progress,
        )
    }

    /// Creates a WAL-checkpointed, integrity-verified encrypted `.finnca` backup copy at `dest_path`.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultLocked`] if locked, or propagates errors from [`portability::export_encrypted_backup`].
    pub fn export_encrypted_backup<F>(
        &self,
        dest_path: &Path,
        on_progress: F,
    ) -> Result<BackupSummary, FinncaError>
    where
        F: FnMut(ExportProgress),
    {
        let active = self.active_connection()?;
        portability::export_encrypted_backup(active.conn(), active.path(), dest_path, on_progress)
    }
}

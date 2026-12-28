//! CSV/OFX/Beancount import, export, and encrypted backup.

#[allow(clippy::wildcard_imports)]
use super::*;

use crate::fs_perms::paths_refer_to_same_file;

fn reject_vault_path_collision(vault_path: &Path, output_path: &Path) -> Result<(), FinncaError> {
    if paths_refer_to_same_file(vault_path, output_path) {
        return Err(FinncaError::StorageError {
            message: "Export destination cannot overwrite the active vault file".to_string(),
        });
    }
    Ok(())
}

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
        let active = self.active_connection()?;
        reject_vault_path_collision(active.path(), output_path)?;
        portability::export_ledger(active.conn(), format, output_path, on_progress)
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
        let active = self.active_connection()?;
        reject_vault_path_collision(active.path(), output_path)?;
        portability::export::export_ledger_range(
            active.conn(),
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

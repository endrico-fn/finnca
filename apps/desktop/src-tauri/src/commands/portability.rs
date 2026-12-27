//! Streaming import/export portability and encrypted `.finnca` backup IPC handlers.

use std::path::{Path, PathBuf};

use finnca_core::FinncaError;
use finnca_vault::fs_perms::{
    SQLITE_SIDECAR_SUFFIXES, atomic_write_owner_only, paths_refer_to_same_file, sqlite_sidecar_path,
};
use finnca_vault::{
    BackupSummary, ExecuteImportInput, ExportFormat, ExportProgress, ExportSummary,
    ImportPreviewResult, ImportProgress, ImportSummary, PreviewImportInput,
};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::state::AppState;

use super::emit_ledger_mutated;

/// Supported file formats for report export writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ReportFileFormat {
    /// Comma-separated values report export.
    Csv,
    /// Structured JSON report export.
    Json,
}

async fn ensure_safe_export_target(
    state: &AppState,
    raw_path: &str,
) -> Result<PathBuf, FinncaError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Export output path cannot be empty".to_string(),
        });
    }
    let authorized = state.verify_write_path(Path::new(trimmed))?;
    let registry_file = state.paths().registry_file();
    if paths_refer_to_same_file(&registry_file, &authorized) {
        return Err(FinncaError::StorageError {
            message: "Export destination cannot overwrite Finnca vault registry".to_string(),
        });
    }

    let check_path = authorized.clone();
    state
        .run_vault(move |manager| {
            let mut protected: Vec<PathBuf> = Vec::new();
            if let Ok(conn) = manager.active_connection() {
                protected.push(conn.path().to_path_buf());
            }
            if let Ok(vaults) = manager.list_vaults() {
                for v in vaults {
                    protected.push(PathBuf::from(v.file_path));
                }
            }
            for vault_path in protected {
                if paths_refer_to_same_file(&vault_path, &check_path) {
                    return Err(FinncaError::StorageError {
                        message: "Export destination cannot overwrite a registered vault file"
                            .to_string(),
                    });
                }
                for suffix in SQLITE_SIDECAR_SUFFIXES {
                    if paths_refer_to_same_file(
                        &sqlite_sidecar_path(&vault_path, suffix),
                        &check_path,
                    ) {
                        return Err(FinncaError::StorageError {
                            message: "Export destination cannot overwrite a vault sidecar file"
                                .to_string(),
                        });
                    }
                }
            }
            Ok(())
        })
        .await?;

    Ok(authorized)
}

/// Previews a CSV, OFX/QFX, or Beancount file with automation rule suggestions and duplicate checks.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates I/O, currency, or parse errors.
#[tauri::command]
pub async fn preview_import(
    state: State<'_, AppState>,
    mut input: PreviewImportInput,
) -> Result<ImportPreviewResult, FinncaError> {
    let verified = state.verify_read_path(Path::new(input.file_path.trim()))?;
    input.file_path = verified.to_string_lossy().into_owned();
    state
        .run_vault(move |manager| manager.preview_import(&input))
        .await
}

/// Imports entries from CSV, OFX/QFX, or Beancount while streaming progress over `on_progress`,
/// then emits [`LedgerMutated`](crate::events::LedgerMutated) if entries were imported.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates validation, period-lock, or I/O errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn execute_import(
    app: AppHandle,
    state: State<'_, AppState>,
    mut input: ExecuteImportInput,
    on_progress: Channel<ImportProgress>,
) -> Result<ImportSummary, FinncaError> {
    let verified = state.verify_read_path(Path::new(input.file_path.trim()))?;
    input.file_path = verified.to_string_lossy().into_owned();
    let source_account_id = input.source_account_id.clone();
    let summary = state
        .run_vault(move |manager| {
            manager.execute_import(&input, |progress| {
                let _ = on_progress.send(progress);
            })
        })
        .await?;
    if summary.imported > 0 {
        emit_ledger_mutated(&app, vec![source_account_id], "entries_imported");
    }
    Ok(summary)
}

/// Exports the active vault ledger in `Csv`, `Json`, or `Beancount` format while streaming progress over `on_progress`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on write errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn export_ledger(
    state: State<'_, AppState>,
    format: ExportFormat,
    output_path: String,
    on_progress: Channel<ExportProgress>,
) -> Result<ExportSummary, FinncaError> {
    let path = ensure_safe_export_target(&state, &output_path).await?;
    state
        .run_vault(move |manager| {
            manager.export_ledger(format, &path, |progress| {
                let _ = on_progress.send(progress);
            })
        })
        .await
}

/// Exports ledger entries within optional `[date_from, date_to]` bounds while streaming progress over `on_progress`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on invalid dates or write errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn export_ledger_range(
    state: State<'_, AppState>,
    format: ExportFormat,
    output_path: String,
    date_from: Option<String>,
    date_to: Option<String>,
    on_progress: Channel<ExportProgress>,
) -> Result<ExportSummary, FinncaError> {
    let path = ensure_safe_export_target(&state, &output_path).await?;
    state
        .run_vault(move |manager| {
            manager.export_ledger_range(
                format,
                &path,
                date_from.as_deref(),
                date_to.as_deref(),
                |progress| {
                    let _ = on_progress.send(progress);
                },
            )
        })
        .await
}

/// Exports an integrity-verified, WAL-checkpointed encrypted `.finnca` backup while streaming progress over `on_progress`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if backup verification or I/O fails.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn export_encrypted_backup(
    state: State<'_, AppState>,
    dest_path: String,
    on_progress: Channel<ExportProgress>,
) -> Result<BackupSummary, FinncaError> {
    let path = ensure_safe_export_target(&state, &dest_path).await?;
    state
        .run_vault(move |manager| {
            manager.export_encrypted_backup(&path, |progress| {
                let _ = on_progress.send(progress);
            })
        })
        .await
}

/// Writes generated report data (`csv` or `json`) atomically with owner-only (`0o600`) permissions
/// to a destination explicitly authorized via the native save dialog.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked or [`FinncaError::StorageError`] if unauthorized or writing fails.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn export_report_file(
    state: State<'_, AppState>,
    output_path: String,
    format: ReportFileFormat,
    content: String,
) -> Result<String, FinncaError> {
    if !state.is_unlocked() {
        return Err(FinncaError::VaultLocked);
    }
    let target = ensure_safe_export_target(&state, &output_path).await?;
    let expected_ext = match format {
        ReportFileFormat::Csv => "csv",
        ReportFileFormat::Json => "json",
    };
    let actual_ext = target
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    if actual_ext.as_deref() != Some(expected_ext) {
        return Err(FinncaError::StorageError {
            message: format!("Report export destination must use the .{expected_ext} extension"),
        });
    }

    let display_path = target.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || {
        let temp_name = format!(".finnca-export-{}.tmp", Uuid::now_v7().simple());
        atomic_write_owner_only(&target, &temp_name, content.as_bytes())?;
        Ok(display_path)
    })
    .await
    .map_err(|err| FinncaError::StorageError {
        message: format!("Export file task failed: {err}"),
    })?
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::{Arc, Mutex};

    use finnca_core::{AccountType, StarterTemplate};
    use finnca_vault::crypto::KdfParams;
    use finnca_vault::{
        AccountFilter, CreateVaultInput, ExecuteImportInput, ExportFormat, ExportProgress,
        ImportFormat, ImportProgress, VaultManager,
    };
    use tauri::ipc::{Channel, InvokeResponseBody};
    use tempfile::tempdir;

    use crate::state::AppState;

    async fn setup_test_vault_accounts(
        dir: &std::path::Path,
    ) -> Result<(AppState, String, String, String), Box<dyn std::error::Error>> {
        let manager =
            VaultManager::with_kdf_params(dir.to_path_buf(), KdfParams::fast_for_tests())?;
        let state = AppState::from_manager(manager);

        state
            .run_vault(|mgr| {
                mgr.create_vault(CreateVaultInput {
                    name: "Channel Test".to_string(),
                    password: "correct-horse-battery".to_string(),
                    confirm_password: "correct-horse-battery".to_string(),
                    base_currency: "USD".to_string(),
                    template: StarterTemplate::StandardUniversal,
                    custom_dir: None,
                })
            })
            .await?;

        let accounts = state
            .run_vault(|mgr| mgr.list_accounts(&AccountFilter::default()))
            .await?;
        let bank_id = accounts
            .iter()
            .find(|a| a.account_type == AccountType::Asset)
            .ok_or("missing asset account")?
            .id
            .clone();
        let exp_id = accounts
            .iter()
            .find(|a| a.account_type == AccountType::Expense)
            .ok_or("missing expense account")?
            .id
            .clone();
        let inc_id = accounts
            .iter()
            .find(|a| a.account_type == AccountType::Income)
            .ok_or("missing income account")?
            .id
            .clone();

        Ok((state, bank_id, exp_id, inc_id))
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn streaming_channels_emit_ordered_import_and_export_progress()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let (state, bank_id, exp_id, inc_id) = setup_test_vault_accounts(dir.path()).await?;

        let csv_path = dir.path().join("stream.csv");
        fs::write(
            &csv_path,
            "Date,Description,Amount\n2026-03-01,Lunch,-12.50\n2026-03-02,Salary,1000.00\n",
        )?;

        let import_events = Arc::new(Mutex::new(Vec::<ImportProgress>::new()));
        let import_sink = Arc::clone(&import_events);
        let import_channel: Channel<ImportProgress> = Channel::new(move |body| {
            if let InvokeResponseBody::Json(raw) = body
                && let Ok(parsed) = serde_json::from_str::<ImportProgress>(&raw)
                && let Ok(mut guard) = import_sink.lock()
            {
                guard.push(parsed);
            }
            Ok(())
        });

        let summary = state
            .run_vault(move |mgr| {
                mgr.execute_import(
                    &ExecuteImportInput {
                        format: ImportFormat::Csv,
                        file_path: csv_path.to_string_lossy().into_owned(),
                        source_account_id: bank_id,
                        fallback_expense_account_id: exp_id,
                        fallback_income_account_id: inc_id,
                        csv_mapping: None,
                        skip_duplicates: true,
                        apply_rules: false,
                    },
                    |p| {
                        let _ = import_channel.send(p);
                    },
                )
            })
            .await?;
        assert_eq!(summary.imported, 2);

        let recorded_import = import_events
            .lock()
            .map_err(|_| "import events poisoned")?
            .clone();
        assert!(recorded_import.len() >= 2);
        assert_eq!(recorded_import[0].processed, 0);
        assert_eq!(
            recorded_import.last().map(|p| (p.processed, p.imported)),
            Some((2, 2))
        );

        let export_events = Arc::new(Mutex::new(Vec::<ExportProgress>::new()));
        let export_sink = Arc::clone(&export_events);
        let export_channel: Channel<ExportProgress> = Channel::new(move |body| {
            if let InvokeResponseBody::Json(raw) = body
                && let Ok(parsed) = serde_json::from_str::<ExportProgress>(&raw)
                && let Ok(mut guard) = export_sink.lock()
            {
                guard.push(parsed);
            }
            Ok(())
        });

        let backup_out = dir.path().join("channel-backup.finnca");
        let backup_summary = state
            .run_vault(move |mgr| {
                mgr.export_encrypted_backup(&backup_out, |p| {
                    let _ = export_channel.send(p);
                })
            })
            .await?;
        assert!(backup_summary.integrity_verified);

        let export_out = dir.path().join("channel-export.beancount");
        let export_summary = state
            .run_vault(move |mgr| mgr.export_ledger(ExportFormat::Beancount, &export_out, |_| {}))
            .await?;
        assert_eq!(export_summary.entry_count, 2);

        let recorded_export = export_events
            .lock()
            .map_err(|_| "export events poisoned")?
            .clone();
        assert_eq!(recorded_export.last().map(|p| p.percent), Some(100));

        Ok(())
    }
}

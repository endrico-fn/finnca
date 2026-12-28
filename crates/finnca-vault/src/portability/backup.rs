//! Atomic WAL-checkpointed encrypted `.finnca` backup copy with header and cipher verification.

use std::fs::{self, OpenOptions};
use std::path::Path;

use finnca_core::FinncaError;
use rusqlite::Connection;

use crate::crypto::{VAULT_HEADER_SIZE, VaultHeader};
use crate::fs_perms::{paths_refer_to_same_file, set_owner_only_file};
use crate::repositories::map_sqlite_error;

use super::{BackupSummary, ExportProgress, TempFileGuard, ensure_parent_dir, sibling_temp_path};

/// Creates a verified, self-contained encrypted `.finnca` backup at `dest_path`.
///
/// Checkpoints the active `WAL` (`TRUNCATE`), verifies `SQLCipher` HMAC + `SQLite` B-tree
/// integrity, copies the encrypted vault to a sibling temporary file, verifies its 64-byte
/// [`VaultHeader`] magic and byte length, and atomically renames into `dest_path`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `dest_path` is invalid or collides with the live
/// vault path, WAL checkpointing is busy, integrity verification fails, or atomic I/O fails.
pub fn export_encrypted_backup<F>(
    conn: &Connection,
    vault_path: &Path,
    dest_path: &Path,
    mut on_progress: F,
) -> Result<BackupSummary, FinncaError>
where
    F: FnMut(ExportProgress),
{
    let dest_str = dest_path.to_string_lossy().into_owned();
    if dest_str.trim().is_empty() {
        return Err(FinncaError::StorageError {
            message: "Backup destination path cannot be empty".to_string(),
        });
    }
    if paths_refer_to_same_file(dest_path, vault_path) {
        return Err(FinncaError::StorageError {
            message: "Backup destination cannot overwrite the active vault file".to_string(),
        });
    }
    ensure_parent_dir(dest_path)?;

    on_progress(ExportProgress {
        stage: "Checkpointing encrypted WAL".to_string(),
        percent: 20,
        output_path: None,
    });

    let (busy, _, _): (i64, i64, i64) = conn
        .query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(|err| map_sqlite_error("failed to checkpoint vault WAL before backup", &err))?;
    if busy != 0 {
        return Err(FinncaError::StorageError {
            message: "Cannot export backup while vault WAL checkpoint is busy".to_string(),
        });
    }

    on_progress(ExportProgress {
        stage: "Verifying encrypted page integrity".to_string(),
        percent: 45,
        output_path: None,
    });

    verify_live_cipher_and_sqlite(conn)?;

    on_progress(ExportProgress {
        stage: "Copying encrypted vault".to_string(),
        percent: 70,
        output_path: None,
    });

    let src_header = VaultHeader::read_from_file(vault_path)?;
    let src_len = fs::metadata(vault_path)
        .map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to stat active vault {}: {err}",
                vault_path.display()
            ),
        })?
        .len();

    let tmp_path = sibling_temp_path(dest_path, "backup.tmp");
    let mut guard = TempFileGuard::new(tmp_path.clone());

    fs::copy(vault_path, &tmp_path).map_err(|err| FinncaError::StorageError {
        message: format!(
            "failed to copy encrypted vault to {}: {err}",
            tmp_path.display()
        ),
    })?;
    set_owner_only_file(&tmp_path)?;
    sync_backup_copy(&tmp_path)?;

    on_progress(ExportProgress {
        stage: "Validating backup header".to_string(),
        percent: 90,
        output_path: None,
    });

    let copied_header = VaultHeader::read_from_file(&tmp_path)?;
    let copied_len = fs::metadata(&tmp_path)
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to stat backup copy {}: {err}", tmp_path.display()),
        })?
        .len();

    if copied_header != src_header
        || copied_len != src_len
        || copied_len <= VAULT_HEADER_SIZE as u64
    {
        return Err(FinncaError::StorageError {
            message: "Encrypted backup copy failed header or size verification".to_string(),
        });
    }

    fs::rename(&tmp_path, dest_path).map_err(|err| FinncaError::StorageError {
        message: format!(
            "failed to finalize backup at {}: {err}",
            dest_path.display()
        ),
    })?;
    guard.disarm();

    on_progress(ExportProgress {
        stage: "Encrypted backup complete".to_string(),
        percent: 100,
        output_path: Some(dest_str.clone()),
    });

    Ok(BackupSummary {
        output_path: dest_str,
        size_bytes: copied_len,
        integrity_verified: true,
    })
}

fn sync_backup_copy(path: &Path) -> Result<(), FinncaError> {
    // Windows FlushFileBuffers requires write access on the handle.
    let file =
        OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to open backup copy {}: {err}", path.display()),
            })?;
    file.sync_all().map_err(|err| FinncaError::StorageError {
        message: format!("failed to sync backup copy {}: {err}", path.display()),
    })
}

fn verify_live_cipher_and_sqlite(conn: &Connection) -> Result<(), FinncaError> {
    let mut cipher_stmt = conn
        .prepare("PRAGMA cipher_integrity_check;")
        .map_err(|err| map_sqlite_error("failed to prepare cipher_integrity_check", &err))?;
    let mut cipher_rows = cipher_stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|err| map_sqlite_error("failed to run cipher_integrity_check", &err))?;
    if let Some(row_res) = cipher_rows.next() {
        let diag = row_res
            .map_err(|err| map_sqlite_error("failed reading cipher_integrity_check", &err))?;
        return Err(FinncaError::StorageError {
            message: format!("Vault cipher integrity error prior to backup: {diag}"),
        });
    }

    let integrity_msg: String = conn
        .query_row("PRAGMA integrity_check;", [], |row| row.get(0))
        .map_err(|err| map_sqlite_error("failed to run PRAGMA integrity_check", &err))?;
    if !integrity_msg.eq_ignore_ascii_case("ok") {
        return Err(FinncaError::StorageError {
            message: format!("Vault SQLite integrity check failed: {integrity_msg}"),
        });
    }
    Ok(())
}

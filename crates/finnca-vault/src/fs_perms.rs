//! Owner-only filesystem permissions, atomic private file replacement, and export sanitization helpers.

use std::borrow::Cow;
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use finnca_core::FinncaError;

static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Restricts directory permissions to owner-only (`0o700`) on Unix systems.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if reading or updating directory permissions fails.
pub fn set_owner_only_dir(path: &Path) -> Result<(), FinncaError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = fs::Permissions::from_mode(0o700);
        fs::set_permissions(path, perms).map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to enforce 0700 permissions on {}: {err}",
                path.display()
            ),
        })?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

/// Restricts file permissions to owner-only read/write (`0o600`) on Unix systems.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if updating file permissions fails.
pub fn set_owner_only_file(path: &Path) -> Result<(), FinncaError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = fs::Permissions::from_mode(0o600);
        fs::set_permissions(path, perms).map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to enforce 0600 permissions on {}: {err}",
                path.display()
            ),
        })?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

/// SQLite sidecar filename suffixes accompanying a `.finnca` database file.
pub const SQLITE_SIDECAR_SUFFIXES: [&str; 3] = ["-wal", "-shm", "-journal"];

/// Appends a SQLite sidecar suffix (such as `"-wal"`) to `base`.
#[must_use]
pub fn sqlite_sidecar_path(base: &Path, suffix: &str) -> PathBuf {
    let mut sidecar = OsString::from(base.as_os_str());
    sidecar.push(suffix);
    PathBuf::from(sidecar)
}

/// RAII cleanup guard that deletes a `.finnca` file and its SQLite sidecars on drop unless disarmed.
pub(crate) struct VaultFileCleanupGuard<'a> {
    path: &'a Path,
    active: bool,
}

impl<'a> VaultFileCleanupGuard<'a> {
    /// Creates an armed cleanup guard for `path`.
    #[must_use]
    pub(crate) const fn armed(path: &'a Path) -> Self {
        Self { path, active: true }
    }

    /// Creates a disarmed cleanup guard for `path` that can later be armed.
    #[must_use]
    pub(crate) const fn disarmed(path: &'a Path) -> Self {
        Self {
            path,
            active: false,
        }
    }

    /// Arms the guard so dropping removes `path` and its sidecars.
    pub(crate) const fn arm(&mut self) {
        self.active = true;
    }

    /// Disarms the guard so dropping leaves `path` untouched.
    pub(crate) const fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for VaultFileCleanupGuard<'_> {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let _ = fs::remove_file(self.path);
        for suffix in SQLITE_SIDECAR_SUFFIXES {
            let _ = fs::remove_file(sqlite_sidecar_path(self.path, suffix));
        }
    }
}

/// Best-effort enforcement of `0o600` owner-only permissions on a vault file and active SQLite sidecars.
pub fn set_vault_and_sidecar_perms(vault_path: &Path) {
    if vault_path.exists() {
        let _ = set_owner_only_file(vault_path);
    }
    for suffix in SQLITE_SIDECAR_SUFFIXES {
        let sidecar_path = sqlite_sidecar_path(vault_path, suffix);
        if sidecar_path.exists() {
            let _ = set_owner_only_file(&sidecar_path);
        }
    }
}

/// Creates `dir` recursively and enforces owner-only permissions (`0o700`) on the target leaf.
///
/// Use this only for directories owned by the application.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if directory creation or permission enforcement fails.
pub fn ensure_private_dir_all(dir: &Path) -> Result<(), FinncaError> {
    fs::create_dir_all(dir).map_err(|err| FinncaError::StorageError {
        message: format!("failed to create directory {}: {err}", dir.display()),
    })?;
    set_owner_only_dir(dir)
}

/// Creates `dir` recursively but tightens permissions to `0o700` only when it had to be created.
///
/// Use this for user-selected directories (custom vault storage, export destinations) so an
/// existing directory such as `~/Documents` keeps its current permissions.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if directory creation or permission enforcement fails.
pub fn ensure_dir_all_preserving_existing(dir: &Path) -> Result<(), FinncaError> {
    let existed = dir.exists();
    fs::create_dir_all(dir).map_err(|err| FinncaError::StorageError {
        message: format!("failed to create directory {}: {err}", dir.display()),
    })?;
    if existed {
        Ok(())
    } else {
        set_owner_only_dir(dir)
    }
}

/// Opens `OpenOptions` configured for owner-only (`0o600`) file creation.
pub fn configure_private_open_options(opts: &mut OpenOptions) -> &mut OpenOptions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts
}

/// Atomically writes `payload` into a owner-only (`0o600`) temp file, syncs to disk, and replaces `target_path`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] on directory creation, file I/O, permission, or rename failure.
pub fn atomic_write_owner_only(
    target_path: &Path,
    temp_name: &str,
    payload: &[u8],
) -> Result<(), FinncaError> {
    if let Some(parent) = target_path.parent()
        && !parent.as_os_str().is_empty()
    {
        ensure_dir_all_preserving_existing(parent)?;
    }

    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let unique_tmp_name = format!("{temp_name}.{pid}.{seq}");
    let tmp_path = target_path.with_file_name(unique_tmp_name);
    let write_result = (|| -> Result<(), FinncaError> {
        let mut opts = OpenOptions::new();
        configure_private_open_options(opts.create_new(true).write(true));
        let mut file = opts
            .open(&tmp_path)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to open temporary file {}: {err}",
                    tmp_path.display()
                ),
            })?;

        file.write_all(payload)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to write temporary file {}: {err}",
                    tmp_path.display()
                ),
            })?;

        set_owner_only_file(&tmp_path)?;

        file.sync_all().map_err(|err| FinncaError::StorageError {
            message: format!(
                "failed to sync temporary file {}: {err}",
                tmp_path.display()
            ),
        })?;

        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(FinncaError::StorageError {
            message: format!(
                "failed to atomically replace {}: {err}",
                target_path.display()
            ),
        });
    }

    Ok(())
}

/// Canonicalizes `path` (or its parent directory when the leaf does not yet exist) for stable
/// path equality and dialog-grant comparisons.
#[must_use]
pub fn normalize_path_for_comparison(path: &Path) -> PathBuf {
    if let Ok(canonical) = fs::canonicalize(path) {
        return canonical;
    }
    let parent = path
        .parent()
        .filter(|par| !par.as_os_str().is_empty())
        .and_then(|par| fs::canonicalize(par).ok());
    match (parent, path.file_name()) {
        (Some(par), Some(name)) => par.join(name),
        _ => path.to_path_buf(),
    }
}

/// Checks whether two paths refer to the same filesystem object, resolving symlinks and parent dirs.
#[must_use]
pub fn paths_refer_to_same_file(a: &Path, b: &Path) -> bool {
    a == b || normalize_path_for_comparison(a) == normalize_path_for_comparison(b)
}

/// Neutralizes CSV formula-injection triggers on non-numeric text fields (`=`, `+`, `-`, `@`, `\t`, `\r`).
#[must_use]
pub fn sanitize_csv_text_cell(raw: &str) -> Cow<'_, str> {
    let trimmed_start = raw.trim_start();
    if raw.starts_with(['=', '+', '-', '@', '\t', '\r'])
        || trimmed_start.starts_with(['=', '+', '-', '@', '\t', '\r'])
    {
        Cow::Owned(format!("'{raw}"))
    } else {
        Cow::Borrowed(raw)
    }
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{
        atomic_write_owner_only, ensure_dir_all_preserving_existing, paths_refer_to_same_file,
        sanitize_csv_text_cell,
    };

    #[test]
    fn csv_text_sanitization_neutralizes_formula_prefixes_and_preserves_safe_text() {
        assert_eq!(sanitize_csv_text_cell("Groceries"), "Groceries");
        assert_eq!(sanitize_csv_text_cell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
        assert_eq!(
            sanitize_csv_text_cell("+cmd|' /C calc'!A0"),
            "'+cmd|' /C calc'!A0"
        );
        assert_eq!(sanitize_csv_text_cell("-10+10"), "'-10+10");
        assert_eq!(sanitize_csv_text_cell("@SUM(1+1)"), "'@SUM(1+1)");
        assert_eq!(sanitize_csv_text_cell("\t=1"), "'\t=1");
        assert_eq!(sanitize_csv_text_cell("  =1"), "'  =1");
        assert_eq!(
            sanitize_csv_text_cell("\n=HYPERLINK(\"http://evil\")"),
            "'\n=HYPERLINK(\"http://evil\")"
        );
    }

    #[cfg(unix)]
    #[test]
    fn preserving_dir_creation_never_chmods_an_existing_user_directory()
    -> Result<(), Box<dyn std::error::Error>> {
        use std::os::unix::fs::PermissionsExt;

        let root = tempdir()?;
        let existing = root.path().join("Documents");
        std::fs::create_dir(&existing)?;
        std::fs::set_permissions(&existing, std::fs::Permissions::from_mode(0o755))?;

        ensure_dir_all_preserving_existing(&existing)?;
        assert_eq!(
            std::fs::metadata(&existing)?.permissions().mode() & 0o777,
            0o755
        );

        let created = root.path().join("finnca/vaults");
        ensure_dir_all_preserving_existing(&created)?;
        assert_eq!(
            std::fs::metadata(&created)?.permissions().mode() & 0o777,
            0o700
        );
        Ok(())
    }

    #[test]
    fn atomic_write_and_path_canonicalization_behave_safely()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let target = dir.path().join("secret.json");
        atomic_write_owner_only(&target, "secret.json.tmp", br#"{"ok":true}"#)?;
        assert_eq!(std::fs::read(&target)?, br#"{"ok":true}"#);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&target)?.permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let dot_path = dir.path().join(".").join("secret.json");
        assert!(paths_refer_to_same_file(&target, &dot_path));
        Ok(())
    }
}

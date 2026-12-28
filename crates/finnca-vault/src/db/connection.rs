//! Encrypted `SQLCipher` connection lifecycle, verification, and atomic rekey export.

use std::cell::RefCell;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use finnca_core::FinncaError;
use rusqlite::{Connection, ErrorCode, OpenFlags, params};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::crypto::{
    DerivedKey, KdfParams, VAULT_HEADER_SIZE, VaultHeader, derive_key, generate_salt,
};
use crate::db::vfs;
use crate::fs_perms::{
    VaultFileCleanupGuard, configure_private_open_options, set_owner_only_file,
    set_vault_and_sidecar_perms,
};

const HEADER_SIZE_U64: u64 = VAULT_HEADER_SIZE as u64;

/// Verification summary produced by [`VaultConnection::verify_integrity`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntegrityReport {
    /// Whether `PRAGMA cipher_integrity_check` passed with zero HMAC/page errors.
    pub cipher_ok: bool,
    /// Whether `PRAGMA integrity_check` returned `"ok"`.
    pub sqlite_ok: bool,
    /// Whether all non-`Draft` ledger postings sum to zero across every currency.
    pub trial_balance_ok: bool,
    /// Currencies whose non-`Draft` postings have a non-zero net sum.
    pub drift_currencies: Vec<String>,
    /// Underlying `SQLCipher` runtime version reported by `PRAGMA cipher_version`.
    pub cipher_version: String,
    /// Any integrity diagnostics emitted by `SQLCipher`, `SQLite`, or the trial-balance check.
    pub details: Vec<String>,
}

/// Open, authenticated `SQLCipher` connection backed by a self-contained `.finnca` file.
#[derive(Debug)]
pub struct VaultConnection {
    conn: Connection,
    path: PathBuf,
    header: VaultHeader,
    books_balanced_cache: RefCell<Option<(u64, bool, Vec<String>)>>,
}

impl VaultConnection {
    /// Creates a brand-new encrypted `.finnca` vault at `path`, initializes page 1, embeds the
    /// 64-byte [`VaultHeader`], and performs an immediate round-trip reopen in `WAL` mode.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultAlreadyExists`] if `path` already exists, or
    /// [`FinncaError::StorageError`] if key derivation, file creation, or `SQLCipher` setup fails.
    pub fn create_new(path: &Path, password: &str, params: KdfParams) -> Result<Self, FinncaError> {
        if path.exists() {
            return Err(FinncaError::VaultAlreadyExists {
                name: path.display().to_string(),
            });
        }
        let _ = params.to_argon2_params()?;

        let salt = generate_salt();
        let header = VaultHeader::new(params, salt);
        let derived_key = derive_key(password, &salt, &params)?;

        create_header_file(path, &header)?;
        let mut cleanup = VaultFileCleanupGuard::armed(path);

        {
            let conn = open_sqlcipher_connection(path, &derived_key, &salt)?;
            conn.execute_batch(
                "PRAGMA foreign_keys = ON;\n\
                 CREATE TABLE _finnca_bootstrap (id INTEGER PRIMARY KEY);\n\
                 DROP TABLE _finnca_bootstrap;",
            )
            .map_err(|err| map_rusqlite_error("failed to initialize vault page 1", &err))?;
        }

        let reopened = Self::open_existing_with_key(path, header, &derived_key)?;
        cleanup.disarm();
        Ok(reopened)
    }

    /// Opens an existing `.finnca` vault by reading its embedded 64-byte header, deriving the
    /// Argon2id key, verifying `SQLCipher` decryption, and enabling `WAL` + foreign keys.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultNotFound`] if `path` does not exist,
    /// [`FinncaError::InvalidPassphrase`] if key verification fails, or
    /// [`FinncaError::StorageError`] on header, I/O, or `SQLite` errors.
    pub fn open_existing(path: &Path, password: &str) -> Result<Self, FinncaError> {
        let metadata = match fs::metadata(path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Err(FinncaError::VaultNotFound {
                    id: path.display().to_string(),
                });
            }
            Err(err) => {
                return Err(FinncaError::StorageError {
                    message: format!("failed to inspect vault file {}: {err}", path.display()),
                });
            }
        };

        if metadata.len() <= HEADER_SIZE_U64 {
            return Err(FinncaError::StorageError {
                message: format!(
                    "vault file {} is truncated or missing encrypted pages",
                    path.display()
                ),
            });
        }

        let header = VaultHeader::read_from_file(path)?;
        let derived_key = derive_key(password, &header.salt, &header.kdf_params)?;
        Self::open_existing_with_key(path, header, &derived_key)
    }

    pub(crate) fn open_existing_with_key(
        path: &Path,
        header: VaultHeader,
        derived_key: &DerivedKey,
    ) -> Result<Self, FinncaError> {
        let conn = open_sqlcipher_connection(path, derived_key, &header.salt)?;

        match conn.query_row("SELECT count(*) FROM sqlite_master", [], |row| {
            row.get::<_, i64>(0)
        }) {
            Ok(_) => {}
            Err(err) if is_passphrase_failure(&err) => {
                return Err(FinncaError::InvalidPassphrase);
            }
            Err(err) => {
                return Err(map_rusqlite_error(
                    "failed to verify vault passphrase",
                    &err,
                ));
            }
        }

        conn.execute_batch(
            "PRAGMA foreign_keys = ON;\n\
             PRAGMA secure_delete = ON;\n\
             PRAGMA temp_store = MEMORY;\n\
             PRAGMA busy_timeout = 5000;\n\
             PRAGMA journal_mode = WAL;\n\
             PRAGMA synchronous = FULL;",
        )
        .map_err(|err| map_rusqlite_error("failed to configure WAL mode on vault", &err))?;

        set_vault_and_sidecar_perms(path);

        Ok(Self {
            conn,
            path: path.to_path_buf(),
            header,
            books_balanced_cache: RefCell::new(None),
        })
    }

    /// Returns whether all non-`Draft` postings balance to zero across currencies along with any
    /// drift currency codes, reusing the last verified result while `sqlite3_total_changes` on
    /// this connection is unchanged.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if querying the ledger tables fails.
    pub fn cached_books_balanced_with_drift(&self) -> Result<(bool, Vec<String>), FinncaError> {
        let total_changes = self.conn.total_changes();
        if let Some((cached_changes, balanced, ref drift)) = *self.books_balanced_cache.borrow()
            && cached_changes == total_changes
        {
            return Ok((balanced, drift.clone()));
        }
        let (balanced, drift) = crate::repositories::ledger::check_books_balanced(&self.conn)?;
        *self.books_balanced_cache.borrow_mut() = Some((total_changes, balanced, drift.clone()));
        Ok((balanced, drift))
    }

    /// Returns whether all non-`Draft` postings balance to zero across currencies, reusing
    /// the last verified result while `sqlite3_total_changes` on this connection is unchanged.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if querying the ledger tables fails.
    pub fn cached_books_balanced(&self) -> Result<bool, FinncaError> {
        Ok(self.cached_books_balanced_with_drift()?.0)
    }

    /// Returns a shared reference to the underlying `rusqlite::Connection`.
    #[must_use]
    pub const fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Returns a mutable reference to the underlying `rusqlite::Connection`.
    #[must_use]
    pub const fn conn_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }

    /// Returns the filesystem path of the opened `.finnca` file.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Returns the parsed 64-byte [`VaultHeader`] embedded in this vault.
    #[must_use]
    pub const fn header(&self) -> &VaultHeader {
        &self.header
    }

    /// Flushes and truncates the active `WAL` journal and re-enforces owner-only sidecar permissions.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if `PRAGMA wal_checkpoint(TRUNCATE)` fails.
    pub fn checkpoint_wal_truncate(&self) -> Result<(), FinncaError> {
        self.conn
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(|err| map_rusqlite_error("failed to checkpoint vault WAL", &err))?;
        set_vault_and_sidecar_perms(&self.path);
        Ok(())
    }

    /// Verifies `SQLCipher` HMAC page integrity, `SQLite` B-tree structural integrity, and
    /// per-currency double-entry trial balance zero-sum invariants.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::StorageError`] if the integrity pragmas or ledger tables cannot be queried.
    pub fn verify_integrity(&self) -> Result<IntegrityReport, FinncaError> {
        let cipher_version: String = self
            .conn
            .pragma_query_value(None, "cipher_version", |row| row.get(0))
            .map_err(|err| map_rusqlite_error("failed to query cipher_version", &err))?;

        let cipher_rows =
            collect_single_column_pragma(&self.conn, "PRAGMA cipher_integrity_check;")?;
        let sqlite_rows = collect_single_column_pragma(&self.conn, "PRAGMA integrity_check;")?;

        let cipher_ok = cipher_rows.is_empty();
        let sqlite_ok = sqlite_rows.len() == 1 && sqlite_rows[0].eq_ignore_ascii_case("ok");

        let mut details = cipher_rows;
        if !sqlite_ok {
            details.extend(sqlite_rows);
        }

        let (trial_balance_ok, drift_currencies, drift_details) = audit_trial_balance(&self.conn)?;
        details.extend(drift_details);

        Ok(IntegrityReport {
            cipher_ok,
            sqlite_ok,
            trial_balance_ok,
            drift_currencies,
            cipher_version,
            details,
        })
    }

    /// Exports this vault atomically to `dest_path` encrypted with `new_password` and a fresh salt.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::VaultAlreadyExists`] if `dest_path` already exists, or
    /// [`FinncaError::StorageError`] if key derivation, `sqlcipher_export`, or post-export
    /// verification fails.
    pub fn export_rekeyed(
        &self,
        dest_path: &Path,
        new_password: &str,
        params: KdfParams,
    ) -> Result<VaultHeader, FinncaError> {
        let (header, _) = self.export_rekeyed_with_key(dest_path, new_password, params)?;
        Ok(header)
    }

    pub(crate) fn export_rekeyed_with_key(
        &self,
        dest_path: &Path,
        new_password: &str,
        params: KdfParams,
    ) -> Result<(VaultHeader, DerivedKey), FinncaError> {
        if dest_path.exists() {
            return Err(FinncaError::VaultAlreadyExists {
                name: dest_path.display().to_string(),
            });
        }
        let _ = params.to_argon2_params()?;

        let new_salt = generate_salt();
        let new_header = VaultHeader::new(params, new_salt);
        let new_key = derive_key(new_password, &new_salt, &params)?;

        create_header_file(dest_path, &new_header)?;
        let mut cleanup = VaultFileCleanupGuard::armed(dest_path);

        let dest_str = dest_path
            .to_str()
            .ok_or_else(|| FinncaError::StorageError {
                message: format!(
                    "destination path {} is not valid UTF-8",
                    dest_path.display()
                ),
            })?;

        let user_version: u32 = self
            .conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(|err| map_rusqlite_error("failed to read source schema user_version", &err))?;

        let raw_key_spec = Zeroizing::new(format!(
            "x'{}{}'",
            new_key.to_hex().as_str(),
            DerivedKey::encode_salt_hex(&new_salt)
        ));

        self.conn
            .execute(
                "ATTACH DATABASE ?1 AS rekeyed KEY ?2",
                params![dest_str, raw_key_spec.as_str()],
            )
            .map_err(|err| map_rusqlite_error("failed to attach rekeyed vault", &err))?;

        let export_result = self.run_rekey_export(dest_path, user_version);
        let detach_result = self.conn.execute_batch("DETACH DATABASE rekeyed;");

        export_result?;
        detach_result.map_err(|err| map_rusqlite_error("failed to detach rekeyed vault", &err))?;

        {
            let verified = Self::open_existing_with_key(dest_path, new_header, &new_key)?;
            let report = verified.verify_integrity()?;
            if !report.cipher_ok || !report.sqlite_ok {
                return Err(FinncaError::StorageError {
                    message: format!(
                        "rekeyed vault integrity check failed: {}",
                        report.details.join("; ")
                    ),
                });
            }
            verified
                .conn()
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|err| {
                    map_rusqlite_error("failed to checkpoint rekeyed vault WAL", &err)
                })?;
        }

        cleanup.disarm();
        set_vault_and_sidecar_perms(dest_path);
        Ok((new_header, new_key))
    }

    fn run_rekey_export(&self, dest_path: &Path, user_version: u32) -> Result<(), FinncaError> {
        let batch = format!(
            "PRAGMA rekeyed.cipher_page_size = 4096;\n\
             PRAGMA rekeyed.cipher_hmac_algorithm = HMAC_SHA512;\n\
             PRAGMA rekeyed.cipher_kdf_algorithm = PBKDF2_HMAC_SHA512;\n\
             PRAGMA rekeyed.cipher_use_hmac = ON;\n\
             SELECT sqlcipher_export('rekeyed');\n\
             PRAGMA rekeyed.user_version = {user_version};"
        );
        self.conn
            .execute_batch(&batch)
            .map_err(|err| map_rusqlite_error("sqlcipher_export failed", &err))?;

        let file_len = fs::metadata(dest_path)
            .map_err(|err| FinncaError::StorageError {
                message: format!(
                    "failed to stat exported vault {}: {err}",
                    dest_path.display()
                ),
            })?
            .len();
        if file_len <= HEADER_SIZE_U64 {
            self.conn
                .execute_batch(
                    "CREATE TABLE rekeyed._finnca_bootstrap (id INTEGER PRIMARY KEY);\n\
                     DROP TABLE rekeyed._finnca_bootstrap;",
                )
                .map_err(|err| {
                    map_rusqlite_error("failed to initialize exported vault page 1", &err)
                })?;
        }

        Ok(())
    }
}

impl Drop for VaultConnection {
    fn drop(&mut self) {
        let _ = self.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        set_vault_and_sidecar_perms(&self.path);
    }
}

fn create_header_file(path: &Path, header: &VaultHeader) -> Result<(), FinncaError> {
    let mut opts = OpenOptions::new();
    configure_private_open_options(opts.read(true).write(true).create_new(true));
    let mut file = opts.open(path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::AlreadyExists {
            FinncaError::VaultAlreadyExists {
                name: path.display().to_string(),
            }
        } else {
            FinncaError::StorageError {
                message: format!("failed to create vault file {}: {err}", path.display()),
            }
        }
    })?;
    set_owner_only_file(path)?;
    file.write_all(&header.encode())
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to write vault header to {}: {err}", path.display()),
        })?;
    file.sync_all().map_err(|err| FinncaError::StorageError {
        message: format!("failed to sync vault file {}: {err}", path.display()),
    })?;
    Ok(())
}

fn open_sqlcipher_connection(
    path: &Path,
    derived_key: &DerivedKey,
    salt: &[u8; 16],
) -> Result<Connection, FinncaError> {
    set_vault_and_sidecar_perms(path);
    vfs::ensure_registered()?;
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags_and_vfs(path, flags, vfs::VFS_NAME)
        .map_err(|err| map_rusqlite_error("failed to open SQLCipher connection", &err))?;

    // Enable SQLCipher memory security before supplying key material.
    conn.execute_batch("PRAGMA cipher_memory_security = ON;")
        .map_err(|err| map_rusqlite_error("failed to enable SQLCipher memory security", &err))?;

    // Apply the raw 256-bit key + 128-bit salt directly via `sqlite3_key_v2` using a
    // zeroized byte buffer so key hex never passes through unzeroized SQL CStrings.
    let key_hex = derived_key.to_hex();
    let salt_hex = DerivedKey::encode_salt_hex(salt);
    let raw_key_spec = Zeroizing::new(format!("x'{}{}'", key_hex.as_str(), salt_hex));
    let key_bytes = raw_key_spec.as_bytes();
    let key_len =
        std::ffi::c_int::try_from(key_bytes.len()).map_err(|_| FinncaError::StorageError {
            message: "SQLCipher key specification length overflow".to_string(),
        })?;
    // SAFETY: `conn.handle()` is a valid open `sqlite3*` handle owned by `conn`, `"main\0"` is a
    // valid static NUL-terminated database name, and `key_bytes` is valid for `key_len` bytes.
    let key_rc = unsafe {
        rusqlite::ffi::sqlite3_key_v2(
            conn.handle(),
            c"main".as_ptr(),
            key_bytes.as_ptr().cast(),
            key_len,
        )
    };
    if key_rc != rusqlite::ffi::SQLITE_OK {
        return Err(FinncaError::StorageError {
            message: format!("failed to apply SQLCipher key via sqlite3_key_v2 (rc={key_rc})"),
        });
    }

    conn.execute_batch(
        "PRAGMA cipher_page_size = 4096;\n\
         PRAGMA cipher_hmac_algorithm = HMAC_SHA512;\n\
         PRAGMA cipher_kdf_algorithm = PBKDF2_HMAC_SHA512;\n\
         PRAGMA cipher_use_hmac = ON;\n\
         PRAGMA temp_store = MEMORY;\n\
         PRAGMA trusted_schema = OFF;\n\
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|err| map_rusqlite_error("failed to apply SQLCipher security pragmas", &err))?;

    let _ = conn.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true);

    Ok(conn)
}

fn audit_trial_balance(conn: &Connection) -> Result<(bool, Vec<String>, Vec<String>), FinncaError> {
    let has_ledger_tables: bool = conn
        .query_row(
            "SELECT (
                 SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN ('postings', 'journal_entries')
             ) = 2",
            [],
            |row| row.get(0),
        )
        .map_err(|err| map_rusqlite_error("failed to check ledger table presence", &err))?;

    if !has_ledger_tables {
        return Ok((true, Vec::new(), Vec::new()));
    }

    let mut stmt = conn
        .prepare(
            "SELECT p.currency_code, SUM(p.amount_minor)
             FROM postings p
             JOIN journal_entries e ON e.id = p.entry_id
             WHERE e.status != 'Draft'
             GROUP BY p.currency_code
             HAVING SUM(p.amount_minor) != 0
             ORDER BY p.currency_code ASC",
        )
        .map_err(|err| map_rusqlite_error("failed to prepare trial balance audit query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|err| map_rusqlite_error("failed to execute trial balance audit query", &err))?;

    let mut drift_currencies = Vec::new();
    let mut drift_details = Vec::new();
    for row_res in rows {
        let (currency, delta_minor) =
            row_res.map_err(|err| map_rusqlite_error("failed reading trial balance row", &err))?;
        drift_details.push(format!(
            "trial balance drift for {currency}: net sum {delta_minor} minor units"
        ));
        drift_currencies.push(currency);
    }

    Ok((drift_currencies.is_empty(), drift_currencies, drift_details))
}

fn collect_single_column_pragma(
    conn: &Connection,
    pragma_sql: &str,
) -> Result<Vec<String>, FinncaError> {
    let mut stmt = conn
        .prepare(pragma_sql)
        .map_err(|err| map_rusqlite_error(&format!("failed to prepare {pragma_sql}"), &err))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|err| map_rusqlite_error(&format!("failed to execute {pragma_sql}"), &err))?;

    let mut out = Vec::new();
    for item in rows {
        out.push(
            item.map_err(|err| map_rusqlite_error(&format!("failed reading {pragma_sql}"), &err))?,
        );
    }
    Ok(out)
}

const fn is_passphrase_failure(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(ffi_err, _)
            if matches!(
                ffi_err.code,
                ErrorCode::NotADatabase | ErrorCode::AuthorizationForStatementDenied
            )
    )
}

fn map_rusqlite_error(context: &str, err: &rusqlite::Error) -> FinncaError {
    FinncaError::StorageError {
        message: format!("{context}: {err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::IntegrityReport;

    fn assert_specta_type<T: specta::Type>() {}

    #[test]
    fn integrity_report_implements_specta_and_eq() {
        assert_specta_type::<IntegrityReport>();
        let report = IntegrityReport {
            cipher_ok: true,
            sqlite_ok: true,
            trial_balance_ok: true,
            drift_currencies: Vec::new(),
            cipher_version: "4.20.0".to_string(),
            details: Vec::new(),
        };
        assert!(report.cipher_ok);
        assert!(report.sqlite_ok);
        assert!(report.trial_balance_ok);
        assert_eq!(report.drift_currencies, Vec::<String>::new());
        assert_eq!(report.cipher_version, "4.20.0");
    }

    #[test]
    fn verify_integrity_handles_premigration_vault_cleanly()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("premigration.finnca");
        let conn = super::VaultConnection::create_new(
            &path,
            "premigration-pass",
            crate::crypto::KdfParams::fast_for_tests(),
        )?;
        let report = conn.verify_integrity()?;
        assert!(report.cipher_ok);
        assert!(report.sqlite_ok);
        assert!(report.trial_balance_ok);
        assert_eq!(report.drift_currencies, Vec::<String>::new());
        assert_eq!(report.details, Vec::<String>::new());
        Ok(())
    }

    #[test]
    fn connection_enforces_security_pragmas_and_wal_checkpoint()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("pragmas.finnca");
        let conn = super::VaultConnection::create_new(
            &path,
            "pragma-pass-99",
            crate::crypto::KdfParams::fast_for_tests(),
        )?;
        let temp_store: i64 = conn
            .conn()
            .query_row("PRAGMA temp_store;", [], |row| row.get(0))?;
        let secure_delete: i64 = conn
            .conn()
            .query_row("PRAGMA secure_delete;", [], |row| row.get(0))?;
        assert_eq!(temp_store, 2);
        assert_eq!(secure_delete, 1);

        conn.conn().execute_batch(
            "CREATE TABLE IF NOT EXISTS _wal_test (val TEXT); INSERT INTO _wal_test (val) VALUES ('secret');",
        )?;
        conn.checkpoint_wal_truncate()?;
        drop(conn);

        let wal_path = std::ffi::OsString::from(format!("{}-wal", path.display()));
        if let Ok(meta) = std::fs::metadata(wal_path) {
            assert_eq!(meta.len(), 0);
        }
        Ok(())
    }
}

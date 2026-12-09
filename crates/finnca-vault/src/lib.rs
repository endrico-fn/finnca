//! Encrypted `SQLCipher` vault persistence, key derivation, and repository layer for Finnca.

pub mod crypto;
pub mod db;

use finnca_core::CrateInfo;

/// Returns the underlying `SQLite` library version string compiled into `rusqlite`.
#[must_use]
pub fn sqlite_version() -> &'static str {
    rusqlite::version()
}

/// Returns diagnostic metadata for the linked core domain crate.
#[must_use]
pub const fn core_crate_info() -> CrateInfo {
    finnca_core::crate_info()
}

#[cfg(test)]
mod tests {
    use super::{core_crate_info, sqlite_version};
    use rusqlite::Connection;

    #[test]
    fn core_and_sqlcipher_smoke_check() -> Result<(), rusqlite::Error> {
        assert_eq!(core_crate_info().name, "finnca-core");
        assert_ne!(sqlite_version(), "");

        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA key = 'smoke-test-key';")?;
        let cipher_version: String =
            conn.pragma_query_value(None, "cipher_version", |row| row.get(0))?;
        assert_ne!(cipher_version, "");
        Ok(())
    }
}

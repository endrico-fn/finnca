use std::fs;

mod common;
use common::fast_test_kdf;
use finnca_core::{FinncaError, iso4217_catalog};
use finnca_vault::crypto::{VAULT_HEADER_SIZE, VAULT_MAGIC, VaultHeader};
use finnca_vault::db::{CURRENT_SCHEMA_VERSION, VaultConnection, apply_migrations};
use rusqlite::params;
use tempfile::tempdir;

#[test]
fn reopen_existing_encrypted_vault_from_embedded_header() -> Result<(), Box<dyn std::error::Error>>
{
    let dir = tempdir()?;
    let vault_path = dir.path().join("ledger.finnca");
    let password = "correct-horse-battery-staple";

    let mut vault = VaultConnection::create_new(&vault_path, password, fast_test_kdf())?;
    let version = apply_migrations(vault.conn_mut())?;
    assert_eq!(version, CURRENT_SCHEMA_VERSION);

    vault.conn().execute(
        "INSERT INTO vault_meta (key, value) VALUES (?1, ?2)",
        params!["base_currency", "IDR"],
    )?;
    vault
        .conn()
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    drop(vault);

    let raw_bytes = fs::read(&vault_path)?;
    assert!(raw_bytes.len() >= VAULT_HEADER_SIZE + 4096);
    assert_eq!(&raw_bytes[0..8], VAULT_MAGIC);
    assert!(
        !raw_bytes
            .windows(b"SQLite format 3".len())
            .any(|window| window == b"SQLite format 3"),
        "vault file leaked plaintext SQLite magic header"
    );

    let mut header_buf = [0u8; VAULT_HEADER_SIZE];
    header_buf.copy_from_slice(&raw_bytes[0..VAULT_HEADER_SIZE]);
    let decoded_header = VaultHeader::decode(&header_buf)?;
    assert_eq!(decoded_header.kdf_params, fast_test_kdf());

    let copy_dir = tempdir()?;
    let copied_path = copy_dir.path().join("portable.finnca");
    fs::copy(&vault_path, &copied_path)?;

    let reopened = VaultConnection::open_existing(&copied_path, password)?;
    let base_currency: String = reopened.conn().query_row(
        "SELECT value FROM vault_meta WHERE key = ?1",
        params!["base_currency"],
        |row| row.get(0),
    )?;
    assert_eq!(base_currency, "IDR");

    reopened.conn().execute(
        "INSERT INTO vault_meta (key, value) VALUES (?1, ?2)",
        params!["vault_name", "Main Ledger"],
    )?;
    reopened
        .conn()
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    drop(reopened);

    let reopened_again = VaultConnection::open_existing(&copied_path, password)?;
    let base_currency_2: String = reopened_again.conn().query_row(
        "SELECT value FROM vault_meta WHERE key = ?1",
        params!["base_currency"],
        |row| row.get(0),
    )?;
    let vault_name: String = reopened_again.conn().query_row(
        "SELECT value FROM vault_meta WHERE key = ?1",
        params!["vault_name"],
        |row| row.get(0),
    )?;
    assert_eq!(base_currency_2, "IDR");
    assert_eq!(vault_name, "Main Ledger");

    let report = reopened_again.verify_integrity()?;
    assert!(
        report.cipher_ok,
        "cipher integrity failed: {:?}",
        report.details
    );
    assert!(
        report.sqlite_ok,
        "sqlite integrity failed: {:?}",
        report.details
    );
    assert_ne!(report.cipher_version, "");
    assert_eq!(report.details, Vec::<String>::new());
    drop(reopened_again);

    let copied_bytes = fs::read(&copied_path)?;
    assert_eq!(&copied_bytes[0..VAULT_HEADER_SIZE], &header_buf);
    assert!(
        !copied_bytes
            .windows(b"SQLite format 3".len())
            .any(|window| window == b"SQLite format 3"),
        "copied vault file leaked plaintext SQLite magic header after writes"
    );

    Ok(())
}

#[test]
fn wrong_passphrase_rejected_on_open() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let vault_path = dir.path().join("auth.finnca");

    let vault = VaultConnection::create_new(&vault_path, "correct-horse-battery", fast_test_kdf())?;
    drop(vault);

    let result = VaultConnection::open_existing(&vault_path, "wrong-passphrase");
    assert!(matches!(result, Err(FinncaError::InvalidPassphrase)));
    Ok(())
}

#[test]
fn rekey_rotates_encryption_key_atomically() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let source_path = dir.path().join("source.finnca");
    let dest_path = dir.path().join("rekeyed.finnca");
    let password_a = "alpha-passphrase";
    let password_b = "bravo-passphrase";

    let mut vault = VaultConnection::create_new(&source_path, password_a, fast_test_kdf())?;
    apply_migrations(vault.conn_mut())?;
    vault.conn().execute(
        "INSERT INTO vault_meta (key, value) VALUES (?1, ?2)",
        params!["ledger_id", "vault-alpha-01"],
    )?;
    let old_header = *vault.header();

    let new_header = vault.export_rekeyed(&dest_path, password_b, fast_test_kdf())?;
    assert_ne!(new_header.salt, old_header.salt);
    drop(vault);

    let old_pw_attempt = VaultConnection::open_existing(&dest_path, password_a);
    assert!(matches!(
        old_pw_attempt,
        Err(FinncaError::InvalidPassphrase)
    ));

    let mut reopened = VaultConnection::open_existing(&dest_path, password_b)?;
    let ledger_id: String = reopened.conn().query_row(
        "SELECT value FROM vault_meta WHERE key = ?1",
        params!["ledger_id"],
        |row| row.get(0),
    )?;
    assert_eq!(ledger_id, "vault-alpha-01");

    let schema_ver = apply_migrations(reopened.conn_mut())?;
    assert_eq!(schema_ver, CURRENT_SCHEMA_VERSION);

    let report = reopened.verify_integrity()?;
    assert!(
        report.cipher_ok,
        "rekeyed cipher integrity failed: {:?}",
        report.details
    );
    assert!(
        report.sqlite_ok,
        "rekeyed sqlite integrity failed: {:?}",
        report.details
    );
    drop(reopened);

    let rekeyed_bytes = fs::read(&dest_path)?;
    assert_eq!(&rekeyed_bytes[0..VAULT_HEADER_SIZE], &new_header.encode());
    assert!(
        !rekeyed_bytes
            .windows(b"SQLite format 3".len())
            .any(|window| window == b"SQLite format 3"),
        "rekeyed vault leaked plaintext SQLite magic header"
    );

    Ok(())
}

#[test]
fn migrations_are_idempotent_and_seed_iso4217() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let vault_path = dir.path().join("schema.finnca");
    let mut vault =
        VaultConnection::create_new(&vault_path, "schema-test-password", fast_test_kdf())?;

    assert_eq!(apply_migrations(vault.conn_mut())?, CURRENT_SCHEMA_VERSION);
    assert_eq!(apply_migrations(vault.conn_mut())?, CURRENT_SCHEMA_VERSION);

    assert_all_v1_tables_present(&vault)?;
    assert_iso4217_seeded(&vault)?;
    assert_account_and_posting_constraints(&vault)?;

    Ok(())
}

fn assert_all_v1_tables_present(vault: &VaultConnection) -> Result<(), Box<dyn std::error::Error>> {
    let expected_tables = [
        "vault_meta",
        "currencies",
        "accounts",
        "journal_entries",
        "fx_rates",
        "reconciliations",
        "postings",
        "tags",
        "entry_tags",
        "budgets",
        "scheduled_entries",
        "automation_rules",
    ];

    for table in expected_tables {
        let exists: i64 = vault.conn().query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            params![table],
            |row| row.get(0),
        )?;
        assert_eq!(exists, 1, "missing table {table}");
    }
    Ok(())
}

fn assert_iso4217_seeded(vault: &VaultConnection) -> Result<(), Box<dyn std::error::Error>> {
    for (code, expected_exponent) in [("IDR", 0_i64), ("USD", 2_i64), ("KWD", 3_i64)] {
        let exp: i64 = vault.conn().query_row(
            "SELECT exponent FROM currencies WHERE code = ?1",
            params![code],
            |row| row.get(0),
        )?;
        assert_eq!(exp, expected_exponent);
    }

    let seeded_count: i64 =
        vault
            .conn()
            .query_row("SELECT count(*) FROM currencies", [], |row| row.get(0))?;
    assert_eq!(usize::try_from(seeded_count)?, iso4217_catalog().len());
    Ok(())
}

fn assert_account_and_posting_constraints(
    vault: &VaultConnection,
) -> Result<(), Box<dyn std::error::Error>> {
    vault.conn().execute(
        "INSERT INTO accounts (id, path, canonical_path, account_type, currency_code, created_at)
         VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
        params![
            "acc-income",
            "Income:Consulting",
            "income:consulting",
            "Income",
            "2026-01-01T00:00:00Z"
        ],
    )?;

    vault.conn().execute(
        "INSERT INTO accounts (id, path, canonical_path, account_type, currency_code, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            "acc-cash",
            "Assets:Cash",
            "assets:cash",
            "Asset",
            "USD",
            "2026-01-01T00:00:00Z"
        ],
    )?;

    vault.conn().execute(
        "INSERT INTO journal_entries (id, entry_date, description, status, entry_mode, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            "je-1",
            "2026-01-01",
            "Initial deposit",
            "Draft",
            "Quick",
            "2026-01-01T00:00:00Z",
            "2026-01-01T00:00:00Z"
        ],
    )?;

    let zero_amount_res = vault.conn().execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor)
         VALUES (?1, ?2, ?3, ?4, 0)",
        params!["p-zero", "je-1", "acc-cash", "USD"],
    );
    assert!(
        zero_amount_res.is_err(),
        "expected CHECK (amount_minor != 0) failure"
    );

    let bad_reconcile_res = vault.conn().execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, reconcile_state)
         VALUES (?1, ?2, ?3, ?4, 1000, 'InvalidState')",
        params!["p-bad-rec", "je-1", "acc-cash", "USD"],
    );
    assert!(
        bad_reconcile_res.is_err(),
        "expected reconcile_state CHECK failure"
    );

    vault.conn().execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, reconcile_state)
         VALUES (?1, ?2, ?3, ?4, 1000, 'Cleared')",
        params!["p-ok", "je-1", "acc-cash", "USD"],
    )?;
    vault.conn().execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, reconcile_state)
         VALUES (?1, ?2, ?3, ?4, -1000, 'Uncleared')",
        params!["p-ok-2", "je-1", "acc-income", "USD"],
    )?;
    vault.conn().execute(
        "UPDATE journal_entries SET status = 'Posted' WHERE id = 'je-1'",
        [],
    )?;

    let posted_insert = vault.conn().execute(
        "INSERT INTO journal_entries (id, entry_date, description, status, entry_mode, created_at, updated_at)
         VALUES ('je-2', '2026-01-02', 'Direct posted', 'Posted', 'Quick', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z')",
        [],
    );
    assert!(posted_insert.is_err(), "expected Draft-only insert trigger");
    let posted_update = vault.conn().execute(
        "UPDATE postings SET amount_minor = 2000 WHERE id = 'p-ok'",
        [],
    );
    assert!(
        posted_update.is_err(),
        "expected posted posting immutability trigger"
    );
    let posted_delete = vault
        .conn()
        .execute("DELETE FROM journal_entries WHERE id = 'je-1'", []);
    assert!(
        posted_delete.is_err(),
        "expected posted delete protection trigger"
    );

    Ok(())
}

#[test]
fn multi_page_wal_writes_and_error_guards_behave_cleanly() -> Result<(), Box<dyn std::error::Error>>
{
    let dir = tempdir()?;
    let vault_path = dir.path().join("multipage.finnca");
    let missing_path = dir.path().join("missing.finnca");
    let truncated_path = dir.path().join("truncated.finnca");
    let password = "multipage-password";

    assert!(matches!(
        VaultConnection::open_existing(&missing_path, password),
        Err(FinncaError::VaultNotFound { .. })
    ));

    fs::write(&truncated_path, b"FINNCA\x00\x01")?;
    assert!(matches!(
        VaultConnection::open_existing(&truncated_path, password),
        Err(FinncaError::StorageError { .. })
    ));

    let mut vault = VaultConnection::create_new(&vault_path, password, fast_test_kdf())?;
    assert!(matches!(
        VaultConnection::create_new(&vault_path, password, fast_test_kdf()),
        Err(FinncaError::VaultAlreadyExists { .. })
    ));

    apply_migrations(vault.conn_mut())?;
    let expected_header = vault.header().encode();

    for idx in 0..250_u32 {
        let key = format!("bulk_key_{idx:03}");
        let val = "x".repeat(120);
        vault.conn().execute(
            "INSERT INTO vault_meta (key, value) VALUES (?1, ?2)",
            params![key, val],
        )?;
    }
    vault
        .conn()
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    let report = vault.verify_integrity()?;
    assert!(
        report.cipher_ok,
        "multi-page cipher check failed: {:?}",
        report.details
    );
    assert!(
        report.sqlite_ok,
        "multi-page sqlite check failed: {:?}",
        report.details
    );
    drop(vault);

    let raw = fs::read(&vault_path)?;
    assert!(raw.len() > VAULT_HEADER_SIZE + 4096 * 4);
    assert_eq!(&raw[0..VAULT_HEADER_SIZE], &expected_header);

    let reopened = VaultConnection::open_existing(&vault_path, password)?;
    let count: i64 = reopened
        .conn()
        .query_row("SELECT count(*) FROM vault_meta", [], |row| row.get(0))?;
    assert_eq!(count, 250);
    Ok(())
}

#[test]
fn unlock_backs_up_the_vault_before_a_schema_migration() -> Result<(), Box<dyn std::error::Error>> {
    use std::path::{Path, PathBuf};

    use finnca_core::StarterTemplate;
    use finnca_vault::{CreateVaultInput, VaultManager};

    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;
    let session = manager.create_vault(CreateVaultInput {
        name: "Migration Backup Vault".to_string(),
        password: "migration-pass-1".to_string(),
        confirm_password: "migration-pass-1".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;
    manager.lock_vault();

    // Simulate a vault created by an older application version.
    {
        let vault =
            VaultConnection::open_existing(Path::new(&session.file_path), "migration-pass-1")?;
        vault
            .conn()
            .pragma_update(None, "user_version", 3)
            .map_err(|err| format!("failed to pin old schema version: {err}"))?;
    }

    manager.unlock_vault(&session.vault_id, "migration-pass-1")?;

    let backup_path = PathBuf::from(format!("{}.pre-v3.bak", session.file_path));
    assert!(
        backup_path.is_file(),
        "expected pre-migration backup at {}",
        backup_path.display()
    );
    assert!(fs::metadata(&backup_path)?.len() > VAULT_HEADER_SIZE as u64);
    Ok(())
}

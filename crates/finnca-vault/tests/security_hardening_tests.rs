#![allow(missing_docs, clippy::unwrap_used)]

mod common;

use std::time::Duration;

use finnca_core::{FinncaError, QuickEntryKind, StarterTemplate};
use finnca_vault::{
    AccountFilter, CreateQuickEntryInput, CreateVaultInput, ExportFormat, VaultManager,
};
use tempfile::tempdir;

#[test]
fn create_vault_input_debug_redacts_passwords() {
    let secret = "UltraSecretPass!99";
    let input = CreateVaultInput {
        name: "Redacted Vault".to_string(),
        password: secret.to_string(),
        confirm_password: secret.to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    };
    let rendered = format!("{input:?}");
    assert!(rendered.contains("[REDACTED]"));
    assert!(!rendered.contains(secret));
}

#[cfg(unix)]
#[test]
fn vault_files_and_exports_enforce_owner_only_permissions_and_wal_truncation()
-> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempdir()?;
    let mut manager =
        VaultManager::with_kdf_params(dir.path().to_path_buf(), common::fast_test_kdf())?;
    let session = manager.create_vault(CreateVaultInput {
        name: "Hardened Vault".to_string(),
        password: "VaultPassword!2026".to_string(),
        confirm_password: "VaultPassword!2026".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    let vault_path = std::path::PathBuf::from(&session.file_path);
    let vaults_dir = vault_path.parent().unwrap();
    assert_eq!(
        std::fs::metadata(vaults_dir)?.permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        std::fs::metadata(&vault_path)?.permissions().mode() & 0o777,
        0o600
    );

    let accounts = manager.list_accounts(&AccountFilter::default())?;
    let cash = accounts
        .iter()
        .find(|a| a.path == "Assets:Cash")
        .unwrap()
        .id
        .clone();
    let dining = accounts
        .iter()
        .find(|a| a.path == "Expenses:Food")
        .unwrap()
        .id
        .clone();

    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-03-01".to_string(),
        description: "=SUM(1,2) suspicious memo".to_string(),
        payee: "@FormulaPayee".to_string(),
        from_account_id: cash,
        to_account_id: dining,
        amount_expression: "42.50".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: vec!["+urgent".to_string()],
        save_as_draft: false,
        reference_no: Some("-ref1".to_string()),
        idempotency_key: None,
    })?;

    let csv_path = dir.path().join("export.csv");
    manager.export_ledger(ExportFormat::Csv, &csv_path, |_| {})?;
    assert_eq!(
        std::fs::metadata(&csv_path)?.permissions().mode() & 0o777,
        0o600
    );

    let csv = std::fs::read_to_string(&csv_path)?;
    assert!(csv.contains("'=SUM(1,2) suspicious memo"));
    assert!(csv.contains("'@FormulaPayee"));
    assert!(csv.contains("'+urgent"));
    assert!(csv.contains("'-ref1"));
    assert!(csv.contains(",-42.50,"));
    assert!(!csv.contains(",'-42.50,"));

    manager.lock_vault();
    let wal_path = std::path::PathBuf::from(format!("{}-wal", vault_path.display()));
    if let Ok(wal_meta) = std::fs::metadata(&wal_path) {
        assert_eq!(wal_meta.len(), 0);
    }

    Ok(())
}

#[test]
fn failed_unlock_enforces_progressive_cooldown() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager =
        VaultManager::with_kdf_params(dir.path().to_path_buf(), common::fast_test_kdf())?;
    let session = manager.create_vault(CreateVaultInput {
        name: "Cooldown Vault".to_string(),
        password: "RightPassword!2026".to_string(),
        confirm_password: "RightPassword!2026".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;
    manager.lock_vault();

    for _ in 0..3 {
        let err = manager
            .unlock_vault(&session.vault_id, "wrong-password")
            .unwrap_err();
        assert!(matches!(err, FinncaError::InvalidPassphrase));
    }

    let immediate = manager
        .unlock_vault(&session.vault_id, "RightPassword!2026")
        .unwrap_err();
    assert!(matches!(
        immediate,
        FinncaError::StorageError { ref message } if message.contains("Too many failed unlock attempts")
    ));

    std::thread::sleep(Duration::from_millis(550));
    let after_cooldown = manager.unlock_vault(&session.vault_id, "RightPassword!2026")?;
    assert_eq!(after_cooldown.vault_id, session.vault_id);
    Ok(())
}

#[test]
fn export_destination_cannot_overwrite_the_active_vault_file()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager =
        VaultManager::with_kdf_params(dir.path().to_path_buf(), common::fast_test_kdf())?;
    let session = manager.create_vault(CreateVaultInput {
        name: "Export Guard Vault".to_string(),
        password: "ExportGuard!2026".to_string(),
        confirm_password: "ExportGuard!2026".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    let vault_path = std::path::PathBuf::from(&session.file_path);

    for err in [
        manager
            .export_ledger(ExportFormat::Csv, &vault_path, |_| {})
            .unwrap_err(),
        manager
            .export_ledger_range(ExportFormat::Json, &vault_path, None, None, |_| {})
            .unwrap_err(),
    ] {
        assert!(matches!(
            err,
            FinncaError::StorageError { ref message }
                if message.contains("cannot overwrite the active vault")
        ));
    }

    // The encrypted vault must remain intact and unlockable.
    let original_len = std::fs::metadata(&vault_path)?.len();
    assert!(original_len > 64);
    manager.lock_vault();
    manager.unlock_vault(&session.vault_id, "ExportGuard!2026")?;
    Ok(())
}

#[test]
fn idempotency_key_replay_returns_original_entry_and_rejects_a_different_request()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager =
        VaultManager::with_kdf_params(dir.path().to_path_buf(), common::fast_test_kdf())?;
    manager.create_vault(CreateVaultInput {
        name: "Idempotency Vault".to_string(),
        password: "Idempotency!2026".to_string(),
        confirm_password: "Idempotency!2026".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    let accounts = manager.list_accounts(&AccountFilter::default())?;
    let cash = accounts
        .iter()
        .find(|a| a.path == "Assets:Cash")
        .unwrap()
        .id
        .clone();
    let dining = accounts
        .iter()
        .find(|a| a.path == "Expenses:Food")
        .unwrap()
        .id
        .clone();

    let mut input = CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-05-01".to_string(),
        description: "Idempotent lunch".to_string(),
        payee: "Cafe".to_string(),
        from_account_id: cash,
        to_account_id: dining,
        amount_expression: "10.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: Some("lunch-2026-05-01".to_string()),
    };

    let first = manager.create_quick_entry(input.clone())?;
    let replay = manager.create_quick_entry(input.clone())?;
    assert_eq!(first.id, replay.id);

    input.amount_expression = "20.00".to_string();
    let conflict = manager.create_quick_entry(input);
    assert!(matches!(
        conflict,
        Err(FinncaError::StorageError { ref message })
            if message.contains("already used for a different request")
    ));
    Ok(())
}

#[test]
fn export_handles_more_than_five_hundred_tagged_entries() -> Result<(), Box<dyn std::error::Error>>
{
    let dir = tempdir()?;
    let mut manager =
        VaultManager::with_kdf_params(dir.path().to_path_buf(), common::fast_test_kdf())?;
    manager.create_vault(CreateVaultInput {
        name: "Chunked Tags Vault".to_string(),
        password: "ChunkPassword!2026".to_string(),
        confirm_password: "ChunkPassword!2026".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    let accounts = manager.list_accounts(&AccountFilter::default())?;
    let cash = accounts
        .iter()
        .find(|a| a.path == "Assets:Cash")
        .unwrap()
        .id
        .clone();
    let dining = accounts
        .iter()
        .find(|a| a.path == "Expenses:Food")
        .unwrap()
        .id
        .clone();

    for idx in 0..550 {
        manager.create_quick_entry(CreateQuickEntryInput {
            kind: QuickEntryKind::Expense,
            entry_date: "2026-04-01".to_string(),
            description: format!("Item {idx}"),
            payee: "Cafe".to_string(),
            from_account_id: cash.clone(),
            to_account_id: dining.clone(),
            amount_expression: "1.25".to_string(),
            currency_code: None,
            target_amount_expression: None,
            fx_rate_decimal: None,
            tags: vec!["coffee".to_string()],
            save_as_draft: false,
            reference_no: None,
            idempotency_key: None,
        })?;
    }

    let csv_path = dir.path().join("chunked.csv");
    manager.export_ledger(ExportFormat::Csv, &csv_path, |_| {})?;
    let line_count = std::fs::read_to_string(&csv_path)?.lines().count();
    assert!(line_count > 550 * 2);
    Ok(())
}

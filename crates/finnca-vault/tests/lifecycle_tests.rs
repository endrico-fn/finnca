use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

mod common;
use common::fast_test_kdf;
use finnca_core::{FinncaError, StarterTemplate, iso4217_catalog};
use finnca_vault::{
    AccountingPolicy, AnimationLevel, CreateVaultInput, EntryMode, SessionWatchdog, UiDensity,
    VaultManager, VaultSettings, VaultSummary, WatchdogLockCause,
};
use tempfile::tempdir;

fn assert_specta_type<T: specta::Type>() {}

fn count_finnca_files(dir: &Path) -> Result<usize, std::io::Error> {
    if !dir.exists() {
        return Ok(0);
    }
    let mut count = 0_usize;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.path().extension().and_then(|ext| ext.to_str()) == Some("finnca") {
            count += 1;
        }
    }
    Ok(count)
}

#[test]
fn ipc_dtos_implement_specta_contracts() {
    assert_specta_type::<VaultSummary>();
    assert_specta_type::<AccountingPolicy>();
    assert_specta_type::<EntryMode>();
    assert_specta_type::<UiDensity>();
    assert_specta_type::<AnimationLevel>();
    assert_specta_type::<VaultSettings>();
    assert_specta_type::<CreateVaultInput>();
    assert_specta_type::<finnca_vault::VaultSessionInfo>();
}

#[test]
fn create_and_unlock_vault_with_minimal_starter() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;

    let locked_currencies = manager.list_currencies()?;
    assert_eq!(locked_currencies.len(), iso4217_catalog().len());

    let password = "correct-horse-battery-staple";
    let session = manager.create_vault(CreateVaultInput {
        name: "Main Personal Vault".to_string(),
        password: password.to_string(),
        confirm_password: password.to_string(),
        base_currency: "idr".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    assert_eq!(session.account_count, 29);
    assert_eq!(session.base_currency, "IDR");
    assert_eq!(session.vault_name, "Main Personal Vault");
    assert_eq!(session.timeout_seconds, 900);
    assert!(manager.is_unlocked());
    assert_eq!(manager.active_vault_id(), Some(session.vault_id.as_str()));

    manager.lock_vault();
    assert!(!manager.is_unlocked());
    assert_eq!(manager.active_vault_id(), None);
    assert!(matches!(
        manager.get_settings(),
        Err(FinncaError::VaultLocked)
    ));
    assert!(matches!(
        manager.audit_integrity(),
        Err(FinncaError::VaultLocked)
    ));

    let registry_raw = fs::read_to_string(dir.path().join("registry.json"))?;
    assert!(!registry_raw.contains(password));

    let unlocked = manager.unlock_vault(&session.vault_id, password)?;
    assert_eq!(unlocked.vault_id, session.vault_id);
    assert_eq!(unlocked.account_count, 29);
    assert!(manager.is_unlocked());

    let settings = manager.get_settings()?;
    assert_eq!(settings.base_currency, "IDR");
    assert_eq!(settings.fiscal_year_start_month, 1);
    assert_eq!(
        settings.accounting_policy,
        AccountingPolicy::FlexiblePersonal
    );
    assert_eq!(settings.date_format, "YYYY-MM-DD");
    assert_eq!(settings.default_entry_mode, EntryMode::Quick);
    assert_eq!(settings.timeout_seconds, 900);
    assert!(!settings.lock_on_minimize);
    assert!(settings.lock_on_suspend);
    assert_eq!(settings.density, UiDensity::Compact);
    assert_eq!(settings.animation_level, AnimationLevel::Full);
    assert!(!settings.privacy_mode_default);
    assert_eq!(settings.lock_before_date, None);

    let report = manager.audit_integrity()?;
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

    Ok(())
}

#[test]
fn create_vault_with_empty_ledger_creates_zero_accounts() -> Result<(), Box<dyn std::error::Error>>
{
    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;

    let session = manager.create_vault(CreateVaultInput {
        name: "Blank Ledger".to_string(),
        password: "strong-password-123".to_string(),
        confirm_password: "strong-password-123".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::EmptyLedger,
        custom_dir: None,
    })?;

    assert_eq!(session.account_count, 0);
    assert_eq!(session.base_currency, "USD");
    Ok(())
}

#[test]
fn create_vault_rejects_mismatched_or_short_password() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;

    let mismatched = manager.create_vault(CreateVaultInput {
        name: "Mismatch".to_string(),
        password: "valid-password-1".to_string(),
        confirm_password: "valid-password-2".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    });
    assert!(matches!(
        mismatched,
        Err(FinncaError::InvalidPassword { .. })
    ));

    let short = manager.create_vault(CreateVaultInput {
        name: "Short".to_string(),
        password: "short77".to_string(),
        confirm_password: "short77".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    });
    assert!(matches!(short, Err(FinncaError::InvalidPassword { .. })));

    assert_eq!(count_finnca_files(&dir.path().join("vaults"))?, 0);
    assert_eq!(manager.list_vaults()?, []);
    Ok(())
}

#[test]
fn delete_vault_requires_valid_password_and_name_match() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;

    let password = "delete-guard-password";
    let session = manager.create_vault(CreateVaultInput {
        name: "Business Vault".to_string(),
        password: password.to_string(),
        confirm_password: password.to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;
    let vault_path = Path::new(&session.file_path).to_path_buf();
    assert!(vault_path.is_file());

    let wrong_pw = manager.delete_vault(&session.vault_id, "wrong-password", "Business Vault");
    assert!(matches!(wrong_pw, Err(FinncaError::InvalidPassphrase)));
    assert!(vault_path.is_file());

    let wrong_name = manager.delete_vault(&session.vault_id, password, "Wrong Name");
    assert!(wrong_name.is_err());
    assert!(vault_path.is_file());

    manager.delete_vault(&session.vault_id, password, "Business Vault")?;
    assert!(!vault_path.exists());
    assert!(!manager.is_unlocked());
    assert_eq!(manager.list_vaults()?, []);
    Ok(())
}

#[test]
fn missing_vault_file_reports_gracefully() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;

    let password = "missing-file-password";
    let session = manager.create_vault(CreateVaultInput {
        name: "Ephemeral".to_string(),
        password: password.to_string(),
        confirm_password: password.to_string(),
        base_currency: "IDR".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;
    manager.lock_vault();

    fs::remove_file(&session.file_path)?;

    let summaries = manager.list_vaults()?;
    assert_eq!(summaries.len(), 1);
    assert!(!summaries[0].file_exists);

    let unlock_res = manager.unlock_vault(&session.vault_id, password);
    assert!(matches!(unlock_res, Err(FinncaError::StorageError { .. })));
    Ok(())
}

#[test]
fn rekey_and_register_existing_portable_vault() -> Result<(), Box<dyn std::error::Error>> {
    let dir_a = tempdir()?;
    let mut manager_a = VaultManager::with_kdf_params(dir_a.path().to_path_buf(), fast_test_kdf())?;

    let password_a = "alpha-passphrase-123";
    let password_b = "bravo-passphrase-456";
    let session_a = manager_a.create_vault(CreateVaultInput {
        name: "Portable Ledger".to_string(),
        password: password_a.to_string(),
        confirm_password: password_a.to_string(),
        base_currency: "SGD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    let mut custom_settings = manager_a.get_settings()?;
    custom_settings.accounting_policy = AccountingPolicy::StrictAudit;
    custom_settings.fiscal_year_start_month = 4;
    custom_settings.timeout_seconds = 300;
    custom_settings.lock_before_date = Some("2025-12-31".to_string());
    manager_a.update_settings(custom_settings.clone())?;

    assert!(matches!(
        manager_a.rekey_active_vault("wrong-current", password_b, password_b),
        Err(FinncaError::InvalidPassphrase)
    ));
    assert!(manager_a.is_unlocked());

    manager_a.rekey_active_vault(password_a, password_b, password_b)?;
    assert!(manager_a.is_unlocked());
    assert_eq!(
        manager_a.active_vault_id(),
        Some(session_a.vault_id.as_str())
    );
    assert!(!Path::new(&format!("{}.rekey.tmp", session_a.file_path)).exists());
    let rekeyed_report = manager_a.audit_integrity()?;
    assert!(rekeyed_report.cipher_ok);
    assert!(rekeyed_report.sqlite_ok);
    assert_eq!(manager_a.get_settings()?, custom_settings);
    manager_a.lock_vault();

    assert!(matches!(
        manager_a.unlock_vault(&session_a.vault_id, password_a),
        Err(FinncaError::InvalidPassphrase)
    ));
    let unlocked_b = manager_a.unlock_vault(&session_a.vault_id, password_b)?;
    assert_eq!(unlocked_b.base_currency, "SGD");
    manager_a.lock_vault();

    let dir_b = tempdir()?;
    let portable_copy = dir_b.path().join("copied-portable.finnca");
    fs::copy(&session_a.file_path, &portable_copy)?;

    let mut manager_b = VaultManager::with_kdf_params(dir_b.path().to_path_buf(), fast_test_kdf())?;
    let registered = manager_b.register_existing_vault(
        "Imported Portable".to_string(),
        portable_copy,
        password_b,
    )?;
    assert_eq!(registered.vault_name, "Imported Portable");
    assert_eq!(registered.base_currency, "SGD");
    assert_eq!(registered.account_count, 29);
    assert!(manager_b.is_unlocked());

    let imported_settings = manager_b.get_settings()?;
    assert_eq!(imported_settings, custom_settings);
    Ok(())
}

#[test]
fn switch_vault_and_settings_validation_behave_cleanly() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;

    let s1 = manager.create_vault(CreateVaultInput {
        name: "Vault One".to_string(),
        password: "password-one".to_string(),
        confirm_password: "password-one".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;
    let s2 = manager.create_vault(CreateVaultInput {
        name: "Vault Two".to_string(),
        password: "password-two".to_string(),
        confirm_password: "password-two".to_string(),
        base_currency: "IDR".to_string(),
        template: StarterTemplate::EmptyLedger,
        custom_dir: None,
    })?;

    let switched = manager.switch_vault(&s1.vault_id)?;
    assert_eq!(switched.id, s1.vault_id);
    assert!(switched.is_active);
    assert!(!manager.is_unlocked());

    let all = manager.list_vaults()?;
    assert_eq!(all.len(), 2);
    assert!(all.iter().any(|v| v.id == s1.vault_id && v.is_active));
    assert!(all.iter().any(|v| v.id == s2.vault_id && !v.is_active));

    manager.unlock_vault(&s1.vault_id, "password-one")?;
    let unlocked_currencies = manager.list_currencies()?;
    assert_eq!(unlocked_currencies.len(), iso4217_catalog().len());
    assert!(
        unlocked_currencies
            .windows(2)
            .all(|pair| pair[0].code <= pair[1].code)
    );

    let mut bad_month = manager.get_settings()?;
    bad_month.fiscal_year_start_month = 13;
    assert!(manager.update_settings(bad_month).is_err());

    let mut bad_currency = manager.get_settings()?;
    bad_currency.base_currency = "XYZ".to_string();
    assert!(matches!(
        manager.update_settings(bad_currency),
        Err(FinncaError::CurrencyNotFound { .. })
    ));

    manager.delete_vault(&s1.vault_id, "password-one", "Vault One")?;
    let remaining = manager.list_vaults()?;
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, s2.vault_id);
    assert!(remaining[0].is_active);
    Ok(())
}

#[tokio::test]
async fn watchdog_triggers_lock_after_idle_timeout() -> Result<(), Box<dyn std::error::Error>> {
    let mut watchdog = SessionWatchdog::new();
    let warning_count = Arc::new(AtomicU32::new(0));
    let last_warning_secs = Arc::new(AtomicU32::new(u32::MAX));
    let locked = Arc::new(AtomicBool::new(false));

    let warn_count_cb = Arc::clone(&warning_count);
    let warn_secs_cb = Arc::clone(&last_warning_secs);
    let locked_cb = Arc::clone(&locked);

    watchdog.start(
        Duration::from_millis(180),
        Duration::from_millis(80),
        false,
        move |remaining_secs| {
            warn_count_cb.fetch_add(1, Ordering::SeqCst);
            warn_secs_cb.store(remaining_secs, Ordering::SeqCst);
        },
        move |cause| {
            assert_eq!(cause, WatchdogLockCause::Timeout);
            locked_cb.store(true, Ordering::SeqCst);
        },
    );

    tokio::time::sleep(Duration::from_millis(70)).await;
    watchdog.heartbeat();

    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(
        !locked.load(Ordering::SeqCst),
        "watchdog locked early despite heartbeat at 70ms"
    );

    let deadline = tokio::time::Instant::now() + Duration::from_millis(500);
    while tokio::time::Instant::now() < deadline {
        if locked.load(Ordering::SeqCst) && warning_count.load(Ordering::SeqCst) > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    assert!(warning_count.load(Ordering::SeqCst) > 0);
    assert!(last_warning_secs.load(Ordering::SeqCst) <= 1);
    assert!(locked.load(Ordering::SeqCst));
    Ok(())
}

#[tokio::test]
async fn watchdog_zero_timeout_never_locks() {
    let mut watchdog = SessionWatchdog::new();
    let warned = Arc::new(AtomicBool::new(false));
    let locked = Arc::new(AtomicBool::new(false));

    let warned_cb = Arc::clone(&warned);
    let locked_cb = Arc::clone(&locked);
    watchdog.start(
        Duration::ZERO,
        Duration::from_millis(20),
        false,
        move |_| {
            warned_cb.store(true, Ordering::SeqCst);
        },
        move |cause| {
            assert_eq!(cause, WatchdogLockCause::Timeout);
            locked_cb.store(true, Ordering::SeqCst);
        },
    );

    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(!warned.load(Ordering::SeqCst));
    assert!(!locked.load(Ordering::SeqCst));
    watchdog.stop();
}

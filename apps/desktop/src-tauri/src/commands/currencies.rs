//! Currency catalog, custom currency, FX rate desk, and FX exposure IPC command handlers.

use finnca_core::{CurrencyDef, FinncaError};
use finnca_vault::{
    AddCustomCurrencyInput, FxExposureReport, FxRateFilter, FxRateRecord, RecordFxRateInput,
    VaultCurrencyItem,
};
use tauri::{AppHandle, State};

use crate::state::AppState;

use super::emit_ledger_mutated;

/// Lists active currencies from the unlocked vault, or the ISO-4217 catalog when locked.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if querying the unlocked currency table fails.
#[tauri::command]
pub async fn list_currencies(state: State<'_, AppState>) -> Result<Vec<CurrencyDef>, FinncaError> {
    state.run_vault(|manager| manager.list_currencies()).await
}

/// Lists all currencies in the active unlocked vault (active and inactive).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on query failure.
#[tauri::command]
pub async fn list_all_currencies(
    state: State<'_, AppState>,
) -> Result<Vec<VaultCurrencyItem>, FinncaError> {
    state
        .run_vault(|manager| manager.list_all_currencies())
        .await
}

/// Activates or deactivates a vault currency and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::CurrencyNotFound`] if missing, or
/// [`FinncaError::StorageError`] when disabling `base_currency` or a currency with postings.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn set_currency_active(
    app: AppHandle,
    state: State<'_, AppState>,
    code: String,
    active: bool,
) -> Result<VaultCurrencyItem, FinncaError> {
    let updated = state
        .run_vault(move |manager| manager.set_currency_active(&code, active))
        .await?;
    let kind = if active {
        "currency_activated"
    } else {
        "currency_deactivated"
    };
    emit_ledger_mutated(&app, Vec::new(), kind);
    Ok(updated)
}

/// Registers a custom currency in the active vault and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::InvalidAmount`] on bad exponent,
/// or [`FinncaError::StorageError`] on invalid code/name/symbol or duplicate code.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn add_custom_currency(
    app: AppHandle,
    state: State<'_, AppState>,
    input: AddCustomCurrencyInput,
) -> Result<VaultCurrencyItem, FinncaError> {
    let created = state
        .run_vault(move |manager| manager.add_custom_currency(&input))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "currency_added");
    Ok(created)
}

/// Records a manual FX rate snapshot and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`], [`FinncaError::CurrencyNotFound`],
/// [`FinncaError::InvalidFxRate`], or [`FinncaError::StorageError`].
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn record_fx_rate(
    app: AppHandle,
    state: State<'_, AppState>,
    input: RecordFxRateInput,
) -> Result<FxRateRecord, FinncaError> {
    let created = state
        .run_vault(move |manager| manager.record_fx_rate(&input))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "fx_rate_recorded");
    Ok(created)
}

/// Lists FX rate snapshots matching `filter`, excluding Draft-only transaction snapshots.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on query failure.
#[tauri::command]
pub async fn list_fx_rates(
    state: State<'_, AppState>,
    filter: FxRateFilter,
) -> Result<Vec<FxRateRecord>, FinncaError> {
    state
        .run_vault(move |manager| manager.list_fx_rates(&filter))
        .await
}

/// Deletes an unreferenced manual FX rate and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`], [`FinncaError::InvalidFxRate`], or [`FinncaError::StorageError`].
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_fx_rate(
    app: AppHandle,
    state: State<'_, AppState>,
    rate_id: String,
) -> Result<(), FinncaError> {
    state
        .run_vault(move |manager| manager.delete_fx_rate(&rate_id))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "fx_rate_deleted");
    Ok(())
}

/// Computes native and base-currency FX exposure across all active non-`Draft` ledger currencies.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`], [`FinncaError::CurrencyNotFound`],
/// [`FinncaError::InvalidFxRate`], or [`FinncaError::StorageError`].
#[tauri::command]
pub async fn get_fx_exposure(state: State<'_, AppState>) -> Result<FxExposureReport, FinncaError> {
    state.run_vault(|manager| manager.get_fx_exposure()).await
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use finnca_core::{FxRateType, StarterTemplate};
    use finnca_vault::crypto::KdfParams;
    use finnca_vault::{AddCustomCurrencyInput, CreateVaultInput, RecordFxRateInput, VaultManager};
    use tauri_specta::{Builder, Event, collect_events};
    use tempfile::tempdir;

    use crate::commands::emit_ledger_mutated;
    use crate::events::{LedgerMutated, SessionTimeoutWarning, VaultLocked};
    use crate::state::AppState;

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn currency_fx_mutations_and_reports_roundtrip_over_app_state()
    -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let manager =
            VaultManager::with_kdf_params(dir.path().to_path_buf(), KdfParams::fast_for_tests())?;
        let state = AppState::from_manager(manager);

        let app = tauri::test::mock_app();
        let specta = Builder::<tauri::test::MockRuntime>::new().events(collect_events![
            VaultLocked,
            SessionTimeoutWarning,
            LedgerMutated,
        ]);
        specta.mount_events(&app)?;

        let captured = Arc::new(Mutex::new(Vec::<LedgerMutated>::new()));
        let captured_ref = Arc::clone(&captured);
        LedgerMutated::listen(&app, move |event| {
            if let Ok(mut guard) = captured_ref.lock() {
                guard.push(event.payload);
            }
        });

        state
            .run_vault(|mgr| {
                mgr.create_vault(CreateVaultInput {
                    name: "FX IPC Test".to_string(),
                    password: "correct-horse-battery".to_string(),
                    confirm_password: "correct-horse-battery".to_string(),
                    base_currency: "USD".to_string(),
                    template: StarterTemplate::StandardUniversal,
                    custom_dir: None,
                })
            })
            .await?;

        let added = state
            .run_vault(|mgr| {
                mgr.add_custom_currency(&AddCustomCurrencyInput {
                    code: "XAU".to_string(),
                    name: "Gold Ounce".to_string(),
                    symbol: "XAU".to_string(),
                    exponent: 4,
                })
            })
            .await?;
        assert_eq!(added.code, "XAU");
        emit_ledger_mutated(app.handle(), Vec::new(), "currency_added");

        let recorded = state
            .run_vault(|mgr| {
                mgr.record_fx_rate(&RecordFxRateInput {
                    from_currency: "XAU".to_string(),
                    to_currency: "USD".to_string(),
                    rate_decimal: "2750.00".to_string(),
                    rate_type: FxRateType::Spot,
                    observed_at: "2026-03-01".to_string(),
                })
            })
            .await?;
        emit_ledger_mutated(app.handle(), Vec::new(), "fx_rate_recorded");

        let overview = state
            .run_vault(|mgr| mgr.get_overview_metrics(Some("2026-03-31")))
            .await?;
        assert_eq!(overview.base_currency, "USD");
        assert_eq!(overview.net_worth_minor, 0);

        let tb = state
            .run_vault(|mgr| mgr.get_trial_balance("2026-03-31"))
            .await?;
        assert!(tb.all_balanced);

        let rate_id = recorded.id;
        state
            .run_vault(move |mgr| mgr.delete_fx_rate(&rate_id))
            .await?;
        emit_ledger_mutated(app.handle(), Vec::new(), "fx_rate_deleted");

        let events = captured
            .lock()
            .map_err(|_| "captured lock poisoned")?
            .clone();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].mutation_kind, "currency_added");
        assert_eq!(events[1].mutation_kind, "fx_rate_recorded");
        assert_eq!(events[2].mutation_kind, "fx_rate_deleted");

        Ok(())
    }
}

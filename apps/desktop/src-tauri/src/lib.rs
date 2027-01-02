//! Tauri v2 desktop host and typed IPC boundary for Finnca.

pub mod commands;
pub mod events;
pub mod linux;
pub mod logging;
pub mod single_instance;
pub mod state;
pub mod suspend;
pub mod window_state;

use std::path::Path;

use finnca_vault::VaultPaths;
use specta_typescript::Typescript;
use tauri::{Manager, WindowEvent};
use tauri_specta::{Builder, ErrorHandlingMode, collect_commands, collect_events};

use crate::state::AppState;
use crate::window_state::WindowStateTracker;

/// Builds the typed `tauri-specta` command and event registry for the desktop runtime.
#[must_use]
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::vault::list_vaults,
            commands::vault::create_vault,
            commands::vault::register_existing_vault,
            commands::vault::unlock_vault,
            commands::vault::lock_vault,
            commands::vault::switch_vault,
            commands::vault::delete_vault,
            commands::vault::rekey_vault,
            commands::vault::rename_vault,
            commands::vault::heartbeat_activity,
            commands::vault::audit_vault_integrity,
            commands::vault::list_audit_logs,
            commands::vault::get_vault_telemetry,
            commands::currencies::list_currencies,
            commands::currencies::list_all_currencies,
            commands::currencies::set_currency_active,
            commands::currencies::add_custom_currency,
            commands::currencies::record_fx_rate,
            commands::currencies::list_fx_rates,
            commands::currencies::delete_fx_rate,
            commands::currencies::get_fx_exposure,
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::accounts::list_accounts,
            commands::accounts::get_account_detail,
            commands::accounts::get_account_register,
            commands::accounts::create_account,
            commands::accounts::update_account,
            commands::accounts::archive_account,
            commands::accounts::delete_account,
            commands::dialog::pick_open_file,
            commands::dialog::pick_save_file,
            commands::dialog::pick_folder,
            commands::ledger::query_entries,
            commands::ledger::get_entry,
            commands::ledger::create_quick_entry,
            commands::ledger::create_split_entry,
            commands::ledger::update_entry,
            commands::ledger::reverse_entry,
            commands::ledger::post_draft_entry,
            commands::ledger::update_posting_reconcile_state,
            commands::ledger::delete_entry,
            commands::ledger::list_tags,
            commands::ledger::update_tag,
            commands::ledger::merge_tags,
            commands::ledger::delete_tag,
            commands::ledger::list_payees,
            commands::ledger::bulk_post_drafts,
            commands::ledger::bulk_tag_entries,
            commands::ledger::evaluate_amount_expression,
            commands::reports::get_overview_metrics,
            commands::reports::get_overview_metrics_for_range,
            commands::reports::get_net_worth_series,
            commands::reports::get_cashflow_series,
            commands::reports::get_income_statement,
            commands::reports::get_income_statement_filtered,
            commands::reports::get_balance_sheet,
            commands::reports::get_cash_flow_statement,
            commands::reports::get_cash_flow_statement_filtered,
            commands::reports::get_trial_balance,
            commands::reports::get_visual_analytics,
            commands::reports::get_visual_analytics_filtered,
            commands::reports::get_multi_period_income_statement,
            commands::planning::list_budgets,
            commands::planning::upsert_budget,
            commands::planning::delete_budget,
            commands::planning::list_scheduled,
            commands::planning::upsert_scheduled,
            commands::planning::delete_scheduled,
            commands::planning::post_scheduled_now,
            commands::planning::skip_scheduled,
            commands::reconciliation::get_reconciliation_session,
            commands::reconciliation::complete_reconciliation,
            commands::reconciliation::list_reconciliations,
            commands::reconciliation::undo_reconciliation,
            commands::rules::list_rules,
            commands::rules::upsert_rule,
            commands::rules::delete_rule,
            commands::portability::preview_import,
            commands::portability::execute_import,
            commands::portability::export_ledger,
            commands::portability::export_ledger_range,
            commands::portability::export_encrypted_backup,
            commands::portability::export_report_file,
        ])
        .events(collect_events![
            events::VaultLocked,
            events::SessionTimeoutWarning,
            events::LedgerMutated,
            events::ScheduledDueNotice,
        ])
        .error_handling(ErrorHandlingMode::Result)
        // `FinncaError::UnbalancedJournal.delta_minor` is `i64`, serialized as a JSON number.
        .dangerously_cast_bigints_to_number()
}

/// Launches the Finnca Tauri desktop application.
///
/// When `FINNCA_EXPORT_BINDINGS` is set in a debug build, regenerates
/// `apps/desktop/src/lib/bindings.ts` before starting the window.
///
/// # Panics
///
/// Panics if `FINNCA_EXPORT_BINDINGS` is set and TypeScript binding export fails, the OS
/// application data directory cannot be resolved, vault state initialization fails, or the Tauri
/// runtime exits with an error.
pub fn run() {
    let builder = specta_builder();

    #[cfg(debug_assertions)]
    if std::env::var_os("FINNCA_EXPORT_BINDINGS").is_some() {
        let bindings_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/bindings.ts");
        builder
            .export(Typescript::default(), bindings_path)
            .expect("failed to export TypeScript IPC bindings");
    }

    tauri::Builder::default()
        .plugin(single_instance::build_single_instance_plugin())
        .plugin(tauri_plugin_process::init())
        .plugin(logging::build_log_plugin())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            log::info!("Finnca {} starting", env!("CARGO_PKG_VERSION"));

            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())
                .map_err(|err| {
                    let message = format!("failed to initialize updater plugin: {err}");
                    log::error!("{message}");
                    message
                })?;

            let paths = VaultPaths::resolve_os().map_err(|err| {
                let message = format!("failed to resolve OS storage directories: {err}");
                log::error!("{message}");
                message
            })?;
            log::debug!("Use config directory: {}", paths.config_dir.display());

            if let Ok(legacy_dir) = app.path().app_data_dir()
                && legacy_dir != paths.config_dir
            {
                paths
                    .migrate_legacy_registry_if_needed(&legacy_dir)
                    .map_err(|err| {
                        let message = format!("failed to migrate legacy vault registry: {err}");
                        log::error!("{message}");
                        message
                    })?;
            }

            let state = AppState::with_paths(paths.clone()).map_err(|err| {
                let message = format!("failed to initialize vault manager: {err}");
                log::error!("{message}");
                message
            })?;
            let window_tracker = WindowStateTracker::new(paths.window_state_file());
            app.manage(state);
            app.manage(window_tracker);
            builder.mount_events(app)?;
            suspend::start_power_monitor(app.handle().clone());

            if let Some(main_window) = app.get_webview_window("main") {
                window_state::apply_startup_window_geometry(
                    &main_window,
                    &paths.window_state_file(),
                );
                let _ = main_window.show();
            }

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Resized(_) => {
                if matches!(window.is_minimized(), Ok(true)) {
                    if let Some(state) = window.try_state::<AppState>() {
                        state.lock_if_minimize_enabled(window.app_handle());
                    }
                    return;
                }
                if let Some(tracker) = window.try_state::<WindowStateTracker>()
                    && let Some(webview) = window.app_handle().get_webview_window(window.label())
                {
                    tracker.schedule_save(webview);
                }
            }
            WindowEvent::Moved(_) => {
                if matches!(window.is_minimized(), Ok(true)) {
                    return;
                }
                if let Some(tracker) = window.try_state::<WindowStateTracker>()
                    && let Some(webview) = window.app_handle().get_webview_window(window.label())
                {
                    tracker.schedule_save(webview);
                }
            }
            WindowEvent::CloseRequested { .. } => {
                if let Some(tracker) = window.try_state::<WindowStateTracker>()
                    && let Some(webview) = window.app_handle().get_webview_window(window.label())
                {
                    tracker.flush_now(&webview);
                }
                if let Some(state) = window.try_state::<AppState>() {
                    state.lock_on_close();
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running Finnca desktop application");
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use specta_typescript::Typescript;

    use super::specta_builder;

    const EXPECTED_BINDINGS: &[&str] = &[
        "listVaults",
        "createVault",
        "registerExistingVault",
        "unlockVault",
        "lockVault",
        "switchVault",
        "deleteVault",
        "rekeyVault",
        "heartbeatActivity",
        "auditVaultIntegrity",
        "listCurrencies",
        "listAllCurrencies",
        "setCurrencyActive",
        "addCustomCurrency",
        "recordFxRate",
        "listFxRates",
        "deleteFxRate",
        "getFxExposure",
        "getSettings",
        "updateSettings",
        "listAccounts",
        "getAccountDetail",
        "createAccount",
        "updateAccount",
        "archiveAccount",
        "deleteAccount",
        "pickOpenFile",
        "pickSaveFile",
        "pickFolder",
        "queryEntries",
        "getEntry",
        "createQuickEntry",
        "createSplitEntry",
        "updateEntry",
        "reverseEntry",
        "postDraftEntry",
        "updatePostingReconcileState",
        "deleteEntry",
        "listTags",
        "evaluateAmountExpression",
        "getOverviewMetrics",
        "getNetWorthSeries",
        "getCashflowSeries",
        "getIncomeStatement",
        "getBalanceSheet",
        "getCashFlowStatement",
        "getTrialBalance",
        "getVisualAnalytics",
        "listBudgets",
        "upsertBudget",
        "deleteBudget",
        "listScheduled",
        "upsertScheduled",
        "deleteScheduled",
        "postScheduledNow",
        "skipScheduled",
        "getReconciliationSession",
        "completeReconciliation",
        "listReconciliations",
        "listRules",
        "upsertRule",
        "deleteRule",
        "previewImport",
        "executeImport",
        "exportLedger",
        "exportEncryptedBackup",
        "exportReportFile",
        "VaultCurrencyItem",
        "FxRateRecord",
        "FxExposureReport",
        "OverviewMetrics",
        "NetWorthSeries",
        "CashflowSeries",
        "IncomeStatementReport",
        "BalanceSheetReport",
        "CashFlowStatementReport",
        "TrialBalanceReport",
        "VisualAnalyticsReport",
        "EvaluatedExpression",
        "BudgetProgressItem",
        "ScheduledEntryItem",
        "ReconciliationSession",
        "ReconciliationRecord",
        "AutomationRuleItem",
        "ImportPreviewResult",
        "ImportProgress",
        "ImportSummary",
        "ExportProgress",
        "ExportSummary",
        "BackupSummary",
        "FileFilterSpec",
        "FileDialogOptions",
        "AccountInUse",
        "getAccountRegister",
        "AccountRegisterResponse",
        "trialBalanceOk",
        "driftCurrencies",
        "vaultLocked",
        "sessionTimeoutWarning",
        "ledgerMutated",
        "scheduledDueNotice",
    ];

    #[test]
    fn exported_typescript_bindings_are_up_to_date() -> Result<(), Box<dyn std::error::Error>> {
        let committed_path = Path::new("../src/lib/bindings.ts");
        let out_dir = tempfile::tempdir()?;
        let generated_path = out_dir.path().join("bindings.ts");
        specta_builder().export(Typescript::default(), &generated_path)?;

        let generated = fs::read_to_string(&generated_path)?;
        for expected in EXPECTED_BINDINGS {
            assert!(
                generated.contains(expected),
                "expected '{expected}' in generated bindings.ts"
            );
        }

        if std::env::var_os("FINNCA_UPDATE_BINDINGS").is_some() {
            fs::write(committed_path, &generated)?;
        }

        let committed = fs::read_to_string(committed_path)?;
        assert_eq!(
            generated, committed,
            "bindings.ts is stale; regenerate it by running the app with FINNCA_EXPORT_BINDINGS=1"
        );

        Ok(())
    }
}

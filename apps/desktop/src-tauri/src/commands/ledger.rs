//! Double-entry ledger, tag catalog, reconciliation, and amount expression IPC handlers.

use finnca_core::{
    FinncaError, ReconcileState, evaluate_expression, format_minor_to_decimal,
    parse_decimal_to_minor,
};
use finnca_vault::{
    CreateQuickEntryInput, CreateSplitEntryInput, LedgerEntryDetail, LedgerQueryFilter,
    LedgerQueryPage, ReverseEntryInput, TagItem, UpdateEntryInput,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::state::AppState;

use super::{collect_unique_accounts, emit_ledger_mutated};

/// Evaluated arithmetic amount expression formatted for a currency's minor-unit exponent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct EvaluatedExpression {
    /// Normalized decimal string formatted to the requested currency exponent.
    pub formatted: String,
    /// Exact signed minor-unit integer equivalent of the evaluated expression.
    pub amount_minor: i64,
}

fn evaluate_amount_expression_sync(
    expression: &str,
    exponent: u8,
) -> Result<EvaluatedExpression, FinncaError> {
    let evaluated = evaluate_expression(expression)?;
    let amount_minor = parse_decimal_to_minor(&evaluated.to_string(), exponent)?;
    let _ = finnca_core::validate_safe_js_minor(amount_minor, expression)?;
    let formatted = format_minor_to_decimal(amount_minor, exponent);
    Ok(EvaluatedExpression {
        formatted,
        amount_minor,
    })
}

/// Queries paginated journal entry rows matching `filter`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates storage errors.
#[tauri::command]
pub async fn query_entries(
    state: State<'_, AppState>,
    filter: LedgerQueryFilter,
) -> Result<LedgerQueryPage, FinncaError> {
    state
        .run_vault(move |manager| manager.query_entries(&filter))
        .await
}

/// Fetches full journal entry details, postings, FX snapshots, and tags for `entry_id`.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::EntryNotFound`] if missing,
/// or propagates storage errors.
#[tauri::command]
pub async fn get_entry(
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<LedgerEntryDetail, FinncaError> {
    state
        .run_vault(move |manager| manager.get_entry(&entry_id))
        .await
}

/// Atomically creates a two-account quick journal entry and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates account, currency, FX,
/// period-lock, amount, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn create_quick_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateQuickEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let created = state
        .run_vault(move |manager| manager.create_quick_entry(input))
        .await?;
    emit_ledger_mutated(&app, collect_unique_accounts([&created]), "entry_created");
    Ok(created)
}

/// Atomically creates a multi-line split journal entry and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates account, currency, balance,
/// period-lock, amount, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn create_split_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateSplitEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let created = state
        .run_vault(move |manager| manager.create_split_entry(input))
        .await?;
    emit_ledger_mutated(&app, collect_unique_accounts([&created]), "entry_created");
    Ok(created)
}

/// Atomically updates an editable journal entry and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::EntryNotFound`] if missing,
/// [`FinncaError::ImmutableEntry`] if protected by policy or reconciled state, or propagates
/// validation, period-lock, balance, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn update_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpdateEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let (updated, affected_accounts) = state
        .run_vault(move |manager| {
            let prior = manager.get_entry(&input.id).ok();
            let updated = manager.update_entry(input)?;
            let affected = collect_unique_accounts(prior.iter().chain(std::iter::once(&updated)));
            Ok((updated, affected))
        })
        .await?;
    emit_ledger_mutated(&app, affected_accounts, "entry_updated");
    Ok(updated)
}

/// Creates a linked storno reversal entry and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::EntryNotFound`] if missing,
/// [`FinncaError::ImmutableEntry`] if not reversible, [`FinncaError::LockedPeriod`] if
/// `reversal_date` is locked, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn reverse_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    input: ReverseEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let reversed = state
        .run_vault(move |manager| manager.reverse_entry(input))
        .await?;
    emit_ledger_mutated(&app, collect_unique_accounts([&reversed]), "entry_reversed");
    Ok(reversed)
}

/// Transitions a balanced `Draft` entry to `Posted` and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::EntryNotFound`] if missing,
/// [`FinncaError::ImmutableEntry`] if not a draft, [`FinncaError::LockedPeriod`] if locked,
/// or balance/storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn post_draft_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<LedgerEntryDetail, FinncaError> {
    let posted = state
        .run_vault(move |manager| manager.post_draft_entry(&entry_id))
        .await?;
    emit_ledger_mutated(&app, collect_unique_accounts([&posted]), "entry_posted");
    Ok(posted)
}

/// Toggles postings between `Uncleared` and `Cleared` and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::ImmutableEntry`] if targeting
/// or modifying `Reconciled` postings, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn update_posting_reconcile_state(
    app: AppHandle,
    state: State<'_, AppState>,
    posting_ids: Vec<String>,
    state_value: ReconcileState,
) -> Result<Vec<String>, FinncaError> {
    let affected_accounts = state
        .run_vault(move |manager| manager.update_posting_reconcile_state(&posting_ids, state_value))
        .await?;
    emit_ledger_mutated(
        &app,
        affected_accounts.clone(),
        "postings_reconcile_updated",
    );
    Ok(affected_accounts)
}

/// Deletes an editable journal entry and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::EntryNotFound`] if missing,
/// [`FinncaError::ImmutableEntry`] if protected by policy or reconciled state, or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_entry(
    app: AppHandle,
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<Vec<String>, FinncaError> {
    let affected_accounts = state
        .run_vault(move |manager| manager.delete_entry(&entry_id))
        .await?;
    emit_ledger_mutated(&app, affected_accounts.clone(), "entry_deleted");
    Ok(affected_accounts)
}

/// Lists all tags stored in the active unlocked vault ordered alphabetically by name.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates storage errors.
#[tauri::command]
pub async fn list_tags(state: State<'_, AppState>) -> Result<Vec<TagItem>, FinncaError> {
    state.run_vault(|manager| manager.list_tags()).await
}

/// Renames an existing tag and optionally updates its accent color token, then emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if invalid or duplicate.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn update_tag(
    app: AppHandle,
    state: State<'_, AppState>,
    tag_id: String,
    name: String,
    color_token: Option<String>,
) -> Result<TagItem, FinncaError> {
    let updated = state
        .run_vault(move |manager| manager.update_tag(&tag_id, &name, color_token.as_deref()))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "tag_updated");
    Ok(updated)
}

/// Merges `source_tag_id` into `target_tag_id`, migrating entry tags and automation rules, then emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] if missing or identical.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn merge_tags(
    app: AppHandle,
    state: State<'_, AppState>,
    source_tag_id: String,
    target_tag_id: String,
) -> Result<(), FinncaError> {
    state
        .run_vault(move |manager| manager.merge_tags(&source_tag_id, &target_tag_id))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "tags_merged");
    Ok(())
}

/// Deletes a tag, clearing entry links and automation rule references, then emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or [`FinncaError::StorageError`] on missing tag or I/O errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn delete_tag(
    app: AppHandle,
    state: State<'_, AppState>,
    tag_id: String,
) -> Result<(), FinncaError> {
    state
        .run_vault(move |manager| manager.delete_tag(&tag_id))
        .await?;
    emit_ledger_mutated(&app, Vec::new(), "tag_deleted");
    Ok(())
}

/// Lists distinct payees from non-draft entries matching `search`, ranked by frequency and recency.
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, or propagates storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn list_payees(
    state: State<'_, AppState>,
    search: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<String>, FinncaError> {
    state
        .run_vault(move |manager| manager.list_payees(search.as_deref(), limit))
        .await
}

/// Atomically posts multiple `Draft` entries in a single transaction and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::EntryNotFound`],
/// [`FinncaError::ImmutableEntry`], [`FinncaError::LockedPeriod`], or balance/storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn bulk_post_drafts(
    app: AppHandle,
    state: State<'_, AppState>,
    entry_ids: Vec<String>,
) -> Result<Vec<String>, FinncaError> {
    let affected_accounts = state
        .run_vault(move |manager| manager.bulk_post_drafts(&entry_ids))
        .await?;
    if !affected_accounts.is_empty() {
        emit_ledger_mutated(&app, affected_accounts.clone(), "bulk_drafts_posted");
    }
    Ok(affected_accounts)
}

/// Atomically adds or replaces tags across multiple journal entries and emits [`LedgerMutated`](crate::events::LedgerMutated).
///
/// # Errors
///
/// Returns [`FinncaError::VaultLocked`] if locked, [`FinncaError::EntryNotFound`],
/// [`FinncaError::ImmutableEntry`], or storage errors.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn bulk_tag_entries(
    app: AppHandle,
    state: State<'_, AppState>,
    entry_ids: Vec<String>,
    tag_names: Vec<String>,
    replace_existing: bool,
) -> Result<Vec<String>, FinncaError> {
    let affected_accounts = state
        .run_vault(move |manager| {
            manager.bulk_tag_entries(&entry_ids, &tag_names, replace_existing)
        })
        .await?;
    if !affected_accounts.is_empty() {
        emit_ledger_mutated(&app, affected_accounts.clone(), "bulk_entries_tagged");
    }
    Ok(affected_accounts)
}

/// Safely evaluates an arithmetic amount expression and formats it for `exponent` (`0..=8`).
///
/// # Errors
///
/// Returns [`FinncaError::InvalidExpression`] on malformed syntax or division by zero, or
/// [`FinncaError::InvalidAmount`] if `exponent > 8`, precision exceeds `exponent`, or the result
/// overflows 64-bit minor units.
#[tauri::command]
#[allow(clippy::needless_pass_by_value, clippy::unused_async)]
pub async fn evaluate_amount_expression(
    expression: String,
    exponent: u8,
) -> Result<EvaluatedExpression, FinncaError> {
    evaluate_amount_expression_sync(&expression, exponent)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use finnca_core::QuickEntryKind;
    use finnca_core::{AccountType, FinncaError, JournalStatus, ReconcileState, StarterTemplate};
    use finnca_vault::EntryMode;
    use finnca_vault::crypto::KdfParams;
    use finnca_vault::{
        AccountFilter, CreateAccountInput, CreateQuickEntryInput, CreateSplitEntryInput,
        CreateVaultInput, LedgerEntryDetail, PostingDetail, SplitLineInput, VaultManager,
    };
    use tauri_specta::{Builder, Event, collect_events};
    use tempfile::tempdir;

    use crate::commands::{collect_unique_accounts, emit_ledger_mutated};
    use crate::events::{LedgerMutated, SessionTimeoutWarning, VaultLocked};
    use crate::state::AppState;

    use super::{EvaluatedExpression, evaluate_amount_expression_sync};

    fn make_posting(account_id: &str) -> PostingDetail {
        PostingDetail {
            id: format!("p-{account_id}"),
            account_id: account_id.to_string(),
            account_path: format!("Assets:{account_id}"),
            account_type: AccountType::Asset,
            is_system_account: false,
            currency_code: "USD".to_string(),
            symbol: "$".to_string(),
            exponent: 2,
            amount_minor: 100,
            memo: String::new(),
            reconcile_state: ReconcileState::Uncleared,
            fx_rate: None,
            sort_order: 0,
        }
    }

    fn make_entry_with_accounts(account_ids: &[&str]) -> LedgerEntryDetail {
        LedgerEntryDetail {
            id: "ent-1".to_string(),
            entry_date: "2026-01-15".to_string(),
            description: "Test".to_string(),
            payee: String::new(),
            status: JournalStatus::Posted,
            entry_mode: EntryMode::Quick,
            reference_no: String::new(),
            reversal_of_id: None,
            reversed_by_id: None,
            created_at: "2026-01-15T00:00:00Z".to_string(),
            updated_at: "2026-01-15T00:00:00Z".to_string(),
            tags: Vec::new(),
            postings: account_ids.iter().map(|id| make_posting(id)).collect(),
        }
    }

    #[test]
    fn evaluate_amount_expression_formats_valid_expressions_and_rejects_errors() {
        assert_eq!(
            evaluate_amount_expression_sync("45000 + 12500 * 2", 0),
            Ok(EvaluatedExpression {
                formatted: "70000".to_string(),
                amount_minor: 70_000,
            })
        );
        assert_eq!(
            evaluate_amount_expression_sync("(10 + 15.25) * 2", 2),
            Ok(EvaluatedExpression {
                formatted: "50.50".to_string(),
                amount_minor: 5_050,
            })
        );
        assert_eq!(
            evaluate_amount_expression_sync("-0.05", 2),
            Ok(EvaluatedExpression {
                formatted: "-0.05".to_string(),
                amount_minor: -5,
            })
        );

        assert!(matches!(
            evaluate_amount_expression_sync("10 / 0", 2),
            Err(FinncaError::InvalidExpression { .. })
        ));
        assert!(matches!(
            evaluate_amount_expression_sync("10 / 3", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            evaluate_amount_expression_sync("10", 9),
            Err(FinncaError::InvalidAmount { .. })
        ));
    }

    #[test]
    fn collect_unique_accounts_deduplicates_preserving_first_seen_order() {
        let prior = make_entry_with_accounts(&["acc-b", "acc-a", "acc-b"]);
        let updated = make_entry_with_accounts(&["acc-a", "acc-c"]);
        assert_eq!(
            collect_unique_accounts([&prior, &updated]),
            vec![
                "acc-b".to_string(),
                "acc-a".to_string(),
                "acc-c".to_string()
            ]
        );
    }

    async fn setup_test_vault_and_accounts(
        dir: &tempfile::TempDir,
    ) -> Result<
        (
            AppState,
            tauri::App<tauri::test::MockRuntime>,
            Arc<Mutex<Vec<LedgerMutated>>>,
            String,
            String,
        ),
        Box<dyn std::error::Error>,
    > {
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
                    name: "IPC Test".to_string(),
                    password: "correct-horse-battery".to_string(),
                    confirm_password: "correct-horse-battery".to_string(),
                    base_currency: "USD".to_string(),
                    template: StarterTemplate::StandardUniversal,
                    custom_dir: None,
                })
            })
            .await?;

        let checking = state
            .run_vault(|mgr| {
                mgr.create_account(CreateAccountInput {
                    path: "Assets:Bank:TestChecking".to_string(),
                    currency_code: Some("USD".to_string()),
                    description: "Checking".to_string(),
                    opening_balance_expression: None,
                    opening_balance_date: None,
                    opening_balance_currency: None,
                    is_placeholder: false,
                    cash_flow_activity: None,
                    is_cash_equivalent: None,
                })
            })
            .await?;
        emit_ledger_mutated(app.handle(), vec![checking.id.clone()], "account_created");

        let accounts = state
            .run_vault(|mgr| mgr.list_accounts(&AccountFilter::default()))
            .await?;
        let expense = accounts
            .iter()
            .find(|acc| acc.account_type == AccountType::Expense)
            .ok_or("missing starter expense account")?
            .clone();

        Ok((state, app, captured, checking.id, expense.id))
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ledger_mutated_broadcast_and_state_roundtrip() -> Result<(), Box<dyn std::error::Error>>
    {
        let dir = tempdir()?;
        let (state, app, captured, checking_id, expense_id) =
            setup_test_vault_and_accounts(&dir).await?;

        let quick = state
            .run_vault({
                let checking_id = checking_id.clone();
                let expense_id = expense_id.clone();
                move |mgr| {
                    mgr.create_quick_entry(CreateQuickEntryInput {
                        kind: QuickEntryKind::Expense,
                        entry_date: "2026-02-01".to_string(),
                        description: "Coffee".to_string(),
                        payee: "Roaster".to_string(),
                        from_account_id: checking_id,
                        to_account_id: expense_id,
                        amount_expression: "4.50".to_string(),
                        currency_code: None,
                        target_amount_expression: None,
                        fx_rate_decimal: None,
                        tags: vec!["Cafe".to_string()],
                        save_as_draft: false,
                        reference_no: None,
                        idempotency_key: None,
                    })
                }
            })
            .await?;
        emit_ledger_mutated(
            app.handle(),
            collect_unique_accounts([&quick]),
            "entry_created",
        );

        let split_draft = state
            .run_vault(move |mgr| {
                mgr.create_split_entry(CreateSplitEntryInput {
                    entry_date: "2026-02-02".to_string(),
                    description: "Lunch".to_string(),
                    payee: "Bistro".to_string(),
                    lines: vec![
                        SplitLineInput {
                            account_id: expense_id,
                            currency_code: "USD".to_string(),
                            debit_expression: Some("12.00".to_string()),
                            credit_expression: None,
                            memo: String::new(),
                        },
                        SplitLineInput {
                            account_id: checking_id,
                            currency_code: "USD".to_string(),
                            debit_expression: None,
                            credit_expression: Some("12.00".to_string()),
                            memo: String::new(),
                        },
                    ],
                    tags: Vec::new(),
                    save_as_draft: true,
                    reference_no: None,
                    idempotency_key: None,
                })
            })
            .await?;
        let draft_id = split_draft.id.clone();
        let posted = state
            .run_vault(move |mgr| mgr.post_draft_entry(&draft_id))
            .await?;
        emit_ledger_mutated(
            app.handle(),
            collect_unique_accounts([&posted]),
            "entry_posted",
        );

        let tags = state.run_vault(|mgr| mgr.list_tags()).await?;
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0].name, "Cafe");

        let events = captured
            .lock()
            .map_err(|_| "captured lock poisoned")?
            .clone();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].mutation_kind, "account_created");
        assert_eq!(events[1].mutation_kind, "entry_created");
        assert_eq!(events[2].mutation_kind, "entry_posted");

        Ok(())
    }

    #[test]
    fn evaluate_amount_expression_rejects_values_above_safe_js_minor() {
        let result = super::evaluate_amount_expression_sync("100000000000000.00", 2);
        assert!(matches!(result, Err(FinncaError::InvalidAmount { .. })));

        let ok = super::evaluate_amount_expression_sync("100 + 25.50", 2);
        assert!(ok.is_ok());
        assert_eq!(ok.ok().map(|v| v.amount_minor), Some(12_550));
    }
}

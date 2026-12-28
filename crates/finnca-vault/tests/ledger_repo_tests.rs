mod common;
use common::fast_test_kdf;
use finnca_core::{
    AccountType, FinncaError, FxRateType, JournalStatus, QuickEntryKind, ReconcileState,
    StarterTemplate,
};
use finnca_vault::repositories::accounts::{AccountFilter, CreateAccountInput, list_accounts};
use finnca_vault::repositories::ledger::{
    CreateQuickEntryInput, CreateSplitEntryInput, FxSnapshotInfo, LedgerEntryDetail,
    LedgerEntryRow, LedgerQueryFilter, LedgerQueryPage, PostingDetail, ReverseEntryInput,
    SplitLineInput, UpdateEntryInput, check_books_balanced,
};
use finnca_vault::repositories::tags::TagItem;
use finnca_vault::{AccountingPolicy, CreateVaultInput, EntryMode, IntegrityReport, VaultManager};
use rusqlite::params;
use tempfile::tempdir;
use uuid::Uuid;

fn assert_specta_type<T: specta::Type>() {}

fn assert_ledger_dtos_implement_specta() {
    assert_specta_type::<TagItem>();
    assert_specta_type::<FxSnapshotInfo>();
    assert_specta_type::<PostingDetail>();
    assert_specta_type::<LedgerEntryDetail>();
    assert_specta_type::<LedgerEntryRow>();
    assert_specta_type::<LedgerQueryFilter>();
    assert_specta_type::<LedgerQueryPage>();
    assert_specta_type::<CreateQuickEntryInput>();
    assert_specta_type::<SplitLineInput>();
    assert_specta_type::<CreateSplitEntryInput>();
    assert_specta_type::<UpdateEntryInput>();
    assert_specta_type::<ReverseEntryInput>();
    assert_specta_type::<IntegrityReport>();
}

fn setup_empty_vault(
    dir: &std::path::Path,
    base_currency: &str,
) -> Result<VaultManager, Box<dyn std::error::Error>> {
    let mut manager = VaultManager::with_kdf_params(dir.to_path_buf(), fast_test_kdf())?;
    manager.create_vault(CreateVaultInput {
        name: "Ledger Repo Test Vault".to_string(),
        password: "strong-test-password".to_string(),
        confirm_password: "strong-test-password".to_string(),
        base_currency: base_currency.to_string(),
        template: StarterTemplate::EmptyLedger,
        custom_dir: None,
    })?;
    Ok(manager)
}

fn create_acct(
    manager: &mut VaultManager,
    path: &str,
    currency_code: Option<&str>,
    description: &str,
) -> Result<String, Box<dyn std::error::Error>> {
    let item = manager.create_account(CreateAccountInput {
        path: path.to_string(),
        currency_code: currency_code.map(str::to_string),
        description: description.to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    Ok(item.id)
}

fn split_line(
    account_id: &str,
    currency_code: &str,
    debit_expression: Option<&str>,
    credit_expression: Option<&str>,
    memo: &str,
) -> SplitLineInput {
    SplitLineInput {
        account_id: account_id.to_string(),
        currency_code: currency_code.to_string(),
        debit_expression: debit_expression.map(str::to_string),
        credit_expression: credit_expression.map(str::to_string),
        memo: memo.to_string(),
    }
}

fn quick_expense(
    date: &str,
    description: &str,
    from_id: &str,
    to_id: &str,
    amount_expression: &str,
    save_as_draft: bool,
) -> CreateQuickEntryInput {
    CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: date.to_string(),
        description: description.to_string(),
        payee: String::new(),
        from_account_id: from_id.to_string(),
        to_account_id: to_id.to_string(),
        amount_expression: amount_expression.to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft,
        reference_no: None,
        idempotency_key: None,
    }
}

fn assert_fx_entry_postings_and_snapshot(
    fx_entry: &LedgerEntryDetail,
) -> Result<(), Box<dyn std::error::Error>> {
    assert_eq!(fx_entry.status, JournalStatus::Posted);
    assert_eq!(fx_entry.entry_mode, EntryMode::Quick);
    assert_eq!(fx_entry.reference_no, "WIRE-001");
    assert_eq!(fx_entry.postings.len(), 4);
    assert_eq!(fx_entry.tags.len(), 2);

    assert_eq!(fx_entry.postings[0].account_path, "Assets:Bank:USD");
    assert_eq!(fx_entry.postings[0].amount_minor, -10_000);
    assert!(!fx_entry.postings[0].is_system_account);

    assert_eq!(fx_entry.postings[1].account_path, "Trading:FX:USD");
    assert_eq!(fx_entry.postings[1].account_type, AccountType::Trading);
    assert!(fx_entry.postings[1].is_system_account);
    assert_eq!(fx_entry.postings[1].amount_minor, 10_000);

    assert_eq!(fx_entry.postings[2].account_path, "Trading:FX:IDR");
    assert_eq!(fx_entry.postings[2].account_type, AccountType::Trading);
    assert!(fx_entry.postings[2].is_system_account);
    assert_eq!(fx_entry.postings[2].amount_minor, -1_585_000);

    assert_eq!(fx_entry.postings[3].account_path, "Assets:Bank:IDR");
    assert_eq!(fx_entry.postings[3].amount_minor, 1_585_000);
    assert!(!fx_entry.postings[3].is_system_account);

    let fx_info = fx_entry.postings[0]
        .fx_rate
        .as_ref()
        .ok_or("expected fx_rate snapshot on FX posting")?;
    assert_eq!(fx_info.from_currency, "USD");
    assert_eq!(fx_info.to_currency, "IDR");
    assert_eq!(fx_info.rate_decimal, "15850");
    assert_eq!(fx_info.rate_type, FxRateType::Executed);
    assert_eq!(fx_info.observed_at, "2026-02-10");
    Ok(())
}

#[test]
fn create_quick_entry_cross_currency_provisions_trading_accounts_and_fx_snapshot()
-> Result<(), Box<dyn std::error::Error>> {
    assert_ledger_dtos_implement_specta();

    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let bank_usd = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"), "USD bank")?;
    let bank_idr = create_acct(&mut manager, "Assets:Bank:IDR", Some("IDR"), "IDR bank")?;
    let salary = create_acct(&mut manager, "Income:Salary", None, "Salary")?;

    let fx_entry = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-02-10".to_string(),
        description: "USD to IDR wire".to_string(),
        payee: "Wise".to_string(),
        from_account_id: bank_usd.clone(),
        to_account_id: bank_idr,
        amount_expression: "100.00".to_string(),
        currency_code: None,
        target_amount_expression: Some("1500000 + 85000".to_string()),
        fx_rate_decimal: None,
        tags: vec!["FX".to_string(), " fx ".to_string(), "Wire".to_string()],
        save_as_draft: false,
        reference_no: Some("WIRE-001".to_string()),
        idempotency_key: None,
    })?;
    assert_fx_entry_postings_and_snapshot(&fx_entry)?;

    let system_accounts = manager.list_accounts(&AccountFilter {
        include_system: true,
        ..AccountFilter::default()
    })?;
    assert!(
        system_accounts
            .iter()
            .any(|a| a.path == "Trading:FX:USD" && a.is_system)
    );
    assert!(
        system_accounts
            .iter()
            .any(|a| a.path == "Trading:FX:IDR" && a.is_system)
    );

    let draft_income = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-02-12".to_string(),
        description: "February payroll".to_string(),
        payee: "Acme Corp".to_string(),
        from_account_id: salary,
        to_account_id: bank_usd.clone(),
        amount_expression: "2500.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: vec!["Payroll".to_string()],
        save_as_draft: true,
        reference_no: None,
        idempotency_key: None,
    })?;
    assert_eq!(draft_income.status, JournalStatus::Draft);
    assert_eq!(
        manager.get_account_detail(&bank_usd, 10)?.account.balances[0].amount_minor,
        -10_000
    );

    let posted_income = manager.post_draft_entry(&draft_income.id)?;
    assert_eq!(posted_income.status, JournalStatus::Posted);
    assert!(matches!(
        manager.post_draft_entry(&posted_income.id),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert_eq!(
        manager.get_account_detail(&bank_usd, 10)?.account.balances[0].amount_minor,
        240_000
    );

    let page = manager.query_entries(&LedgerQueryFilter::default())?;
    assert!(page.books_balanced);
    assert_eq!(page.total_count, 2);
    let income_row = page
        .items
        .iter()
        .find(|row| row.id == posted_income.id)
        .ok_or("missing posted income row")?;
    assert_eq!(income_row.primary_amount_minor, 250_000);
    assert!(!income_row.is_multi_currency);

    let fx_row = page
        .items
        .iter()
        .find(|row| row.id == fx_entry.id)
        .ok_or("missing fx row")?;
    assert_eq!(
        fx_row.account_paths,
        vec!["Assets:Bank:USD".to_string(), "Assets:Bank:IDR".to_string()]
    );
    assert_eq!(fx_row.primary_currency, "USD");
    assert_eq!(fx_row.primary_amount_minor, -10_000);
    assert!(fx_row.is_multi_currency);

    let report = manager.audit_integrity()?;
    assert!(report.trial_balance_ok);
    assert_eq!(report.drift_currencies, Vec::<String>::new());

    assert_locked_vault_rejects(&mut manager);
    Ok(())
}

fn assert_locked_vault_rejects(manager: &mut VaultManager) {
    manager.lock_vault();
    assert!(matches!(
        manager.query_entries(&LedgerQueryFilter::default()),
        Err(FinncaError::VaultLocked)
    ));
    assert!(matches!(manager.list_tags(), Err(FinncaError::VaultLocked)));
    assert!(matches!(
        manager.list_accounts(&AccountFilter::default()),
        Err(FinncaError::VaultLocked)
    ));
}

fn assert_split_validation_errors(
    manager: &mut VaultManager,
    bca: &str,
    food: &str,
    archived: &str,
) {
    assert!(matches!(
        manager.create_split_entry(CreateSplitEntryInput {
            entry_date: "2026-02-16".to_string(),
            description: "Unbalanced".to_string(),
            payee: String::new(),
            lines: vec![
                split_line(bca, "IDR", None, Some("10000"), ""),
                split_line(food, "IDR", Some("9000"), None, ""),
            ],
            tags: Vec::new(),
            save_as_draft: false,
            reference_no: None,
            idempotency_key: None,
        }),
        Err(FinncaError::UnbalancedJournal { .. })
    ));

    assert!(matches!(
        manager.create_split_entry(CreateSplitEntryInput {
            entry_date: "2026-02-16".to_string(),
            description: "Archived".to_string(),
            payee: String::new(),
            lines: vec![
                split_line(bca, "IDR", None, Some("10000"), ""),
                split_line(archived, "IDR", Some("10000"), None, ""),
            ],
            tags: Vec::new(),
            save_as_draft: false,
            reference_no: None,
            idempotency_key: None,
        }),
        Err(FinncaError::AccountArchived { .. })
    ));

    assert!(matches!(
        manager.create_split_entry(CreateSplitEntryInput {
            entry_date: "2026-02-16".to_string(),
            description: "Both debit and credit".to_string(),
            payee: String::new(),
            lines: vec![
                split_line(bca, "IDR", Some("10000"), Some("10000"), ""),
                split_line(food, "IDR", Some("10000"), None, ""),
            ],
            tags: Vec::new(),
            save_as_draft: false,
            reference_no: None,
            idempotency_key: None,
        }),
        Err(FinncaError::InvalidAmount { .. })
    ));
}

#[test]
fn create_split_entry_and_idempotency_key() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "IDR")?;
    let bca = create_acct(&mut manager, "Assets:Bank:BCA", Some("IDR"), "BCA")?;
    let food = create_acct(&mut manager, "Expenses:Food", None, "Food")?;
    let tax = create_acct(&mut manager, "Expenses:Tax", None, "Tax")?;
    let archived = create_acct(&mut manager, "Expenses:Old", None, "Old")?;
    manager.archive_account(&archived, true)?;

    let split_input = CreateSplitEntryInput {
        entry_date: "2026-02-15".to_string(),
        description: "Team lunch with VAT".to_string(),
        payee: "Bistro".to_string(),
        lines: vec![
            split_line(&bca, "idr", None, Some("150000"), "Paid from BCA"),
            split_line(&food, "IDR", Some("100000"), None, "Food subtotal"),
            split_line(&tax, "IDR", Some("25000 + 25000"), None, "Service + VAT"),
        ],
        tags: vec![
            " Meals ".to_string(),
            "meals".to_string(),
            "   ".to_string(),
            "Business".to_string(),
        ],
        save_as_draft: false,
        reference_no: Some("INV-77".to_string()),
        idempotency_key: Some("split-idem-1".to_string()),
    };

    let created_first = manager.create_split_entry(split_input.clone())?;
    let created_retry = manager.create_split_entry(split_input)?;
    assert_eq!(created_first.id, created_retry.id);
    assert_eq!(created_first.entry_mode, EntryMode::Split);
    assert_eq!(created_first.postings.len(), 3);
    assert_eq!(created_first.tags.len(), 2);

    let bca_detail = manager.get_account_detail(&bca, 10)?;
    assert_eq!(bca_detail.account.posting_count, 1);
    assert_eq!(bca_detail.account.balances[0].amount_minor, -150_000);

    let mut quick_input = quick_expense("2026-02-16", "Coffee", &bca, &food, "35000", false);
    quick_input.payee = "Cafe".to_string();
    quick_input.tags = vec!["meals".to_string()];
    quick_input.idempotency_key = Some("quick-idem-1".to_string());
    let q1 = manager.create_quick_entry(quick_input.clone())?;
    let q2 = manager.create_quick_entry(quick_input)?;
    assert_eq!(q1.id, q2.id);

    let tags = manager.list_tags()?;
    let tag_names: Vec<&str> = tags.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(tag_names, vec!["Business", "Meals"]);

    assert_split_validation_errors(&mut manager, &bca, &food, &archived);
    Ok(())
}

#[test]
fn ledger_rejects_currency_mismatch_on_single_currency_account()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let cash_usd = create_acct(&mut manager, "Assets:Cash", Some("USD"), "USD cash")?;
    let travel = create_acct(&mut manager, "Expenses:Travel", None, "Travel")?;

    let mismatch = manager.create_split_entry(CreateSplitEntryInput {
        entry_date: "2026-02-18".to_string(),
        description: "Wrong currency on USD account".to_string(),
        payee: "Airline".to_string(),
        lines: vec![
            split_line(&cash_usd, "EUR", None, Some("50.00"), ""),
            split_line(&travel, "EUR", Some("50.00"), None, ""),
        ],
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    });
    assert!(matches!(
        mismatch,
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    let valid = manager.create_split_entry(CreateSplitEntryInput {
        entry_date: "2026-02-18".to_string(),
        description: "Flight".to_string(),
        payee: "Airline".to_string(),
        lines: vec![
            split_line(&cash_usd, "USD", None, Some("50.00"), ""),
            split_line(&travel, "USD", Some("50.00"), None, ""),
        ],
        tags: Vec::new(),
        save_as_draft: true,
        reference_no: None,
        idempotency_key: None,
    })?;

    let update_mismatch = manager.update_entry(UpdateEntryInput {
        id: valid.id,
        entry_date: "2026-02-18".to_string(),
        description: "Flight".to_string(),
        payee: "Airline".to_string(),
        reference_no: String::new(),
        lines: vec![
            split_line(&cash_usd, "EUR", None, Some("50.00"), ""),
            split_line(&travel, "EUR", Some("50.00"), None, ""),
        ],
        tags: Vec::new(),
    });
    assert!(matches!(
        update_mismatch,
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    Ok(())
}

#[test]
fn storno_reversal_links_mirror_entry_and_forbids_double_reversal()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let bank_usd = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"), "USD")?;
    let bank_idr = create_acct(&mut manager, "Assets:Bank:IDR", Some("IDR"), "IDR")?;
    let expense = create_acct(&mut manager, "Expenses:Software", None, "Software")?;

    let original = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-02-10".to_string(),
        description: "Erroneous FX transfer".to_string(),
        payee: "Wire".to_string(),
        from_account_id: bank_usd.clone(),
        to_account_id: bank_idr.clone(),
        amount_expression: "20.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: Some("16000".to_string()),
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: Some("REF-9".to_string()),
        idempotency_key: None,
    })?;

    let reversal = manager.reverse_entry(ReverseEntryInput {
        entry_id: original.id.clone(),
        reversal_date: "2026-02-11".to_string(),
        description: Some("Storno erroneous wire".to_string()),
    })?;

    assert_eq!(reversal.status, JournalStatus::Posted);
    assert_eq!(
        reversal.reversal_of_id.as_deref(),
        Some(original.id.as_str())
    );
    assert_eq!(reversal.reversed_by_id, None);
    assert_eq!(reversal.description, "Storno erroneous wire");
    assert_eq!(reversal.postings.len(), 4);
    for (orig_p, rev_p) in original.postings.iter().zip(reversal.postings.iter()) {
        assert_eq!(orig_p.account_id, rev_p.account_id);
        assert_eq!(orig_p.currency_code, rev_p.currency_code);
        assert_eq!(orig_p.amount_minor, -rev_p.amount_minor);
    }

    let reloaded_original = manager.get_entry(&original.id)?;
    assert_eq!(reloaded_original.status, JournalStatus::Reversed);
    assert_eq!(
        reloaded_original.reversed_by_id.as_deref(),
        Some(reversal.id.as_str())
    );
    assert_eq!(
        manager.get_account_detail(&bank_usd, 10)?.account.balances[0].amount_minor,
        0
    );
    assert_eq!(
        manager.get_account_detail(&bank_idr, 10)?.account.balances[0].amount_minor,
        0
    );
    assert!(manager.audit_integrity()?.trial_balance_ok);

    assert!(matches!(
        manager.reverse_entry(ReverseEntryInput {
            entry_id: original.id,
            reversal_date: "2026-02-12".to_string(),
            description: None,
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    let draft = manager.create_quick_entry(quick_expense(
        "2026-02-12",
        "Draft",
        &bank_usd,
        &expense,
        "10.00",
        true,
    ))?;
    assert!(matches!(
        manager.reverse_entry(ReverseEntryInput {
            entry_id: draft.id,
            reversal_date: "2026-02-12".to_string(),
            description: None,
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    assert_reversal_immutable_under_flexible_personal(
        &mut manager,
        &reversal.id,
        &bank_usd,
        &expense,
    )?;
    Ok(())
}

fn assert_reversal_immutable_under_flexible_personal(
    manager: &mut VaultManager,
    reversal_id: &str,
    bank_usd: &str,
    expense: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    assert_eq!(
        manager.get_settings()?.accounting_policy,
        AccountingPolicy::FlexiblePersonal
    );
    assert!(matches!(
        manager.update_entry(UpdateEntryInput {
            id: reversal_id.to_string(),
            entry_date: "2026-02-11".to_string(),
            description: "Mutated reversal".to_string(),
            payee: String::new(),
            reference_no: String::new(),
            lines: vec![
                split_line(bank_usd, "USD", None, Some("20.00"), ""),
                split_line(expense, "USD", Some("20.00"), None, ""),
            ],
            tags: Vec::new(),
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.delete_entry(reversal_id),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    Ok(())
}

fn verify_strict_audit_locks(
    manager: &mut VaultManager,
    posted_id: &str,
    cash: &str,
    food: &str,
) -> Result<String, Box<dyn std::error::Error>> {
    let mut strict = manager.get_settings()?;
    strict.accounting_policy = AccountingPolicy::StrictAudit;
    strict.lock_before_date = Some("2026-02-01".to_string());
    manager.update_settings(strict)?;

    assert!(matches!(
        manager.update_entry(UpdateEntryInput {
            id: posted_id.to_string(),
            entry_date: "2026-02-06".to_string(),
            description: "Blocked".to_string(),
            payee: String::new(),
            reference_no: String::new(),
            lines: vec![
                split_line(cash, "USD", None, Some("30.00"), ""),
                split_line(food, "USD", Some("30.00"), None, ""),
            ],
            tags: Vec::new(),
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.delete_entry(posted_id),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.create_quick_entry(quick_expense(
            "2026-01-31",
            "Locked period",
            cash,
            food,
            "10.00",
            false,
        )),
        Err(FinncaError::LockedPeriod { .. })
    ));
    assert!(matches!(
        manager.reverse_entry(ReverseEntryInput {
            entry_id: posted_id.to_string(),
            reversal_date: "2026-01-31".to_string(),
            description: None,
        }),
        Err(FinncaError::LockedPeriod { .. })
    ));

    let draft_entry = manager.create_quick_entry(quick_expense(
        "2026-02-10",
        "Editable draft",
        cash,
        food,
        "15.00",
        true,
    ))?;
    let mut moved_lock = manager.get_settings()?;
    moved_lock.lock_before_date = Some("2026-02-20".to_string());
    manager.update_settings(moved_lock)?;

    assert!(matches!(
        manager.post_draft_entry(&draft_entry.id),
        Err(FinncaError::LockedPeriod { .. })
    ));
    assert!(matches!(
        manager.update_entry(UpdateEntryInput {
            id: draft_entry.id.clone(),
            entry_date: "2026-02-25".to_string(),
            description: "Cannot move out of locked".to_string(),
            payee: String::new(),
            reference_no: String::new(),
            lines: vec![
                split_line(cash, "USD", None, Some("15.00"), ""),
                split_line(food, "USD", Some("15.00"), None, ""),
            ],
            tags: Vec::new(),
        }),
        Err(FinncaError::LockedPeriod { .. })
    ));

    Ok(draft_entry.id)
}

fn verify_reconciled_and_trial_balance_guards(
    manager: &mut VaultManager,
    posted_id: &str,
    reconciled_posting_id: &str,
    draft_id: &str,
    cash: &str,
    food: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut flexible = manager.get_settings()?;
    flexible.accounting_policy = AccountingPolicy::FlexiblePersonal;
    manager.update_settings(flexible)?;

    let updated_rows = manager.active_connection()?.conn().execute(
        "UPDATE postings SET reconcile_state = 'Reconciled' WHERE id = ?1",
        params![reconciled_posting_id],
    )?;
    assert_eq!(updated_rows, 1);

    assert!(matches!(
        manager.update_posting_reconcile_state(
            &[reconciled_posting_id.to_string()],
            ReconcileState::Cleared,
        ),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.update_entry(UpdateEntryInput {
            id: posted_id.to_string(),
            entry_date: "2026-02-06".to_string(),
            description: "Reconciled block".to_string(),
            payee: String::new(),
            reference_no: String::new(),
            lines: vec![
                split_line(cash, "USD", None, Some("30.00"), ""),
                split_line(food, "USD", Some("30.00"), None, ""),
            ],
            tags: Vec::new(),
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.delete_entry(posted_id),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    let mut unlocked = manager.get_settings()?;
    unlocked.lock_before_date = None;
    manager.update_settings(unlocked)?;
    let deleted_accounts = manager.delete_entry(draft_id)?;
    assert_eq!(deleted_accounts.len(), 2);
    assert!(matches!(
        manager.get_entry(draft_id),
        Err(FinncaError::EntryNotFound { .. })
    ));

    let bad_entry_id = Uuid::now_v7().to_string();
    let conn = manager.active_connection()?.conn();
    // Simulate legacy corrupted data by bypassing the balance guard trigger on this test connection.
    conn.execute_batch("DROP TRIGGER trg_journal_entries_require_balanced_post;")?;
    conn.execute(
        "INSERT INTO journal_entries (id, entry_date, description, payee, status, entry_mode, reference_no, created_at, updated_at)
         VALUES (?1, '2026-02-22', 'Corrupted imbalance', '', 'Draft', 'Split', '', '2026-02-22T00:00:00Z', '2026-02-22T00:00:00Z')",
        params![bad_entry_id],
    )?;
    conn.execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
         VALUES (?1, ?2, ?3, 'USD', 500, '', 'Uncleared', 0)",
        params![Uuid::now_v7().to_string(), bad_entry_id, cash],
    )?;
    conn.execute(
        "UPDATE journal_entries SET status = 'Posted' WHERE id = ?1",
        params![bad_entry_id],
    )?;

    let report = manager.audit_integrity()?;
    assert!(!report.trial_balance_ok);
    assert_eq!(report.drift_currencies, vec!["USD".to_string()]);
    let (balanced, unbalanced_ccy) = check_books_balanced(conn)?;
    assert!(!balanced);
    assert_eq!(unbalanced_ccy, vec!["USD".to_string()]);
    assert!(
        !manager
            .query_entries(&LedgerQueryFilter::default())?
            .books_balanced
    );
    Ok(())
}

#[test]
fn strict_audit_and_reconciled_guards_block_mutations() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let cash = create_acct(&mut manager, "Assets:Cash", Some("USD"), "Cash")?;
    let food = create_acct(&mut manager, "Expenses:Food", None, "Food")?;

    let mut initial_input = quick_expense("2026-02-05", "Dinner", &cash, &food, "25.00", false);
    initial_input.payee = "Diner".to_string();
    initial_input.tags = vec!["OldTag".to_string()];
    let posted = manager.create_quick_entry(initial_input)?;

    let cash_posting_id = posted.postings[0].id.clone();
    assert!(matches!(
        manager.update_posting_reconcile_state(
            std::slice::from_ref(&cash_posting_id),
            ReconcileState::Reconciled
        ),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    let affected = manager.update_posting_reconcile_state(
        std::slice::from_ref(&cash_posting_id),
        ReconcileState::Cleared,
    )?;
    assert_eq!(affected, vec![cash.clone()]);
    assert_eq!(
        manager.get_entry(&posted.id)?.postings[0].reconcile_state,
        ReconcileState::Cleared
    );
    manager.update_posting_reconcile_state(
        std::slice::from_ref(&cash_posting_id),
        ReconcileState::Uncleared,
    )?;
    assert_eq!(
        manager.get_entry(&posted.id)?.postings[0].reconcile_state,
        ReconcileState::Uncleared
    );

    let mut flexible = manager.get_settings()?;
    flexible.accounting_policy = AccountingPolicy::FlexiblePersonal;
    manager.update_settings(flexible)?;

    assert!(matches!(
        manager.update_entry(UpdateEntryInput {
            id: posted.id.clone(),
            entry_date: "2026-02-06".to_string(),
            description: "Posted entries are immutable".to_string(),
            payee: "Diner".to_string(),
            reference_no: "CHK-1".to_string(),
            lines: vec![
                split_line(&cash, "USD", None, Some("30.00"), "Updated cash"),
                split_line(&food, "USD", Some("30.00"), None, "Updated food"),
            ],
            tags: vec!["NewTag".to_string()],
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.delete_entry(&posted.id),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    let draft = manager.create_quick_entry(quick_expense(
        "2026-02-12",
        "Editable draft",
        &cash,
        &food,
        "12.00",
        true,
    ))?;
    let updated_draft = manager.update_entry(UpdateEntryInput {
        id: draft.id.clone(),
        entry_date: "2026-02-13".to_string(),
        description: "Editable draft updated".to_string(),
        payee: "Vendor".to_string(),
        reference_no: "CHK-2".to_string(),
        lines: vec![
            split_line(&cash, "USD", None, Some("14.00"), "Updated cash"),
            split_line(&food, "USD", Some("14.00"), None, "Updated food"),
        ],
        tags: vec!["NewTag".to_string()],
    })?;
    assert_eq!(updated_draft.description, "Editable draft updated");
    assert_eq!(updated_draft.tags.len(), 1);
    assert_eq!(updated_draft.tags[0].name, "NewTag");

    let draft_id = verify_strict_audit_locks(&mut manager, &posted.id, &cash, &food)?;
    verify_reconciled_and_trial_balance_guards(
        &mut manager,
        &posted.id,
        &updated_draft.postings[0].id,
        &draft_id,
        &cash,
        &food,
    )
}

fn assert_filter_facets(
    manager: &VaultManager,
    e1_id: &str,
    e2_id: &str,
    e3_id: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let prefix_page = manager.query_entries(&LedgerQueryFilter {
        account_path_prefix: Some("Expenses:Business".to_string()),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(prefix_page.total_count, 2);
    assert_eq!(prefix_page.items[0].id, e2_id);
    assert_eq!(prefix_page.items[1].id, e1_id);

    let memo_search = manager.query_entries(&LedgerQueryFilter {
        search: Some("jakarta".to_string()),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(memo_search.total_count, 1);
    assert_eq!(memo_search.items[0].id, e2_id);

    let ref_search = manager.query_entries(&LedgerQueryFilter {
        search: Some("aws-100".to_string()),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(ref_search.total_count, 1);
    assert_eq!(ref_search.items[0].id, e1_id);

    let tag_page = manager.query_entries(&LedgerQueryFilter {
        tag_name: Some("tax".to_string()),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(tag_page.total_count, 1);
    assert_eq!(tag_page.items[0].id, e1_id);

    let cleared_page = manager.query_entries(&LedgerQueryFilter {
        reconcile_state: Some(ReconcileState::Cleared),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(cleared_page.total_count, 1);
    assert_eq!(cleared_page.items[0].id, e1_id);
    assert!(cleared_page.items[0].has_cleared_postings);
    assert!(!cleared_page.items[0].has_reconciled_postings);

    let draft_page = manager.query_entries(&LedgerQueryFilter {
        status: Some(JournalStatus::Draft),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(draft_page.total_count, 1);
    assert_eq!(draft_page.items[0].id, e3_id);

    let idr_page = manager.query_entries(&LedgerQueryFilter {
        currency_code: Some("idr".to_string()),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(idr_page.total_count, 1);
    assert_eq!(idr_page.items[0].id, e2_id);

    let range_page = manager.query_entries(&LedgerQueryFilter {
        date_from: Some("2026-02-02".to_string()),
        date_to: Some("2026-02-09".to_string()),
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(range_page.total_count, 1);
    assert_eq!(range_page.items[0].id, e2_id);
    Ok(())
}

#[test]
fn query_entries_supports_prefix_search_tag_status_and_pagination()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let bank_usd = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"), "USD bank")?;
    let bank_idr = create_acct(&mut manager, "Assets:Bank:IDR", Some("IDR"), "IDR bank")?;
    let exp_cloud = create_acct(&mut manager, "Expenses:Business:Cloud", None, "Cloud")?;
    let exp_travel = create_acct(&mut manager, "Expenses:Business:Travel", None, "Travel")?;
    let exp_bus = create_acct(&mut manager, "Expenses:Bus", None, "Public transit")?;

    let mut e1_in = quick_expense(
        "2026-02-01",
        "AWS hosting",
        &bank_usd,
        &exp_cloud,
        "120.00",
        false,
    );
    e1_in.payee = "Amazon".to_string();
    e1_in.tags = vec!["Ops".to_string(), "Tax".to_string()];
    e1_in.reference_no = Some("AWS-100".to_string());
    let e1 = manager.create_quick_entry(e1_in)?;
    manager
        .update_posting_reconcile_state(&[e1.postings[0].id.clone()], ReconcileState::Cleared)?;

    let e2 = manager.create_split_entry(CreateSplitEntryInput {
        entry_date: "2026-02-05".to_string(),
        description: "Flight to conference".to_string(),
        payee: "Garuda".to_string(),
        lines: vec![
            split_line(&bank_idr, "IDR", None, Some("1200000"), "Ticket payment"),
            split_line(&exp_travel, "IDR", Some("1200000"), None, "Jakarta flight"),
        ],
        tags: vec!["Travel".to_string()],
        save_as_draft: false,
        reference_no: Some("GA-200".to_string()),
        idempotency_key: None,
    })?;

    let mut e3_in = quick_expense(
        "2026-02-10",
        "City bus pass",
        &bank_usd,
        &exp_bus,
        "20.00",
        true,
    );
    e3_in.payee = "Transit".to_string();
    e3_in.tags = vec!["Commute".to_string()];
    e3_in.reference_no = Some("BUS-300".to_string());
    let e3 = manager.create_quick_entry(e3_in)?;

    assert_filter_facets(&manager, &e1.id, &e2.id, &e3.id)?;

    let page_one = manager.query_entries(&LedgerQueryFilter {
        limit: 2,
        offset: 0,
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(page_one.total_count, 3);
    assert_eq!(page_one.items.len(), 2);
    assert_eq!(page_one.items[0].id, e3.id);
    assert_eq!(page_one.items[1].id, e2.id);

    let page_two = manager.query_entries(&LedgerQueryFilter {
        limit: 2,
        offset: 2,
        ..LedgerQueryFilter::default()
    })?;
    assert_eq!(page_two.total_count, 3);
    assert_eq!(page_two.items.len(), 1);
    assert_eq!(page_two.items[0].id, e1.id);

    let tags = manager.list_tags()?;
    let names: Vec<&str> = tags.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, vec!["Commute", "Ops", "Tax", "Travel"]);

    let _ = list_accounts(
        manager.active_connection()?.conn(),
        &AccountFilter::default(),
    )?;
    Ok(())
}

fn usd_base_equivalent(
    manager: &VaultManager,
    account_id: &str,
) -> Result<Option<i64>, Box<dyn std::error::Error>> {
    let detail = manager.get_account_detail(account_id, 10)?;
    let usd_balance = detail
        .account
        .balances
        .iter()
        .find(|b| b.currency_code == "USD")
        .ok_or("missing USD balance on account")?;
    Ok(usd_balance.base_equivalent_minor)
}

fn count_transaction_fx_rates(manager: &VaultManager) -> Result<i64, Box<dyn std::error::Error>> {
    let count: i64 = manager.active_connection()?.conn().query_row(
        "SELECT COUNT(*) FROM fx_rates WHERE source = 'transaction'",
        [],
        |row| row.get(0),
    )?;
    Ok(count)
}

fn quick_fx_transfer(
    date: &str,
    description: &str,
    from_id: &str,
    to_id: &str,
    amount_expression: &str,
    fx_rate_decimal: &str,
    save_as_draft: bool,
) -> CreateQuickEntryInput {
    CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: date.to_string(),
        description: description.to_string(),
        payee: String::new(),
        from_account_id: from_id.to_string(),
        to_account_id: to_id.to_string(),
        amount_expression: amount_expression.to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: Some(fx_rate_decimal.to_string()),
        tags: Vec::new(),
        save_as_draft,
        reference_no: None,
        idempotency_key: None,
    }
}

fn setup_fx_snapshot_vault()
-> Result<(tempfile::TempDir, VaultManager, String, String), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "IDR")?;
    let bank_usd = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"), "USD bank")?;
    let bank_idr = create_acct(&mut manager, "Assets:Bank:IDR", Some("IDR"), "IDR bank")?;
    let income_usd = create_acct(&mut manager, "Income:USD", None, "USD income")?;
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-01-15".to_string(),
        description: "Initial USD funding".to_string(),
        payee: "Client".to_string(),
        from_account_id: income_usd,
        to_account_id: bank_usd.clone(),
        amount_expression: "100.00".to_string(),
        currency_code: Some("USD".to_string()),
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    assert_eq!(usd_base_equivalent(&manager, &bank_usd)?, None);
    Ok((dir, manager, bank_usd, bank_idr))
}

#[test]
fn draft_fx_snapshots_do_not_skew_base_equivalent() -> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, bank_usd, bank_idr) = setup_fx_snapshot_vault()?;

    let draft_fx = manager.create_quick_entry(quick_fx_transfer(
        "2026-02-10",
        "Draft FX outlier",
        &bank_usd,
        &bank_idr,
        "10.00",
        "20000",
        true,
    ))?;
    assert_eq!(count_transaction_fx_rates(&manager)?, 1);
    assert_eq!(usd_base_equivalent(&manager, &bank_usd)?, None);

    manager.delete_entry(&draft_fx.id)?;
    assert_eq!(count_transaction_fx_rates(&manager)?, 0);
    assert_eq!(usd_base_equivalent(&manager, &bank_usd)?, None);

    let posted_fx = manager.create_quick_entry(quick_fx_transfer(
        "2026-02-01",
        "Posted FX 15500",
        &bank_usd,
        &bank_idr,
        "10.00",
        "15500",
        false,
    ))?;
    assert_eq!(count_transaction_fx_rates(&manager)?, 1);
    assert_eq!(usd_base_equivalent(&manager, &bank_usd)?, Some(1_395_000));

    let draft_outlier = manager.create_quick_entry(quick_fx_transfer(
        "2026-02-10",
        "Draft FX outlier",
        &bank_usd,
        &bank_idr,
        "10.00",
        "20000",
        true,
    ))?;
    assert_eq!(count_transaction_fx_rates(&manager)?, 2);
    assert_eq!(usd_base_equivalent(&manager, &bank_usd)?, Some(1_395_000));

    manager.delete_entry(&draft_outlier.id)?;
    assert_eq!(count_transaction_fx_rates(&manager)?, 1);
    assert_eq!(usd_base_equivalent(&manager, &bank_usd)?, Some(1_395_000));
    drop(posted_fx);
    Ok(())
}

#[test]
fn posted_entries_are_immutable_and_reversible() -> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, bank_usd, bank_idr) = setup_fx_snapshot_vault()?;
    let posted_fx = manager.create_quick_entry(quick_fx_transfer(
        "2026-02-01",
        "Posted FX 15500",
        &bank_usd,
        &bank_idr,
        "10.00",
        "15500",
        false,
    ))?;

    let posted_lines: Vec<SplitLineInput> = posted_fx
        .postings
        .iter()
        .map(|p| SplitLineInput {
            account_id: p.account_id.clone(),
            currency_code: p.currency_code.clone(),
            debit_expression: if p.amount_minor > 0 {
                Some(finnca_core::format_minor_to_decimal(
                    p.amount_minor,
                    p.exponent,
                ))
            } else {
                None
            },
            credit_expression: if p.amount_minor < 0 {
                Some(finnca_core::format_minor_to_decimal(
                    -p.amount_minor,
                    p.exponent,
                ))
            } else {
                None
            },
            memo: p.memo.clone(),
        })
        .collect();
    assert!(matches!(
        manager.update_entry(UpdateEntryInput {
            id: posted_fx.id.clone(),
            entry_date: "2026-02-02".to_string(),
            description: "Tampered posted FX".to_string(),
            payee: String::new(),
            reference_no: String::new(),
            lines: posted_lines,
            tags: Vec::new(),
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.delete_entry(&posted_fx.id),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    let reversal = manager.reverse_entry(ReverseEntryInput {
        entry_id: posted_fx.id.clone(),
        reversal_date: "2026-02-02".to_string(),
        description: Some("Reverse posted FX".to_string()),
    })?;
    assert_eq!(reversal.status, JournalStatus::Posted);
    assert_eq!(
        reversal.reversal_of_id.as_deref(),
        Some(posted_fx.id.as_str())
    );
    assert_eq!(usd_base_equivalent(&manager, &bank_usd)?, Some(1_550_000));
    Ok(())
}

#[test]
fn quick_entry_kind_must_match_account_roles() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        "Checking",
    )?;
    let savings = create_acct(&mut manager, "Assets:Bank:Savings", Some("USD"), "Savings")?;
    let food = create_acct(&mut manager, "Expenses:Food", None, "Food")?;
    let salary = create_acct(&mut manager, "Income:Salary", None, "Salary")?;

    let mut transfer_to_expense = quick_expense(
        "2026-02-01",
        "Bad transfer",
        &checking,
        &food,
        "10.00",
        false,
    );
    transfer_to_expense.kind = QuickEntryKind::Transfer;
    assert!(matches!(
        manager.create_quick_entry(transfer_to_expense),
        Err(FinncaError::QuickEntryKindMismatch { .. })
    ));

    let mut expense_without_expense = quick_expense(
        "2026-02-01",
        "Bad expense",
        &checking,
        &savings,
        "10.00",
        false,
    );
    expense_without_expense.kind = QuickEntryKind::Expense;
    assert!(matches!(
        manager.create_quick_entry(expense_without_expense),
        Err(FinncaError::QuickEntryKindMismatch { .. })
    ));

    let mut income_without_income = quick_expense(
        "2026-02-01",
        "Bad income",
        &checking,
        &savings,
        "10.00",
        false,
    );
    income_without_income.kind = QuickEntryKind::Income;
    assert!(matches!(
        manager.create_quick_entry(income_without_income),
        Err(FinncaError::QuickEntryKindMismatch { .. })
    ));

    let mut income_between_pnl =
        quick_expense("2026-02-01", "Bad income", &salary, &food, "10.00", false);
    income_between_pnl.kind = QuickEntryKind::Income;
    assert!(matches!(
        manager.create_quick_entry(income_between_pnl),
        Err(FinncaError::QuickEntryKindMismatch { .. })
    ));

    let expense = manager.create_quick_entry(quick_expense(
        "2026-02-02",
        "Valid expense",
        &checking,
        &food,
        "10.00",
        false,
    ))?;
    assert_eq!(expense.postings.len(), 2);

    let income = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-02-03".to_string(),
        description: "Valid income".to_string(),
        ..quick_expense(
            "2026-02-03",
            "Valid income",
            &salary,
            &checking,
            "10.00",
            false,
        )
    })?;
    assert_eq!(income.postings.len(), 2);

    let transfer = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        ..quick_expense(
            "2026-02-04",
            "Valid transfer",
            &checking,
            &savings,
            "10.00",
            false,
        )
    })?;
    assert_eq!(transfer.postings.len(), 2);

    Ok(())
}

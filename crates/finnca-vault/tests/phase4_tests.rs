use std::fs;

mod common;
use common::fast_test_kdf;
use finnca_core::{CashFlowActivity, FinncaError, QuickEntryKind, ReconcileState, StarterTemplate};
use finnca_vault::db::VaultConnection;
use finnca_vault::portability::{
    BackupSummary, CsvColumnMapping, ExecuteImportInput, ExportFormat, ExportProgress,
    ExportSummary, ImportFormat, ImportPreviewResult, ImportPreviewRow, ImportProgress,
    ImportSummary, PreviewImportInput,
};
use finnca_vault::repositories::accounts::{AccountFilter, CreateAccountInput};
use finnca_vault::repositories::ledger::{
    CreateQuickEntryInput, LedgerQueryFilter, SplitLineInput, UpdateEntryInput,
};
use finnca_vault::repositories::planning::{
    BudgetPeriod, BudgetProgressItem, BudgetStatus, RecurrenceFrequency, ScheduledEntryItem,
    ScheduledEntryTemplate, UpsertBudgetInput, UpsertScheduledInput,
};
use finnca_vault::repositories::reconciliation::{
    CompleteReconciliationInput, ReconciliationCandidatePosting, ReconciliationRecord,
    ReconciliationSession,
};
use finnca_vault::repositories::rules::{AutomationRuleItem, RuleMatchField, UpsertRuleInput};
use finnca_vault::{AccountingPolicy, CreateVaultInput, VaultManager};
use tempfile::tempdir;

fn assert_specta_type<T: specta::Type>() {}

fn assert_phase4_dtos_implement_specta() {
    assert_specta_type::<BudgetPeriod>();
    assert_specta_type::<BudgetStatus>();
    assert_specta_type::<UpsertBudgetInput>();
    assert_specta_type::<BudgetProgressItem>();
    assert_specta_type::<RecurrenceFrequency>();
    assert_specta_type::<ScheduledEntryTemplate>();
    assert_specta_type::<UpsertScheduledInput>();
    assert_specta_type::<ScheduledEntryItem>();
    assert_specta_type::<ReconciliationCandidatePosting>();
    assert_specta_type::<ReconciliationSession>();
    assert_specta_type::<CompleteReconciliationInput>();
    assert_specta_type::<ReconciliationRecord>();
    assert_specta_type::<RuleMatchField>();
    assert_specta_type::<UpsertRuleInput>();
    assert_specta_type::<AutomationRuleItem>();
    assert_specta_type::<ImportFormat>();
    assert_specta_type::<ExportFormat>();
    assert_specta_type::<CsvColumnMapping>();
    assert_specta_type::<PreviewImportInput>();
    assert_specta_type::<ImportPreviewRow>();
    assert_specta_type::<ImportPreviewResult>();
    assert_specta_type::<ExecuteImportInput>();
    assert_specta_type::<ImportProgress>();
    assert_specta_type::<ImportSummary>();
    assert_specta_type::<ExportProgress>();
    assert_specta_type::<ExportSummary>();
    assert_specta_type::<BackupSummary>();
}

fn setup_empty_vault(
    dir: &std::path::Path,
    name: &str,
    base_currency: &str,
) -> Result<VaultManager, Box<dyn std::error::Error>> {
    let mut manager = VaultManager::with_kdf_params(dir.to_path_buf(), fast_test_kdf())?;
    manager.create_vault(CreateVaultInput {
        name: name.to_string(),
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
    ob_expr: Option<&str>,
    ob_date: Option<&str>,
) -> Result<String, Box<dyn std::error::Error>> {
    let item = manager.create_account(CreateAccountInput {
        path: path.to_string(),
        currency_code: currency_code.map(str::to_string),
        description: path.to_string(),
        opening_balance_expression: ob_expr.map(str::to_string),
        opening_balance_date: ob_date.map(str::to_string),
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    Ok(item.id)
}

fn quick_expense(
    manager: &mut VaultManager,
    date: &str,
    description: &str,
    from_id: &str,
    to_id: &str,
    amount: &str,
    save_as_draft: bool,
) -> Result<finnca_vault::LedgerEntryDetail, Box<dyn std::error::Error>> {
    Ok(manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: date.to_string(),
        description: description.to_string(),
        payee: "Test Payee".to_string(),
        from_account_id: from_id.to_string(),
        to_account_id: to_id.to_string(),
        amount_expression: amount.to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft,
        reference_no: None,
        idempotency_key: None,
    })?)
}

#[test]
fn prefix_budget_rolls_up_child_paths_and_computes_rollover()
-> Result<(), Box<dyn std::error::Error>> {
    assert_phase4_dtos_implement_specta();
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Budgets Vault", "USD")?;

    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        Some("5000.00"),
        Some("2026-01-01"),
    )?;
    let coffee = create_acct(&mut manager, "Expenses:Food:Coffee", None, None, None)?;
    let groceries = create_acct(&mut manager, "Expenses:Food:Groceries", None, None, None)?;
    let foodtruck = create_acct(&mut manager, "Expenses:Foodtruck", None, None, None)?;

    // January 2026 expenses: $120 + $80 = $200 under Expenses:Food:*, sibling excluded.
    quick_expense(
        &mut manager,
        "2026-01-10",
        "Coffee beans",
        &checking,
        &coffee,
        "120.00",
        false,
    )?;
    quick_expense(
        &mut manager,
        "2026-01-15",
        "Weekly produce",
        &checking,
        &groceries,
        "80.00",
        false,
    )?;
    quick_expense(
        &mut manager,
        "2026-01-16",
        "Street festival",
        &checking,
        &foodtruck,
        "500.00",
        false,
    )?;

    let created = manager.upsert_budget(UpsertBudgetInput {
        id: None,
        account_path_prefix: "Expenses:Food".to_string(),
        currency_code: "USD".to_string(),
        limit_expression: "300.00".to_string(),
        period_type: BudgetPeriod::Monthly,
        rollover: true,
        is_active: true,
        start_date: None,
    })?;
    assert_eq!(created.limit_minor, 30_000);
    assert_january_budget_progress(&manager)?;

    // February 2026 carries $100.00 surplus -> effective limit $400.00; Draft must be ignored.
    quick_expense(
        &mut manager,
        "2026-02-10",
        "Pantry restock",
        &checking,
        &groceries,
        "340.00",
        false,
    )?;
    quick_expense(
        &mut manager,
        "2026-02-11",
        "Draft coffee",
        &checking,
        &coffee,
        "200.00",
        true,
    )?;
    assert_february_budget_progress(&mut manager, &checking, &coffee)?;

    let q_budget = manager.upsert_budget(UpsertBudgetInput {
        id: None,
        account_path_prefix: "Expenses".to_string(),
        currency_code: "USD".to_string(),
        limit_expression: "2000.00".to_string(),
        period_type: BudgetPeriod::Quarterly,
        rollover: false,
        is_active: true,
        start_date: None,
    })?;
    assert_eq!(q_budget.period_type, BudgetPeriod::Quarterly);
    manager.delete_budget(&q_budget.id)?;
    manager.delete_budget(&created.id)?;
    assert_eq!(manager.list_budgets(Some("2026-02-14"))?, Vec::new());

    Ok(())
}

fn assert_february_budget_progress(
    manager: &mut VaultManager,
    checking: &str,
    coffee: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let feb_near = &manager.list_budgets(Some("2026-02-12"))?[0];
    assert_eq!(feb_near.period_start, "2026-02-01");
    assert_eq!(feb_near.period_end, "2026-02-28");
    assert_eq!(feb_near.rollover_carry_minor, 10_000);
    assert_eq!(feb_near.effective_limit_minor, 40_000);
    assert_eq!(feb_near.spent_minor, 34_000);
    assert_eq!(feb_near.remaining_minor, 6_000);
    assert_eq!(feb_near.used_pct, "85.0");
    assert_eq!(feb_near.status, BudgetStatus::NearLimit);

    quick_expense(
        manager,
        "2026-02-14",
        "Espresso",
        checking,
        coffee,
        "70.00",
        false,
    )?;
    let feb_exceeded = &manager.list_budgets(Some("2026-02-14"))?[0];
    assert_eq!(feb_exceeded.spent_minor, 41_000);
    assert_eq!(feb_exceeded.remaining_minor, -1_000);
    assert_eq!(feb_exceeded.daily_safe_spend_minor, 0);
    assert_eq!(feb_exceeded.used_pct, "102.5");
    assert_eq!(feb_exceeded.status, BudgetStatus::Exceeded);
    Ok(())
}

fn assert_january_budget_progress(
    manager: &VaultManager,
) -> Result<(), Box<dyn std::error::Error>> {
    let jan_budgets = manager.list_budgets(Some("2026-01-20"))?;
    assert_eq!(jan_budgets.len(), 1);
    let jan = &jan_budgets[0];
    assert_eq!(jan.period_start, "2026-01-01");
    assert_eq!(jan.period_end, "2026-01-31");
    assert_eq!(jan.rollover_carry_minor, 0);
    assert_eq!(jan.effective_limit_minor, 30_000);
    assert_eq!(jan.spent_minor, 20_000);
    assert_eq!(jan.remaining_minor, 10_000);
    assert_eq!(jan.daily_safe_spend_minor, 10_000 / 12);
    assert_eq!(jan.used_pct, "66.7");
    assert_eq!(jan.status, BudgetStatus::OnTrack);
    Ok(())
}

#[test]
fn scheduled_entry_posts_and_advances_due_date_and_skips() -> Result<(), Box<dyn std::error::Error>>
{
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Scheduled Vault", "USD")?;

    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        Some("10000.00"),
        Some("2026-01-01"),
    )?;
    let rent = create_acct(&mut manager, "Expenses:Housing:Rent", None, None, None)?;

    let sched = manager.upsert_scheduled(UpsertScheduledInput {
        id: None,
        title: "Monthly Studio Rent".to_string(),
        frequency: RecurrenceFrequency::Monthly,
        next_due_date: "2026-01-31".to_string(),
        template: ScheduledEntryTemplate {
            kind: QuickEntryKind::Expense,
            description: "Studio rent payment".to_string(),
            payee: "Landlord LLC".to_string(),
            from_account_id: checking.clone(),
            to_account_id: rent.clone(),
            amount_expression: "1500.00".to_string(),
            currency_code: Some("USD".to_string()),
            tags: vec!["Fixed".to_string(), "Housing".to_string()],
        },
        auto_post: false,
        is_active: true,
        anchor_day: None,
        end_date: None,
    })?;

    assert!(matches!(
        manager.upsert_scheduled(UpsertScheduledInput {
            id: None,
            title: "Mismatched transfer".to_string(),
            frequency: RecurrenceFrequency::Monthly,
            next_due_date: "2026-02-01".to_string(),
            template: ScheduledEntryTemplate {
                kind: QuickEntryKind::Transfer,
                description: "Invalid kind pairing".to_string(),
                payee: String::new(),
                from_account_id: checking.clone(),
                to_account_id: rent.clone(),
                amount_expression: "10.00".to_string(),
                currency_code: Some("USD".to_string()),
                tags: Vec::new(),
            },
            auto_post: false,
            is_active: true,
            anchor_day: None,
            end_date: None,
        }),
        Err(FinncaError::QuickEntryKindMismatch { .. })
    ));

    assert_eq!(manager.count_due_scheduled(Some("2026-01-30"))?, 0);
    assert_eq!(manager.count_due_scheduled(Some("2026-01-31"))?, 1);
    assert_eq!(manager.count_due_scheduled(Some("2026-02-05"))?, 1);

    let due_list = manager.list_scheduled(Some("2026-01-31"))?;
    assert_eq!(due_list.len(), 1);
    assert!(due_list[0].is_due_today);
    assert!(!due_list[0].is_overdue);
    assert_eq!(due_list[0].days_until_due, 0);

    // Post now -> creates Posted journal entry & clamps Jan 31 -> Feb 28 (2026 non-leap).
    let posted = manager.post_scheduled_now(&sched.id, None)?;
    assert_eq!(posted.entry_date, "2026-01-31");
    assert_eq!(posted.payee, "Landlord LLC");
    assert_eq!(posted.tags.len(), 2);

    let after_post = manager.list_scheduled(Some("2026-02-05"))?;
    assert_eq!(after_post[0].next_due_date, "2026-02-28");
    assert_eq!(after_post[0].days_until_due, 23);
    assert!(!after_post[0].is_overdue);
    assert_eq!(manager.count_due_scheduled(Some("2026-02-05"))?, 0);

    // Skip advances Feb 28 -> Mar 28.
    let skipped = manager.skip_scheduled(&sched.id)?;
    assert_eq!(skipped.next_due_date, "2026-03-28");

    // Leap year Jan 31 -> Feb 29 check.
    let leap_sched = manager.upsert_scheduled(UpsertScheduledInput {
        id: None,
        title: "Leap Year Check".to_string(),
        frequency: RecurrenceFrequency::Monthly,
        next_due_date: "2024-01-31".to_string(),
        template: ScheduledEntryTemplate {
            kind: QuickEntryKind::Expense,
            description: "Test".to_string(),
            payee: String::new(),
            from_account_id: checking,
            to_account_id: rent,
            amount_expression: "10.00".to_string(),
            currency_code: Some("USD".to_string()),
            tags: Vec::new(),
        },
        auto_post: false,
        is_active: true,
        anchor_day: None,
        end_date: None,
    })?;
    let leap_skipped = manager.skip_scheduled(&leap_sched.id)?;
    assert_eq!(leap_skipped.next_due_date, "2024-02-29");

    manager.delete_scheduled(&leap_sched.id)?;
    manager.delete_scheduled(&sched.id)?;
    assert_eq!(manager.list_scheduled(Some("2026-02-05"))?, Vec::new());

    Ok(())
}

#[test]
fn statement_reconciliation_requires_zero_difference_and_locks_postings()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Reconcile Vault", "USD")?;

    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        Some("1000.00"),
        Some("2026-01-01"),
    )?;
    let food = create_acct(&mut manager, "Expenses:Food", None, None, None)?;

    assert!(matches!(
        manager.get_reconciliation_session(&food),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    let coffee = quick_expense(
        &mut manager,
        "2026-01-05",
        "Coffee",
        &checking,
        &food,
        "50.00",
        false,
    )?;
    let groceries = quick_expense(
        &mut manager,
        "2026-01-12",
        "Groceries",
        &checking,
        &food,
        "125.00",
        false,
    )?;
    let _draft = quick_expense(
        &mut manager,
        "2026-01-15",
        "Pending draft",
        &checking,
        &food,
        "20.00",
        true,
    )?;

    let session = manager.get_reconciliation_session(&checking)?;
    assert_eq!(session.last_reconciled_balance_minor, 0);
    assert_eq!(session.last_reconciled_date, None);
    assert_eq!(session.candidate_postings.len(), 3);

    let ob_posting_id = session.candidate_postings[0].posting_id.clone();
    let coffee_posting_id = find_account_posting_id(&coffee, &checking)?;
    let groceries_posting_id = find_account_posting_id(&groceries, &checking)?;

    manager.update_posting_reconcile_state(
        std::slice::from_ref(&coffee_posting_id),
        ReconcileState::Cleared,
    )?;
    assert_eq!(
        manager
            .get_reconciliation_session(&checking)?
            .cleared_balance_minor,
        -5_000
    );

    let mismatch = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: checking.clone(),
        statement_date: "2026-01-31".to_string(),
        statement_balance_expression: "900.00".to_string(),
        posting_ids: vec![ob_posting_id.clone(), coffee_posting_id.clone()],
    });
    assert_eq!(
        mismatch,
        Err(FinncaError::UnbalancedJournal {
            currency: "USD".to_string(),
            delta_minor: 5_000,
        })
    );

    let rec = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: checking.clone(),
        statement_date: "2026-01-31".to_string(),
        statement_balance_expression: "950.00".to_string(),
        posting_ids: vec![ob_posting_id, coffee_posting_id.clone()],
    })?;
    assert_eq!(rec.statement_balance_minor, 95_000);
    assert_eq!(rec.posting_count, 2);

    let post_session = manager.get_reconciliation_session(&checking)?;
    assert_eq!(post_session.last_reconciled_balance_minor, 95_000);
    assert_eq!(
        post_session.last_reconciled_date.as_deref(),
        Some("2026-01-31")
    );
    assert_eq!(post_session.candidate_postings.len(), 1);
    assert_eq!(
        post_session.candidate_postings[0].posting_id,
        groceries_posting_id
    );
    assert_eq!(manager.list_reconciliations(&checking)?.len(), 1);

    assert_reconciled_entry_locked(
        &mut manager,
        &coffee.id,
        &coffee_posting_id,
        &checking,
        &food,
    );
    Ok(())
}

fn find_account_posting_id(
    entry: &finnca_vault::LedgerEntryDetail,
    account_id: &str,
) -> Result<String, Box<dyn std::error::Error>> {
    Ok(entry
        .postings
        .iter()
        .find(|p| p.account_id == account_id)
        .ok_or("missing posting for account")?
        .id
        .clone())
}

fn assert_reconciled_entry_locked(
    manager: &mut VaultManager,
    entry_id: &str,
    posting_id: &str,
    checking: &str,
    food: &str,
) {
    assert!(matches!(
        manager
            .update_posting_reconcile_state(&[posting_id.to_string()], ReconcileState::Uncleared),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.delete_entry(entry_id),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.update_entry(UpdateEntryInput {
            id: entry_id.to_string(),
            entry_date: "2026-01-05".to_string(),
            description: "Tampered".to_string(),
            payee: "Roaster".to_string(),
            reference_no: String::new(),
            lines: vec![
                SplitLineInput {
                    account_id: food.to_string(),
                    currency_code: "USD".to_string(),
                    debit_expression: Some("10.00".to_string()),
                    credit_expression: None,
                    memo: String::new(),
                },
                SplitLineInput {
                    account_id: checking.to_string(),
                    currency_code: "USD".to_string(),
                    debit_expression: None,
                    credit_expression: Some("10.00".to_string()),
                    memo: String::new(),
                },
            ],
            tags: Vec::new(),
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));
}

fn seed_priority_rules(
    manager: &mut VaultManager,
    coffee_id: &str,
    uncat_exp_id: &str,
) -> Result<(AutomationRuleItem, AutomationRuleItem), Box<dyn std::error::Error>> {
    assert!(
        manager
            .upsert_rule(&UpsertRuleInput {
                id: None,
                name: "Bad Regex".to_string(),
                priority: 1,
                match_field: RuleMatchField::Any,
                match_pattern: "[unclosed".to_string(),
                target_account_id: coffee_id.to_string(),
                tag_names: Vec::new(),
                is_active: true,
            })
            .is_err()
    );

    let low_rule = manager.upsert_rule(&UpsertRuleInput {
        id: None,
        name: "Generic Coffee".to_string(),
        priority: 10,
        match_field: RuleMatchField::Any,
        match_pattern: "coffee".to_string(),
        target_account_id: uncat_exp_id.to_string(),
        tag_names: vec!["General".to_string()],
        is_active: true,
    })?;
    let high_rule = manager.upsert_rule(&UpsertRuleInput {
        id: None,
        name: "Specialty Coffee".to_string(),
        priority: 50,
        match_field: RuleMatchField::Payee,
        match_pattern: "starbucks|blue bottle".to_string(),
        target_account_id: coffee_id.to_string(),
        tag_names: vec!["Caffeine".to_string(), "Morning".to_string()],
        is_active: true,
    })?;
    assert_eq!(manager.list_rules()?.len(), 2);
    Ok((low_rule, high_rule))
}

#[test]
fn automation_rules_match_by_priority_and_apply_during_csv_import_with_dedup()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "CSV Import Vault", "USD")?;

    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        None,
        None,
    )?;
    let coffee = create_acct(&mut manager, "Expenses:Food:Coffee", None, None, None)?;
    let uncat_exp = create_acct(&mut manager, "Expenses:Uncategorized", None, None, None)?;
    let uncat_inc = create_acct(&mut manager, "Income:Uncategorized", None, None, None)?;

    let (low_rule, high_rule) = seed_priority_rules(&mut manager, &coffee, &uncat_exp)?;

    let csv_path = dir.path().join("bank_statement.csv");
    fs::write(
        &csv_path,
        "Date,Payee,Description,Amount\n\
         2026-03-01,Starbucks Coffee,Morning espresso,-5.75\n\
         2026-03-02,GitHub,Pro subscription,-10.00\n\
         2026-03-03,Client Corp,Advisory retainer,500.00\n",
    )?;
    let mapping = CsvColumnMapping {
        date_col: 0,
        payee_col: Some(1),
        description_col: 2,
        amount_col: 3,
        currency_col: None,
        has_header: true,
        delimiter: None,
        date_format: None,
        decimal_separator: None,
        auto_detect_columns: false,
    };

    let preview1 = manager.preview_import(&PreviewImportInput {
        format: ImportFormat::Csv,
        file_path: csv_path.to_string_lossy().into_owned(),
        source_account_id: Some(checking.clone()),
        csv_mapping: Some(mapping.clone()),
    })?;
    assert_eq!(preview1.total_rows, 3);
    assert_eq!(preview1.duplicate_count, 0);
    assert_eq!(
        preview1.rows[0].matched_rule_name.as_deref(),
        Some("Specialty Coffee")
    );
    assert_eq!(
        preview1.rows[0].suggested_account_id.as_ref(),
        Some(&coffee)
    );
    assert_eq!(preview1.rows[1].matched_rule_name, None);

    let mut progress = Vec::new();
    let summary1 = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Csv,
            file_path: csv_path.to_string_lossy().into_owned(),
            source_account_id: checking.clone(),
            fallback_expense_account_id: uncat_exp.clone(),
            fallback_income_account_id: uncat_inc.clone(),
            csv_mapping: Some(mapping.clone()),
            skip_duplicates: true,
            apply_rules: true,
        },
        |p| progress.push(p),
    )?;
    assert_eq!(summary1.imported, 3);
    assert!(
        progress
            .last()
            .is_some_and(|p| p.processed == 3 && p.imported == 3)
    );

    let ledger_page = manager.query_entries(&LedgerQueryFilter::default())?;
    assert_eq!(ledger_page.total_count, 3);
    let starbucks = ledger_page
        .items
        .iter()
        .find(|r| r.payee == "Starbucks Coffee")
        .ok_or("missing Starbucks entry")?;
    assert!(
        starbucks
            .account_paths
            .contains(&"Expenses:Food:Coffee".to_string())
    );
    assert_eq!(starbucks.tags.len(), 2);

    verify_csv_reimport_dedup(
        &mut manager,
        &csv_path,
        &checking,
        &uncat_exp,
        &uncat_inc,
        &mapping,
    )?;

    manager.delete_rule(&low_rule.id)?;
    manager.delete_rule(&high_rule.id)?;
    assert_eq!(manager.list_rules()?, Vec::new());

    Ok(())
}

fn verify_csv_reimport_dedup(
    manager: &mut VaultManager,
    csv_path: &std::path::Path,
    checking: &str,
    uncat_exp: &str,
    uncat_inc: &str,
    mapping: &CsvColumnMapping,
) -> Result<(), Box<dyn std::error::Error>> {
    let preview2 = manager.preview_import(&PreviewImportInput {
        format: ImportFormat::Csv,
        file_path: csv_path.to_string_lossy().into_owned(),
        source_account_id: Some(checking.to_string()),
        csv_mapping: Some(mapping.clone()),
    })?;
    assert_eq!(preview2.duplicate_count, 3);

    let summary2 = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Csv,
            file_path: csv_path.to_string_lossy().into_owned(),
            source_account_id: checking.to_string(),
            fallback_expense_account_id: uncat_exp.to_string(),
            fallback_income_account_id: uncat_inc.to_string(),
            csv_mapping: Some(mapping.clone()),
            skip_duplicates: true,
            apply_rules: true,
        },
        |_| {},
    )?;
    assert_eq!(summary2.imported, 0);
    assert_eq!(summary2.skipped_duplicates, 3);
    Ok(())
}

#[test]
fn ofx_beancount_import_export_and_encrypted_backup_roundtrip()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Portability Vault", "USD")?;
    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        None,
        None,
    )?;
    let uncat_exp = create_acct(&mut manager, "Expenses:Uncategorized", None, None, None)?;
    let uncat_inc = create_acct(&mut manager, "Income:Uncategorized", None, None, None)?;

    let ofx_path = dir.path().join("statement.ofx");
    fs::write(
        &ofx_path,
        "OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n\
         <BANKTRANLIST>\n\
         <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260310120000<TRNAMT>-24.50<FITID>OFX-001<NAME>Whole Foods<MEMO>Produce and snacks</STMTTRN>\n\
         <STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260312<TRNAMT>1200.00<FITID>OFX-002<NAME>Acme Payroll<MEMO>Biweekly salary</STMTTRN>\n\
         </BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n",
    )?;
    let ofx_summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Ofx,
            file_path: ofx_path.to_string_lossy().into_owned(),
            source_account_id: checking,
            fallback_expense_account_id: uncat_exp,
            fallback_income_account_id: uncat_inc,
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(ofx_summary.imported, 2);

    verify_exports(&manager, dir.path())?;
    verify_beancount_import_roundtrip()?;
    verify_encrypted_backup_roundtrip(&manager, dir.path())?;

    Ok(())
}

fn verify_exports(
    manager: &VaultManager,
    dir: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let csv_out = dir.join("export.csv");
    let json_out = dir.join("export.json");
    let bc_out = dir.join("export.beancount");

    let mut export_progress = Vec::new();
    let csv_exp =
        manager.export_ledger(ExportFormat::Csv, &csv_out, |p| export_progress.push(p))?;
    assert_eq!(csv_exp.entry_count, 2);
    assert!(export_progress.last().is_some_and(|p| p.percent == 100));
    assert!(fs::read_to_string(&csv_out)?.contains("Whole Foods"));

    let json_exp = manager.export_ledger(ExportFormat::Json, &json_out, |_| {})?;
    assert_eq!(json_exp.entry_count, 2);
    let json_text = fs::read_to_string(&json_out)?;
    assert!(json_text.contains("Acme Payroll"));
    assert!(json_text.contains("\"isSystem\": false"));

    let bc_exp = manager.export_ledger(ExportFormat::Beancount, &bc_out, |_| {})?;
    assert_eq!(bc_exp.entry_count, 2);
    let bc_text = fs::read_to_string(&bc_out)?;
    assert!(bc_text.contains("open Assets:Bank:Checking USD"));
    assert!(bc_text.contains("2026-03-10 * \"Whole Foods\" \"Produce and snacks\""));
    Ok(())
}

fn verify_beancount_import_roundtrip() -> Result<(), Box<dyn std::error::Error>> {
    let bc_dir = tempdir()?;
    let mut bc_manager = setup_empty_vault(bc_dir.path(), "Beancount Vault", "USD")?;
    let bc_checking = create_acct(
        &mut bc_manager,
        "Assets:Bank:Checking",
        Some("USD"),
        None,
        None,
    )?;
    let bc_exp_acct = create_acct(&mut bc_manager, "Expenses:Uncategorized", None, None, None)?;
    let bc_inc_acct = create_acct(&mut bc_manager, "Income:Uncategorized", None, None, None)?;

    let custom_bc = bc_dir.path().join("import.beancount");
    fs::write(
        &custom_bc,
        concat!(
            "2026-01-01 open Assets:Bank:USD USD\n",
            "2026-01-01 open Assets:Bank:IDR IDR\n",
            "2026-01-01 open Expenses:Food:Lunch\n",
            "2026-01-02 pad Assets:Bank:USD Equity:Opening-Balances\n\n",
            "2026-02-01 * \"Cafe\" \"Team lunch\"\n",
            "  Expenses:Food:Lunch  18.50 USD\n",
            "  Assets:Bank:USD      -18.50 USD\n\n",
            "2026-02-02 * \"Broker\" \"Buy equity lot\"\n",
            "  Assets:Investments:Stock  10 ACME {150.00 USD}\n",
            "  Assets:Bank:USD          -1500.00 USD\n\n",
            "2026-02-03 * \"Wise\" \"USD to IDR transfer\"\n",
            "  Assets:Bank:USD  -100.00 USD @ 16000 IDR\n",
            "  Assets:Bank:IDR  1600000 IDR\n",
        ),
    )?;

    let bc_preview = bc_manager.preview_import(&PreviewImportInput {
        format: ImportFormat::Beancount,
        file_path: custom_bc.to_string_lossy().into_owned(),
        source_account_id: Some(bc_checking.clone()),
        csv_mapping: None,
    })?;
    assert_eq!(bc_preview.total_rows, 2);
    assert!(bc_preview.warnings.iter().any(|w| w.contains("pad")));
    assert!(bc_preview.warnings.iter().any(|w| w.contains("lot")));

    let bc_import = bc_manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Beancount,
            file_path: custom_bc.to_string_lossy().into_owned(),
            source_account_id: bc_checking,
            fallback_expense_account_id: bc_exp_acct,
            fallback_income_account_id: bc_inc_acct,
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(bc_import.imported, 2);
    assert!(bc_import.warnings.iter().any(|w| w.contains("pad")));
    assert!(bc_import.warnings.iter().any(|w| w.contains("lot")));
    assert!(bc_manager.audit_integrity()?.trial_balance_ok);
    Ok(())
}

#[test]
fn import_and_scheduled_posting_reject_currency_mismatch_and_locked_period()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Validation Vault", "USD")?;
    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        None,
        None,
    )?;
    let uncat_exp = create_acct(&mut manager, "Expenses:Uncategorized", None, None, None)?;
    let uncat_inc = create_acct(&mut manager, "Income:Uncategorized", None, None, None)?;

    let write_ofx = |name: &str,
                     currency: &str,
                     fitid: &str|
     -> std::io::Result<std::path::PathBuf> {
        let path = dir.path().join(name);
        fs::write(
            &path,
            format!(
                "OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>{currency}\n\
                 <BANKTRANLIST>\n\
                 <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260310120000<TRNAMT>-24.50<FITID>{fitid}<NAME>Whole Foods</STMTTRN>\n\
                 </BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n"
            ),
        )?;
        Ok(path)
    };

    let execute = |manager: &mut VaultManager, path: &std::path::Path| {
        manager.execute_import(
            &ExecuteImportInput {
                format: ImportFormat::Ofx,
                file_path: path.to_string_lossy().into_owned(),
                source_account_id: checking.clone(),
                fallback_expense_account_id: uncat_exp.clone(),
                fallback_income_account_id: uncat_inc.clone(),
                csv_mapping: None,
                skip_duplicates: false,
                apply_rules: false,
            },
            |_| {},
        )
    };

    // OFX declares EUR while the source account is pinned to USD.
    let eur_ofx = write_ofx("eur-statement.ofx", "EUR", "EUR-001")?;
    assert!(matches!(
        execute(&mut manager, &eur_ofx),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    let mut strict = manager.get_settings()?;
    strict.accounting_policy = AccountingPolicy::StrictAudit;
    strict.lock_before_date = Some("2026-04-01".to_string());
    manager.update_settings(strict)?;

    let usd_ofx = write_ofx("usd-statement.ofx", "USD", "USD-001")?;
    assert!(matches!(
        execute(&mut manager, &usd_ofx),
        Err(FinncaError::LockedPeriod { .. })
    ));

    // Scheduled templates reject currency mismatches upfront during upsert.
    assert!(matches!(
        manager.upsert_scheduled(UpsertScheduledInput {
            id: None,
            title: "Euro rent".to_string(),
            frequency: RecurrenceFrequency::Monthly,
            next_due_date: "2026-05-01".to_string(),
            template: ScheduledEntryTemplate {
                kind: QuickEntryKind::Expense,
                description: "Euro rent".to_string(),
                payee: String::new(),
                from_account_id: checking,
                to_account_id: uncat_exp,
                amount_expression: "10.00".to_string(),
                currency_code: Some("EUR".to_string()),
                tags: Vec::new(),
            },
            auto_post: false,
            is_active: true,
            anchor_day: None,
            end_date: None,
        }),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    Ok(())
}

#[test]
fn scheduled_template_rejects_cross_currency_income_and_transfer_pairs()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Scheduled Currency Vault", "USD")?;
    let usd_checking = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"), None, None)?;
    let eur_checking = create_acct(&mut manager, "Assets:Bank:EUR", Some("EUR"), None, None)?;
    let salary = create_acct(&mut manager, "Income:Salary", None, None, None)?;

    // Income template with multi-currency source and pinned destination rejects mismatched currency.
    assert!(matches!(
        manager.upsert_scheduled(UpsertScheduledInput {
            id: None,
            title: "Euro salary into USD bank".to_string(),
            frequency: RecurrenceFrequency::Monthly,
            next_due_date: "2026-05-01".to_string(),
            template: ScheduledEntryTemplate {
                kind: QuickEntryKind::Income,
                description: "Salary".to_string(),
                payee: String::new(),
                from_account_id: salary,
                to_account_id: usd_checking.clone(),
                amount_expression: "1000.00".to_string(),
                currency_code: Some("EUR".to_string()),
                tags: Vec::new(),
            },
            auto_post: false,
            is_active: true,
            anchor_day: None,
            end_date: None,
        }),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    // Cross-currency transfer template between USD and EUR accounts is rejected upfront.
    assert!(matches!(
        manager.upsert_scheduled(UpsertScheduledInput {
            id: None,
            title: "FX sweep".to_string(),
            frequency: RecurrenceFrequency::Monthly,
            next_due_date: "2026-05-01".to_string(),
            template: ScheduledEntryTemplate {
                kind: QuickEntryKind::Transfer,
                description: "USD to EUR".to_string(),
                payee: String::new(),
                from_account_id: usd_checking,
                to_account_id: eur_checking,
                amount_expression: "100.00".to_string(),
                currency_code: None,
                tags: Vec::new(),
            },
            auto_post: false,
            is_active: true,
            anchor_day: None,
            end_date: None,
        }),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    Ok(())
}

#[test]
fn beancount_two_leg_cross_currency_into_multi_currency_account_preserves_target_currency()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "FX Beancount Vault", "USD")?;
    let checking = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"), None, None)?;
    let uncat_exp = create_acct(&mut manager, "Expenses:Uncategorized", None, None, None)?;
    let uncat_inc = create_acct(&mut manager, "Income:Uncategorized", None, None, None)?;

    let bc_path = dir.path().join("cross-currency-expense.beancount");
    fs::write(
        &bc_path,
        concat!(
            "2026-01-01 open Assets:Bank:USD USD\n",
            "2026-01-01 open Expenses:Cloud:Infra\n\n",
            "2026-03-05 * \"Hetzner\" \"EU server bill\"\n",
            "  Assets:Bank:USD      -10.00 USD @ 0.90 EUR ; billed in USD\n",
            "  Expenses:Cloud:Infra  9.00 EUR ; EUR invoice\n",
        ),
    )?;

    let summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Beancount,
            file_path: bc_path.to_string_lossy().into_owned(),
            source_account_id: checking,
            fallback_expense_account_id: uncat_exp,
            fallback_income_account_id: uncat_inc,
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(summary.imported, 1);
    assert_eq!(summary.warnings, Vec::<String>::new());

    let page = manager.query_entries(&LedgerQueryFilter::default())?;
    assert_eq!(page.total_count, 1);
    let detail = manager.get_entry(&page.items[0].id)?;
    assert_eq!(detail.postings.len(), 4);

    let exp_posting = detail
        .postings
        .iter()
        .find(|p| p.account_path == "Expenses:Cloud:Infra")
        .ok_or("missing Expenses:Cloud:Infra posting")?;
    assert_eq!(exp_posting.currency_code, "EUR");
    assert_eq!(exp_posting.amount_minor, 900);
    assert_eq!(exp_posting.memo, "EUR invoice");
    let fx = exp_posting
        .fx_rate
        .as_ref()
        .ok_or("missing FX snapshot on cross-currency Beancount posting")?;
    assert_eq!(fx.from_currency, "USD");
    assert_eq!(fx.to_currency, "EUR");
    assert_eq!(fx.rate_decimal, "0.9");

    assert!(
        detail
            .postings
            .iter()
            .any(|p| p.account_path == "Trading:FX:USD" && p.amount_minor == 1000)
    );
    assert!(
        detail
            .postings
            .iter()
            .any(|p| p.account_path == "Trading:FX:EUR" && p.amount_minor == -900)
    );
    assert!(manager.audit_integrity()?.trial_balance_ok);
    Ok(())
}

#[test]
fn csv_import_rejects_foreign_inflow_and_filters_mismatched_rule_target()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "CSV Currency Guard Vault", "USD")?;
    let usd_bank = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"), None, None)?;
    let eur_bank = create_acct(&mut manager, "Assets:Bank:EUR", Some("EUR"), None, None)?;
    let uncat_exp = create_acct(&mut manager, "Expenses:Uncategorized", None, None, None)?;
    let uncat_inc = create_acct(&mut manager, "Income:Uncategorized", None, None, None)?;

    // Rule targets a EUR-pinned account; during a USD import it must be filtered out instead of aborting.
    let _rule = manager.upsert_rule(&UpsertRuleInput {
        id: None,
        name: "EUR Sweep Rule".to_string(),
        priority: 100,
        match_field: RuleMatchField::Payee,
        match_pattern: "eurostar".to_string(),
        target_account_id: eur_bank,
        tag_names: vec!["travel".to_string()],
        is_active: true,
    })?;

    // 1. Foreign-currency inflow (+50.00 EUR) into USD-pinned source account must fail with CurrencyMismatch.
    let eur_csv = dir.path().join("foreign-inflow.csv");
    fs::write(
        &eur_csv,
        "Date,Payee,Description,Amount,Currency\n\
         2026-03-04,Client EU,Wire transfer,50.00,EUR\n",
    )?;
    assert!(matches!(
        manager.execute_import(
            &ExecuteImportInput {
                format: ImportFormat::Csv,
                file_path: eur_csv.to_string_lossy().into_owned(),
                source_account_id: usd_bank.clone(),
                fallback_expense_account_id: uncat_exp.clone(),
                fallback_income_account_id: uncat_inc.clone(),
                csv_mapping: None,
                skip_duplicates: false,
                apply_rules: true,
            },
            |_| {},
        ),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    // 2. USD outflow matching the EUR-pinned rule target falls back cleanly to Expenses:Uncategorized.
    let usd_csv = dir.path().join("usd-with-eur-rule.csv");
    fs::write(
        &usd_csv,
        "Date,Payee,Description,Amount,Currency\n\
         2026-03-05,Eurostar,Rail ticket,-75.00,USD\n",
    )?;
    let summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Csv,
            file_path: usd_csv.to_string_lossy().into_owned(),
            source_account_id: usd_bank,
            fallback_expense_account_id: uncat_exp,
            fallback_income_account_id: uncat_inc,
            csv_mapping: None,
            skip_duplicates: false,
            apply_rules: true,
        },
        |_| {},
    )?;
    assert_eq!(summary.imported, 1);

    let page = manager.query_entries(&LedgerQueryFilter::default())?;
    assert_eq!(page.total_count, 1);
    assert!(
        page.items[0]
            .account_paths
            .contains(&"Expenses:Uncategorized".to_string())
    );
    assert!(
        !page.items[0]
            .account_paths
            .contains(&"Assets:Bank:EUR".to_string())
    );
    assert!(manager.audit_integrity()?.trial_balance_ok);
    Ok(())
}

#[test]
fn beancount_preview_and_execute_match_for_dedup_and_unbalanced_multi_leg()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Beancount Parity Vault", "USD")?;
    let unrelated_checking = create_acct(
        &mut manager,
        "Assets:Bank:Unrelated",
        Some("USD"),
        None,
        None,
    )?;
    let uncat_exp = create_acct(&mut manager, "Expenses:Uncategorized", None, None, None)?;
    let uncat_inc = create_acct(&mut manager, "Income:Uncategorized", None, None, None)?;

    let bc_path = dir.path().join("parity.beancount");
    fs::write(
        &bc_path,
        concat!(
            "2026-01-01 open Assets:Bank:USD USD\n",
            "2026-01-01 open Expenses:Cloud\n",
            "2026-01-01 open Expenses:Fees\n",
            "2026-01-01 open Expenses:Food\n\n",
            "2026-03-01 * \"Bakery\" \"Bread\"\n",
            "  Expenses:Food    12.00 USD\n",
            "  Assets:Bank:USD -12.00 USD\n\n",
            "2026-03-02 * \"Broken FX\" \"3-leg cross currency without Trading:FX\"\n",
            "  Assets:Bank:USD -10.00 USD\n",
            "  Expenses:Cloud    6.00 EUR\n",
            "  Expenses:Fees     3.00 EUR\n",
        ),
    )?;

    let preview1 = manager.preview_import(&PreviewImportInput {
        format: ImportFormat::Beancount,
        file_path: bc_path.to_string_lossy().into_owned(),
        source_account_id: Some(unrelated_checking.clone()),
        csv_mapping: None,
    })?;
    assert_eq!(preview1.total_rows, 1);
    assert_eq!(preview1.duplicate_count, 0);
    assert_eq!(preview1.warnings.len(), 1);
    assert!(preview1.warnings[0].contains("unbalanced"));

    let exec1 = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Beancount,
            file_path: bc_path.to_string_lossy().into_owned(),
            source_account_id: unrelated_checking.clone(),
            fallback_expense_account_id: uncat_exp.clone(),
            fallback_income_account_id: uncat_inc.clone(),
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(exec1.imported, 1);
    assert_eq!(exec1.skipped_duplicates, 0);
    assert_eq!(exec1.warnings.len(), 1);

    // Second preview with an unrelated source_account_id must still detect vault-wide Beancount duplicate.
    let preview2 = manager.preview_import(&PreviewImportInput {
        format: ImportFormat::Beancount,
        file_path: bc_path.to_string_lossy().into_owned(),
        source_account_id: Some(unrelated_checking.clone()),
        csv_mapping: None,
    })?;
    assert_eq!(preview2.total_rows, 1);
    assert_eq!(preview2.duplicate_count, 1);

    let exec2 = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Beancount,
            file_path: bc_path.to_string_lossy().into_owned(),
            source_account_id: unrelated_checking,
            fallback_expense_account_id: uncat_exp,
            fallback_income_account_id: uncat_inc,
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(exec2.imported, 0);
    assert_eq!(exec2.skipped_duplicates, 1);
    Ok(())
}

#[test]
fn beancount_export_sanitizes_newlines_in_reference_and_posting_memos()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Export Sanitize Vault", "USD")?;
    let checking = create_acct(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        None,
        None,
    )?;
    let expense = create_acct(&mut manager, "Expenses:Office", None, None, None)?;

    let _entry =
        manager.create_split_entry(finnca_vault::repositories::ledger::CreateSplitEntryInput {
            entry_date: "2026-03-10".to_string(),
            description: "Stationery\norder".to_string(),
            payee: "Paper Co".to_string(),
            lines: vec![
                SplitLineInput {
                    account_id: expense.clone(),
                    currency_code: "USD".to_string(),
                    debit_expression: Some("42.00".to_string()),
                    credit_expression: None,
                    memo: "Line one\r\nLine two".to_string(),
                },
                SplitLineInput {
                    account_id: checking.clone(),
                    currency_code: "USD".to_string(),
                    debit_expression: None,
                    credit_expression: Some("42.00".to_string()),
                    memo: "Bank\nmemo".to_string(),
                },
            ],
            tags: Vec::new(),
            save_as_draft: false,
            reference_no: Some("INV-99\r\nPO-200".to_string()),
            idempotency_key: None,
        })?;

    let bc_out = dir.path().join("sanitized.beancount");
    let exported = manager.export_ledger(ExportFormat::Beancount, &bc_out, |_| {})?;
    assert_eq!(exported.entry_count, 1);

    let content = fs::read_to_string(&bc_out)?;
    assert!(!content.contains('\r'));
    assert!(content.contains("  ; ref: INV-99 PO-200\n"));
    assert!(content.contains("  Expenses:Office  42.00 USD ; Line one Line two\n"));
    assert!(content.contains("  Assets:Bank:Checking  -42.00 USD ; Bank memo\n"));

    // Verify exported Beancount parses cleanly back into a single candidate with zero warnings.
    let preview = manager.preview_import(&PreviewImportInput {
        format: ImportFormat::Beancount,
        file_path: bc_out.to_string_lossy().into_owned(),
        source_account_id: Some(checking),
        csv_mapping: None,
    })?;
    assert_eq!(preview.total_rows, 1);
    assert_eq!(preview.warnings, Vec::<String>::new());
    Ok(())
}

fn verify_encrypted_backup_roundtrip(
    manager: &VaultManager,
    dir: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error>> {
    let backup_path = dir.join("vault-backup.finnca");
    let mut backup_progress = Vec::new();
    let backup = manager.export_encrypted_backup(&backup_path, |p| backup_progress.push(p))?;
    assert!(backup.integrity_verified);
    assert!(backup.size_bytes > 64);
    assert!(backup_progress.last().is_some_and(|p| p.percent == 100));

    let reopened = VaultConnection::open_existing(&backup_path, "strong-test-password")?;
    let report = reopened.verify_integrity()?;
    assert!(report.cipher_ok);
    assert!(report.sqlite_ok);
    assert!(report.trial_balance_ok);

    assert!(matches!(
        VaultConnection::open_existing(&backup_path, "wrong-password"),
        Err(FinncaError::InvalidPassphrase)
    ));
    Ok(())
}

#[test]
fn account_classification_roundtrips_through_json_export_and_beancount_import()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "Export Metadata Vault", "USD")?;
    manager.create_account(CreateAccountInput {
        path: "Assets:Investments:Brokerage".to_string(),
        currency_code: Some("USD".to_string()),
        description: "Brokerage".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: Some(CashFlowActivity::Financing),
        is_cash_equivalent: Some(true),
    })?;

    let json_out = dir.path().join("metadata.json");
    manager.export_ledger(ExportFormat::Json, &json_out, |_| {})?;
    let json_text = fs::read_to_string(&json_out)?;
    assert!(json_text.contains("\"cashFlowActivity\": \"Financing\""));
    assert!(json_text.contains("\"isCashEquivalent\": true"));

    let import_dir = tempdir()?;
    let mut import_manager =
        setup_empty_vault(import_dir.path(), "Beancount Metadata Vault", "USD")?;
    let checking = create_acct(
        &mut import_manager,
        "Assets:Bank:Checking",
        Some("USD"),
        None,
        None,
    )?;
    let fallback_exp = create_acct(
        &mut import_manager,
        "Expenses:Uncategorized",
        None,
        None,
        None,
    )?;
    let fallback_inc = create_acct(
        &mut import_manager,
        "Income:Uncategorized",
        None,
        None,
        None,
    )?;

    let bc_path = import_dir.path().join("metadata.beancount");
    fs::write(
        &bc_path,
        concat!(
            "2026-01-01 open Assets:Bank:Checking USD\n",
            "2026-01-01 open Assets:Investments:Brokerage USD\n",
            "2026-01-01 open Expenses:Brokerage\n\n",
            "2026-02-01 * \"Broker\" \"Buy and fee\"\n",
            "  Assets:Investments:Brokerage  100.00 USD\n",
            "  Expenses:Brokerage             10.00 USD\n",
            "  Assets:Bank:Checking        -110.00 USD\n",
        ),
    )?;
    import_manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Beancount,
            file_path: bc_path.to_string_lossy().into_owned(),
            source_account_id: checking,
            fallback_expense_account_id: fallback_exp,
            fallback_income_account_id: fallback_inc,
            csv_mapping: None,
            skip_duplicates: false,
            apply_rules: false,
        },
        |_| {},
    )?;

    let accounts = import_manager.list_accounts(&AccountFilter::default())?;
    let brokerage = accounts
        .iter()
        .find(|account| account.path == "Assets:Investments:Brokerage")
        .ok_or("missing imported brokerage account")?;
    assert_eq!(brokerage.cash_flow_activity, CashFlowActivity::Investing);
    assert!(!brokerage.is_cash_equivalent);
    let fees = accounts
        .iter()
        .find(|account| account.path == "Expenses:Brokerage")
        .ok_or("missing imported brokerage expense")?;
    assert_eq!(fees.cash_flow_activity, CashFlowActivity::Operating);
    assert!(!fees.is_cash_equivalent);

    Ok(())
}

#![allow(missing_docs, clippy::too_many_lines)]

mod common;

use std::fs;

use finnca_core::{
    FinncaError, FxRateType, JournalStatus, QuickEntryKind, ReconcileState, StarterTemplate,
};
use finnca_vault::{
    AccountFilter, AccountRegisterFilter, AccountingPolicy, BudgetPeriod,
    CompleteReconciliationInput, CreateAccountInput, CreateQuickEntryInput, CreateSplitEntryInput,
    CreateVaultInput, CsvColumnMapping, ExecuteImportInput, ExportFormat, ImportFormat,
    LedgerQueryFilter, PreviewImportInput, RecordFxRateInput, RecurrenceFrequency,
    ReverseEntryInput, RuleMatchField, ScheduledEntryTemplate, SplitLineInput, TimeRange,
    UpdateAccountInput, UpdateEntryInput, UpsertBudgetInput, UpsertRuleInput, UpsertScheduledInput,
    VaultManager,
};
use tempfile::tempdir;

fn setup_standard_vault(
    base_currency: &str,
) -> Result<(tempfile::TempDir, VaultManager, String), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager =
        VaultManager::with_kdf_params(dir.path().to_path_buf(), common::fast_test_kdf())?;
    let session = manager.create_vault(CreateVaultInput {
        name: "Accuracy Vault".to_string(),
        password: "VaultPassword!2026".to_string(),
        confirm_password: "VaultPassword!2026".to_string(),
        base_currency: base_currency.to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;
    Ok((dir, manager, session.vault_id))
}

fn find_account_id(
    manager: &VaultManager,
    path: &str,
) -> Result<String, Box<dyn std::error::Error>> {
    let accounts = manager.list_accounts(&AccountFilter::default())?;
    accounts
        .into_iter()
        .find(|a| a.path == path)
        .map(|a| a.id)
        .ok_or_else(|| format!("missing account {path}").into())
}

#[test]
fn balance_sheet_detects_corrupted_unbalanced_books_instead_of_hiding_in_cta()
-> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, _vid) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;

    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-01-10".to_string(),
        description: "Paycheck".to_string(),
        payee: "Acme Corp".to_string(),
        from_account_id: salary_id,
        to_account_id: cash_id.clone(),
        amount_expression: "1000.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    let valid_bs = manager.get_balance_sheet("2026-01-31")?;
    assert!(valid_bs.equation_balanced);
    assert_eq!(valid_bs.translation_adjustment_minor, 0);

    // Simulate legacy/corrupted data by removing the guard trigger on this test connection only.
    let conn = manager.active_connection_mut()?.conn_mut();
    conn.execute_batch("DROP TRIGGER trg_postings_financial_immutable;")?;
    conn.execute(
        "UPDATE postings SET amount_minor = 150000 WHERE account_id = ?1",
        [&cash_id],
    )?;

    let corrupted_bs = manager.get_balance_sheet("2026-01-31")?;
    assert!(!corrupted_bs.equation_balanced);
    assert_eq!(corrupted_bs.translation_adjustment_minor, 0);
    assert_ne!(
        corrupted_bs.total_assets_minor,
        corrupted_bs.total_liabilities_and_equity_minor
    );
    Ok(())
}

#[test]
fn non_cash_assets_route_to_investing_cash_flow_and_stay_out_of_liquid_cash()
-> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, _vid) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;
    let equip = manager.create_account(CreateAccountInput {
        path: "Assets:Fixed:Equipment".to_string(),
        currency_code: Some("USD".to_string()),
        description: "Workstation hardware".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;

    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-02-01".to_string(),
        description: "Income".to_string(),
        payee: "Client".to_string(),
        from_account_id: salary_id,
        to_account_id: cash_id.clone(),
        amount_expression: "5000.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-02-10".to_string(),
        description: "Buy Laptop".to_string(),
        payee: "Apple".to_string(),
        from_account_id: cash_id,
        to_account_id: equip.id,
        amount_expression: "2000.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    let cf = manager.get_cash_flow_statement("2026-02-01", "2026-02-28")?;
    assert_eq!(cf.operating_net_minor, 500_000);
    assert_eq!(cf.investing_net_minor, -200_000);
    assert_eq!(cf.financing_net_minor, 0);
    assert_eq!(cf.beginning_cash_minor, 0);
    assert_eq!(cf.ending_cash_minor, 300_000);
    assert_eq!(cf.net_cash_change_minor, 300_000);

    let vis = manager.get_visual_analytics("2026-02-01", "2026-02-28")?;
    assert_eq!(vis.liquid_assets_minor, 300_000);
    Ok(())
}

#[test]
fn posted_entries_are_immutable_while_drafts_remain_editable()
-> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, _vid) = setup_standard_vault("USD")?;
    manager.set_currency_active("EUR", true)?;

    let usd_cash = find_account_id(&manager, "Assets:Cash")?;
    let eur_bank = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:EUR".to_string(),
        currency_code: Some("EUR".to_string()),
        description: "Euro account".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let exp_food = find_account_id(&manager, "Expenses:Food")?;

    let posted = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-03-05".to_string(),
        description: "USD -> EUR".to_string(),
        payee: "Wise".to_string(),
        from_account_id: usd_cash.clone(),
        to_account_id: eur_bank.id.clone(),
        amount_expression: "100.00".to_string(),
        currency_code: None,
        target_amount_expression: Some("90.00".to_string()),
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    let cash_posting_id = posted
        .postings
        .iter()
        .find(|p| p.account_id == usd_cash)
        .ok_or("missing cash posting")?
        .id
        .clone();
    manager.update_posting_reconcile_state(&[cash_posting_id], ReconcileState::Cleared)?;

    let posted_lines: Vec<SplitLineInput> = posted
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
            id: posted.id.clone(),
            entry_date: "2026-03-06".to_string(),
            description: "Tampered posted entry".to_string(),
            payee: "Wise".to_string(),
            reference_no: String::new(),
            lines: posted_lines.clone(),
            tags: Vec::new(),
        }),
        Err(FinncaError::ImmutableEntry { .. })
    ));
    assert!(matches!(
        manager.delete_entry(&posted.id),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    // Draft entries remain editable with their FX snapshots preserved only while cross-currency.
    let draft = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-03-05".to_string(),
        description: "Draft USD -> EUR".to_string(),
        payee: "Wise".to_string(),
        from_account_id: usd_cash.clone(),
        to_account_id: eur_bank.id.clone(),
        amount_expression: "100.00".to_string(),
        currency_code: None,
        target_amount_expression: Some("90.00".to_string()),
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: true,
        reference_no: None,
        idempotency_key: None,
    })?;
    let fx_id_before = draft
        .postings
        .iter()
        .find_map(|p| p.fx_rate.as_ref().map(|r| r.id.clone()));
    assert!(fx_id_before.is_some());

    let updated_multi = manager.update_entry(UpdateEntryInput {
        id: draft.id.clone(),
        entry_date: "2026-03-06".to_string(),
        description: "Draft USD -> EUR revised".to_string(),
        payee: "Wise".to_string(),
        reference_no: String::new(),
        lines: posted_lines,
        tags: Vec::new(),
    })?;
    let fx_after_multi = updated_multi
        .postings
        .iter()
        .find_map(|p| p.fx_rate.as_ref().map(|r| r.id.clone()));
    assert_eq!(fx_after_multi, fx_id_before);

    let updated_single = manager.update_entry(UpdateEntryInput {
        id: draft.id,
        entry_date: "2026-03-06".to_string(),
        description: "Draft converted single USD".to_string(),
        payee: "Wise".to_string(),
        reference_no: String::new(),
        lines: vec![
            SplitLineInput {
                account_id: exp_food,
                currency_code: "USD".to_string(),
                debit_expression: Some("100.00".to_string()),
                credit_expression: None,
                memo: String::new(),
            },
            SplitLineInput {
                account_id: usd_cash,
                currency_code: "USD".to_string(),
                debit_expression: None,
                credit_expression: Some("100.00".to_string()),
                memo: String::new(),
            },
        ],
        tags: Vec::new(),
    })?;
    assert!(updated_single.postings.iter().all(|p| p.fx_rate.is_none()));
    Ok(())
}

#[test]
fn import_csv_dmy_comma_decimals_intrafile_dedupe_and_ofx_fitid()
-> Result<(), Box<dyn std::error::Error>> {
    let (dir, mut manager, _vid) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let food_id = find_account_id(&manager, "Expenses:Food")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;

    let csv_path = dir.path().join("eu.csv");
    fs::write(
        &csv_path,
        "Date;Description;Payee;Amount\n25/03/2026;Groceries;Aldi;-1.234,56\n25/03/2026;Groceries;Aldi;-1.234,56\n26/03/2026;Bonus;Employer;2.500,00\n",
    )?;
    let csv_summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Csv,
            file_path: csv_path.to_string_lossy().into_owned(),
            source_account_id: cash_id.clone(),
            fallback_expense_account_id: food_id.clone(),
            fallback_income_account_id: salary_id.clone(),
            csv_mapping: Some(CsvColumnMapping {
                date_col: 0,
                description_col: 1,
                payee_col: Some(2),
                amount_col: 3,
                currency_col: None,
                has_header: true,
                delimiter: Some(";".to_string()),
                date_format: Some("DD/MM/YYYY".to_string()),
                decimal_separator: Some(",".to_string()),
                auto_detect_columns: false,
            }),
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(csv_summary.imported, 2);
    assert_eq!(csv_summary.skipped_duplicates, 1);

    // Same-day identical-amount OFX transactions with distinct <FITID> both import.
    let ofx_path = dir.path().join("txns.ofx");
    fs::write(
        &ofx_path,
        "<OFX><STMTTRN><DTPOSTED>20260401120000<TRNAMT>-4.50<FITID>FIT-1<NAME>Cafe<MEMO>Coffee</STMTTRN><STMTTRN><DTPOSTED>20260401140000<TRNAMT>-4.50<FITID>FIT-2<NAME>Cafe<MEMO>Coffee</STMTTRN></OFX>",
    )?;
    let ofx_summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Ofx,
            file_path: ofx_path.to_string_lossy().into_owned(),
            source_account_id: cash_id,
            fallback_expense_account_id: food_id,
            fallback_income_account_id: salary_id,
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(ofx_summary.imported, 2);
    assert_eq!(ofx_summary.skipped_duplicates, 0);
    Ok(())
}

#[test]
fn beancount_priced_multileg_auto_inserts_trading_fx_legs() -> Result<(), Box<dyn std::error::Error>>
{
    let (dir, mut manager, _vid) = setup_standard_vault("USD")?;
    manager.set_currency_active("EUR", true)?;

    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let food_id = find_account_id(&manager, "Expenses:Food")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;

    let bean_path = dir.path().join("fx.beancount");
    fs::write(
        &bean_path,
        r#"2026-04-05 * "Flight" "EUR ticket converted to USD"
  Assets:Bank:Euro -100.00 EUR @ 1.10 USD
  Expenses:Travel 110.00 USD
"#,
    )?;
    let summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Beancount,
            file_path: bean_path.to_string_lossy().into_owned(),
            source_account_id: cash_id,
            fallback_expense_account_id: food_id,
            fallback_income_account_id: salary_id,
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(summary.imported, 1);

    let page = manager.query_entries(&LedgerQueryFilter::default())?;
    assert!(page.books_balanced);
    let detail = manager.get_entry(&page.items[0].id)?;
    assert!(
        detail
            .postings
            .iter()
            .any(|p| p.account_path.starts_with("Trading:FX:"))
    );
    Ok(())
}

#[test]
fn budget_cumulative_rollover_income_sign_and_account_rename_cascade()
-> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, _vid) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let food_id = find_account_id(&manager, "Expenses:Food")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;

    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-01-15".to_string(),
        description: "Jan Food".to_string(),
        payee: "Market".to_string(),
        from_account_id: cash_id.clone(),
        to_account_id: food_id.clone(),
        amount_expression: "200.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-02-15".to_string(),
        description: "Feb Food".to_string(),
        payee: "Market".to_string(),
        from_account_id: cash_id.clone(),
        to_account_id: food_id.clone(),
        amount_expression: "300.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-03-01".to_string(),
        description: "Mar Salary".to_string(),
        payee: "Employer".to_string(),
        from_account_id: salary_id,
        to_account_id: cash_id,
        amount_expression: "1000.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    // Limit 500/mo from Jan: Jan left +300 -> Feb eff 800, spent 300 -> Mar carry +500!
    let food_budget = manager.upsert_budget(UpsertBudgetInput {
        id: None,
        account_path_prefix: "Expenses:Food".to_string(),
        currency_code: "USD".to_string(),
        limit_expression: "500.00".to_string(),
        period_type: BudgetPeriod::Monthly,
        rollover: true,
        is_active: true,
        start_date: Some("2026-01-01".to_string()),
    })?;

    let _income_budget = manager.upsert_budget(UpsertBudgetInput {
        id: None,
        account_path_prefix: "Income:Salary".to_string(),
        currency_code: "USD".to_string(),
        limit_expression: "1500.00".to_string(),
        period_type: BudgetPeriod::Monthly,
        rollover: false,
        is_active: true,
        start_date: Some("2026-03-01".to_string()),
    })?;

    let mar_budgets = manager.list_budgets(Some("2026-03-15"))?;
    let fb = mar_budgets
        .iter()
        .find(|b| b.id == food_budget.id)
        .ok_or("missing food budget")?;
    assert_eq!(fb.rollover_carry_minor, 50_000);
    assert_eq!(fb.effective_limit_minor, 100_000);

    let ib = mar_budgets
        .iter()
        .find(|b| b.account_path_prefix == "Income:Salary")
        .ok_or("missing income budget")?;
    assert_eq!(ib.spent_minor, 100_000);

    // Rename Expenses:Food -> Expenses:Dining and verify budget prefix cascades.
    manager.update_account(UpdateAccountInput {
        id: food_id,
        path: "Expenses:Dining".to_string(),
        description: "Dining & food".to_string(),
        is_placeholder: None,
        cash_flow_activity: None,
        is_cash_equivalent: None,
        currency_code: None,
        cascade_children: true,
    })?;
    let after_rename = manager.list_budgets(Some("2026-03-15"))?;
    assert!(
        after_rename
            .iter()
            .any(|b| b.id == food_budget.id && b.account_path_prefix == "Expenses:Dining")
    );
    Ok(())
}

#[test]
fn reconciliation_undo_restores_prior_states_and_dates_must_increase()
-> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, _vid) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;

    let jan = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-01-10".to_string(),
        description: "Jan Deposit".to_string(),
        payee: "Client".to_string(),
        from_account_id: salary_id.clone(),
        to_account_id: cash_id.clone(),
        amount_expression: "250.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    let jan_cleared = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-01-20".to_string(),
        description: "Jan Cleared Deposit".to_string(),
        payee: "Client".to_string(),
        from_account_id: salary_id.clone(),
        to_account_id: cash_id.clone(),
        amount_expression: "50.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    let future = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-02-05".to_string(),
        description: "Feb Deposit".to_string(),
        payee: "Client".to_string(),
        from_account_id: salary_id,
        to_account_id: cash_id.clone(),
        amount_expression: "100.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    let cash_posting_id =
        |entry: &finnca_vault::LedgerEntryDetail| -> Result<String, Box<dyn std::error::Error>> {
            Ok(entry
                .postings
                .iter()
                .find(|p| p.account_id == cash_id)
                .ok_or("missing cash posting")?
                .id
                .clone())
        };
    let jan_pid = cash_posting_id(&jan)?;
    let jan_cleared_pid = cash_posting_id(&jan_cleared)?;
    let feb_pid = cash_posting_id(&future)?;
    manager.update_posting_reconcile_state(
        std::slice::from_ref(&jan_cleared_pid),
        ReconcileState::Cleared,
    )?;

    let err_future = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: cash_id.clone(),
        statement_date: "2026-01-31".to_string(),
        statement_balance_expression: "400.00".to_string(),
        posting_ids: vec![jan_pid.clone(), jan_cleared_pid.clone(), feb_pid.clone()],
    });
    assert!(matches!(err_future, Err(FinncaError::StorageError { .. })));

    let rec = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: cash_id.clone(),
        statement_date: "2026-01-31".to_string(),
        statement_balance_expression: "300.00".to_string(),
        posting_ids: vec![jan_pid.clone(), jan_cleared_pid.clone()],
    })?;
    assert_eq!(rec.posting_count, 2);

    for (attempted_date, expected_last) in
        [("2026-01-31", "2026-01-31"), ("2026-01-15", "2026-01-31")]
    {
        let err = manager.complete_reconciliation(CompleteReconciliationInput {
            account_id: cash_id.clone(),
            statement_date: attempted_date.to_string(),
            statement_balance_expression: "300.00".to_string(),
            posting_ids: Vec::new(),
        });
        assert!(matches!(
            err,
            Err(FinncaError::ReconciliationDateNotIncreasing {
                ref account_path,
                ref last_statement_date,
                ref statement_date,
            }) if account_path == "Assets:Cash"
                && last_statement_date == expected_last
                && statement_date == attempted_date
        ));
    }

    let feb_rec = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: cash_id.clone(),
        statement_date: "2026-02-28".to_string(),
        statement_balance_expression: "400.00".to_string(),
        posting_ids: vec![feb_pid.clone()],
    })?;
    assert_eq!(feb_rec.posting_count, 1);

    let err_regression = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: cash_id.clone(),
        statement_date: "2026-02-27".to_string(),
        statement_balance_expression: "400.00".to_string(),
        posting_ids: Vec::new(),
    });
    assert!(matches!(
        err_regression,
        Err(FinncaError::ReconciliationDateNotIncreasing {
            ref last_statement_date,
            ..
        }) if last_statement_date == "2026-02-28"
    ));

    let mut settings = manager.get_settings()?;
    settings.accounting_policy = AccountingPolicy::StrictAudit;
    manager.update_settings(settings.clone())?;
    assert!(matches!(
        manager.undo_reconciliation(&rec.id),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    settings.accounting_policy = AccountingPolicy::FlexiblePersonal;
    manager.update_settings(settings)?;

    // Only the latest reconciliation for an account may be undone.
    assert!(matches!(
        manager.undo_reconciliation(&rec.id),
        Err(FinncaError::StorageError { .. })
    ));

    assert_eq!(manager.undo_reconciliation(&feb_rec.id)?, 1);
    assert_eq!(manager.undo_reconciliation(&rec.id)?, 2);

    let session_after = manager.get_reconciliation_session(&cash_id)?;
    assert_eq!(session_after.last_reconciled_balance_minor, 0);
    assert_eq!(session_after.cleared_balance_minor, 5_000);
    assert!(
        session_after
            .candidate_postings
            .iter()
            .all(|p| p.reconcile_state != ReconcileState::Reconciled)
    );
    let restored_jan = session_after
        .candidate_postings
        .iter()
        .find(|p| p.posting_id == jan_pid)
        .ok_or("missing jan posting after undo")?;
    let restored_jan_cleared = session_after
        .candidate_postings
        .iter()
        .find(|p| p.posting_id == jan_cleared_pid)
        .ok_or("missing jan cleared posting after undo")?;
    let restored_feb = session_after
        .candidate_postings
        .iter()
        .find(|p| p.posting_id == feb_pid)
        .ok_or("missing feb posting after undo")?;
    assert_eq!(restored_jan.reconcile_state, ReconcileState::Uncleared);
    assert_eq!(
        restored_jan_cleared.reconcile_state,
        ReconcileState::Cleared
    );
    assert_eq!(restored_feb.reconcile_state, ReconcileState::Uncleared);

    {
        let conn = manager.active_connection_mut()?.conn_mut();
        let voided: i64 = conn.query_row(
            "SELECT COUNT(*) FROM reconciliations WHERE voided_at IS NOT NULL",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(voided, 2, "undo must void records instead of deleting them");
        let undo_audits: i64 = conn.query_row(
            "SELECT COUNT(*) FROM audit_log WHERE action = 'reconciliation.undo'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(undo_audits, 2);
    }

    let mut locked = manager.get_settings()?;
    locked.lock_before_date = Some("2026-03-01".to_string());
    manager.update_settings(locked)?;
    assert!(matches!(
        manager.complete_reconciliation(CompleteReconciliationInput {
            account_id: cash_id.clone(),
            statement_date: "2026-02-28".to_string(),
            statement_balance_expression: "100.00".to_string(),
            posting_ids: vec![feb_pid],
        }),
        Err(FinncaError::LockedPeriod { .. })
    ));
    Ok(())
}

#[test]
fn scheduled_biweekly_anchor_day_end_date_and_auto_post_on_unlock()
-> Result<(), Box<dyn std::error::Error>> {
    let (dir, mut manager, vault_id) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let food_id = find_account_id(&manager, "Expenses:Food")?;

    let monthly = manager.upsert_scheduled(UpsertScheduledInput {
        id: None,
        title: "Month-end Rent".to_string(),
        frequency: RecurrenceFrequency::Monthly,
        next_due_date: "2026-01-31".to_string(),
        template: ScheduledEntryTemplate {
            kind: QuickEntryKind::Expense,
            description: "Rent".to_string(),
            payee: "Landlord".to_string(),
            from_account_id: cash_id.clone(),
            to_account_id: food_id.clone(),
            amount_expression: "100.00".to_string(),
            currency_code: None,
            tags: Vec::new(),
        },
        auto_post: false,
        is_active: true,
        anchor_day: Some(31),
        end_date: Some("2026-03-31".to_string()),
    })?;
    manager.skip_scheduled(&monthly.id)?;
    let after_feb = manager
        .list_scheduled(Some("2026-02-01"))?
        .into_iter()
        .find(|s| s.id == monthly.id)
        .ok_or("missing after_feb")?;
    assert_eq!(after_feb.next_due_date, "2026-02-28");
    manager.skip_scheduled(&monthly.id)?;
    let after_mar = manager
        .list_scheduled(Some("2026-02-01"))?
        .into_iter()
        .find(|s| s.id == monthly.id)
        .ok_or("missing after_mar")?;
    assert_eq!(after_mar.next_due_date, "2026-03-31");
    manager.skip_scheduled(&monthly.id)?;
    let after_end = manager
        .list_scheduled(Some("2026-02-01"))?
        .into_iter()
        .find(|s| s.id == monthly.id)
        .ok_or("missing after_end")?;
    assert!(!after_end.is_active);

    // BiWeekly + past due auto_post executes automatically upon vault unlock.
    let biweekly = manager.upsert_scheduled(UpsertScheduledInput {
        id: None,
        title: "Biweekly Gym".to_string(),
        frequency: RecurrenceFrequency::BiWeekly,
        next_due_date: "2020-01-01".to_string(),
        template: ScheduledEntryTemplate {
            kind: QuickEntryKind::Expense,
            description: "Gym".to_string(),
            payee: "Club".to_string(),
            from_account_id: cash_id,
            to_account_id: food_id,
            amount_expression: "25.00".to_string(),
            currency_code: None,
            tags: Vec::new(),
        },
        auto_post: true,
        is_active: true,
        anchor_day: None,
        end_date: Some("2020-01-16".to_string()),
    })?;
    drop(manager);

    let mut reopened =
        VaultManager::with_kdf_params(dir.path().to_path_buf(), common::fast_test_kdf())?;
    reopened.unlock_vault(&vault_id, "VaultPassword!2026")?;
    let auto_posted = reopened.run_auto_post_due_scheduled(Some("2020-01-20"))?;
    assert_eq!(auto_posted.len(), 2);
    let item = reopened
        .list_scheduled(Some("2020-01-20"))?
        .into_iter()
        .find(|s| s.id == biweekly.id)
        .ok_or("missing biweekly item")?;
    assert!(!item.is_active);

    let posted_occurrences: i64 = reopened.active_connection_mut()?.conn_mut().query_row(
        "SELECT COUNT(*) FROM scheduled_occurrences WHERE scheduled_entry_id = ?1 AND status = 'Posted'",
        [&biweekly.id],
        |row| row.get(0),
    )?;
    assert_eq!(posted_occurrences, 2);

    // Replaying a due date that was already posted returns the original entry
    // instead of double-booking it.
    reopened.active_connection_mut()?.conn_mut().execute(
        "UPDATE scheduled_entries SET next_due_date = '2020-01-01', is_active = 1 WHERE id = ?1",
        [&biweekly.id],
    )?;
    let replayed = reopened.post_scheduled_now(&biweekly.id, None)?;
    assert_eq!(replayed.entry_date, "2020-01-01");
    let occurrence_rows: i64 = reopened.active_connection_mut()?.conn_mut().query_row(
        "SELECT COUNT(*) FROM scheduled_occurrences WHERE scheduled_entry_id = ?1 AND due_date = '2020-01-01'",
        [&biweekly.id],
        |row| row.get(0),
    )?;
    assert_eq!(occurrence_rows, 1);
    Ok(())
}

#[test]
fn scheduled_auto_post_isolates_failures_and_records_them() -> Result<(), Box<dyn std::error::Error>>
{
    let (_dir, mut manager, _vault_id) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let food_id = find_account_id(&manager, "Expenses:Food")?;
    let doomed = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:Doomed".to_string(),
        currency_code: Some("USD".to_string()),
        description: "Soon archived".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;

    let make_schedule = |title: &str, from: &str| UpsertScheduledInput {
        id: None,
        title: title.to_string(),
        frequency: RecurrenceFrequency::Monthly,
        next_due_date: "2026-01-05".to_string(),
        template: ScheduledEntryTemplate {
            kind: QuickEntryKind::Expense,
            description: title.to_string(),
            payee: String::new(),
            from_account_id: from.to_string(),
            to_account_id: food_id.clone(),
            amount_expression: "10.00".to_string(),
            currency_code: None,
            tags: Vec::new(),
        },
        auto_post: true,
        is_active: true,
        anchor_day: None,
        end_date: Some("2026-01-05".to_string()),
    };
    let failing = manager.upsert_scheduled(make_schedule("A failing", &doomed.id))?;
    let healthy = manager.upsert_scheduled(make_schedule("B healthy", &cash_id))?;
    manager.archive_account(&doomed.id, true)?;

    let posted = manager.run_auto_post_due_scheduled(Some("2026-01-05"))?;
    assert_eq!(posted.len(), 1);
    assert_eq!(posted[0].description, "B healthy");

    let conn = manager.active_connection_mut()?.conn_mut();
    let (failed_status, failed_error): (String, Option<String>) = conn.query_row(
        "SELECT status, error_message FROM scheduled_occurrences WHERE scheduled_entry_id = ?1",
        [&failing.id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(failed_status, "Failed");
    assert!(failed_error.is_some_and(|msg| msg.contains("archived")));
    let still_due: String = conn.query_row(
        "SELECT next_due_date FROM scheduled_entries WHERE id = ?1",
        [&failing.id],
        |row| row.get(0),
    )?;
    assert_eq!(still_due, "2026-01-05");
    let healthy_occurrences: i64 = conn.query_row(
        "SELECT COUNT(*) FROM scheduled_occurrences WHERE scheduled_entry_id = ?1 AND status = 'Posted'",
        [&healthy.id],
        |row| row.get(0),
    )?;
    assert_eq!(healthy_occurrences, 1);
    Ok(())
}

#[test]
fn stage2b_register_window_tags_payees_bulk_telemetry_audit_export_and_multi_pnl()
-> Result<(), Box<dyn std::error::Error>> {
    let (dir, mut manager, vault_id) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let food_id = find_account_id(&manager, "Expenses:Food")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;

    let d1 = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-01-10".to_string(),
        description: "Coffee".to_string(),
        payee: "BlueBottle".to_string(),
        from_account_id: cash_id.clone(),
        to_account_id: food_id.clone(),
        amount_expression: "5.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: vec!["Caffeine".to_string()],
        save_as_draft: true,
        reference_no: None,
        idempotency_key: None,
    })?;
    let p2 = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-02-12".to_string(),
        description: "Salary".to_string(),
        payee: "Acme Corp".to_string(),
        from_account_id: salary_id,
        to_account_id: cash_id.clone(),
        amount_expression: "1200.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: vec!["Payroll".to_string()],
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    // Bulk post drafts + bulk tag
    let posted_accounts = manager.bulk_post_drafts(std::slice::from_ref(&d1.id))?;
    assert_eq!(posted_accounts.len(), 2);
    manager.bulk_tag_entries(
        &[d1.id.clone(), p2.id.clone()],
        &["Verified".to_string()],
        false,
    )?;

    // Payee autocomplete excludes drafts & orders properly
    let payees = manager.list_payees(Some("blue"), None)?;
    assert_eq!(payees, vec!["BlueBottle".to_string()]);

    // Account register windowed SQL pagination & running balance
    let reg_page1 = manager.get_account_register(
        &cash_id,
        &AccountRegisterFilter {
            limit: Some(1),
            offset: Some(0),
            ..Default::default()
        },
    )?;
    assert_eq!(reg_page1.total_count, 2);
    assert_eq!(reg_page1.rows.len(), 1);
    assert_eq!(reg_page1.rows[0].entry_id, p2.id);
    assert_eq!(reg_page1.rows[0].running_balance_minor, 119_500);
    assert_eq!(reg_page1.summaries[0].total_minor, 119_500);

    // Tag update, merge (including automation rules), and delete
    let tags = manager.list_tags()?;
    let caff = tags
        .iter()
        .find(|t| t.name == "Caffeine")
        .ok_or("missing Caffeine")?
        .clone();
    let ver = tags
        .iter()
        .find(|t| t.name == "Verified")
        .ok_or("missing Verified")?
        .clone();
    manager.upsert_rule(&UpsertRuleInput {
        id: None,
        name: "Coffee rule".to_string(),
        priority: 10,
        match_field: RuleMatchField::Payee,
        match_pattern: "BlueBottle".to_string(),
        target_account_id: food_id,
        tag_names: vec!["Caffeine".to_string()],
        is_active: true,
    })?;
    let updated_tag = manager.update_tag(&caff.id, "Espresso", Some("cyan"))?;
    assert_eq!(updated_tag.name, "Espresso");
    manager.merge_tags(&caff.id, &ver.id)?;
    let rules_after_merge = manager.list_rules()?;
    assert_eq!(rules_after_merge[0].tag_names, vec!["Verified".to_string()]);
    manager.delete_tag(&ver.id)?;
    assert_eq!(manager.list_rules()?[0].tag_names, Vec::<String>::new());

    // Vault rename, telemetry, audit log, date-range export, multi-period P&L & range overview
    let renamed = manager.rename_vault(&vault_id, "Renamed Vault")?;
    assert_eq!(renamed.name, "Renamed Vault");

    let telemetry = manager.get_vault_telemetry()?;
    assert!(telemetry.books_balanced);
    assert_eq!(telemetry.entry_count, 2);

    let audit = manager.list_audit_logs(Some(50), Some(0))?;
    assert!(audit.items.iter().any(|a| a.action == "vault.rename"));
    assert!(audit.items.iter().any(|a| a.action == "entry.bulk_post"));

    let export_csv = dir.path().join("feb_only.csv");
    let exp_sum = manager.export_ledger_range(
        ExportFormat::Csv,
        &export_csv,
        Some("2026-02-01"),
        Some("2026-02-28"),
        |_| {},
    )?;
    assert_eq!(exp_sum.entry_count, 1);

    let overview =
        manager.get_overview_metrics_for_range(TimeRange::YearToDate, Some("2026-03-01"))?;
    assert_eq!(overview.period_inflow_minor, 120_000);
    assert_eq!(overview.period_outflow_minor, 500);

    let multi =
        manager.get_multi_period_income_statement("2026-01-01", "2026-02-28", None, Some("USD"))?;
    assert_eq!(
        multi.months,
        vec!["2026-01".to_string(), "2026-02".to_string()]
    );
    assert_eq!(multi.monthly_expense_totals, vec![500, 0]);
    assert_eq!(multi.monthly_income_totals, vec![0, 120_000]);
    assert_eq!(multi.monthly_net_totals, vec![-500, 120_000]);

    // Ensure record_fx_rate spot preference sanity compiles & works cleanly
    manager.set_currency_active("GBP", true)?;
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "GBP".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "1.25".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2026-02-01".to_string(),
    })?;
    Ok(())
}

#[test]
fn p0_p1_regressions_fx_valuation_storno_cta_budgets_subtree_cashflow_and_runway()
-> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, _vault_id) = setup_standard_vault("USD")?;
    manager.set_currency_active("EUR", true)?;

    let usd_cash = find_account_id(&manager, "Assets:Cash")?;
    let credit_card = find_account_id(&manager, "Liabilities:Credit-Card")?;
    let expense_food = find_account_id(&manager, "Expenses:Food")?;
    let eur_bank = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:EUR".to_string(),
        currency_code: Some("EUR".to_string()),
        description: "EUR bank".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;

    // 1. Draft FX valuation must see its own Executed FX rate even with NO prior manual spot rate!
    let fx_transfer = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-01-05".to_string(),
        description: "Fund EUR account".to_string(),
        payee: "FX Desk".to_string(),
        from_account_id: usd_cash.clone(),
        to_account_id: eur_bank.id.clone(),
        amount_expression: "100.00".to_string(),
        currency_code: None,
        target_amount_expression: Some("80.00".to_string()),
        fx_rate_decimal: None,
        tags: vec!["fx-wire".to_string()],
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    let eur_base_snap: (Option<i64>, Option<String>) = manager
        .active_connection()?
        .conn()
        .query_row(
            "SELECT base_amount_minor, fx_rate_type FROM postings WHERE entry_id = ?1 AND account_id = ?2",
            rusqlite::params![fx_transfer.id, eur_bank.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
    assert_eq!(eur_base_snap.0, Some(10_000));
    assert_eq!(eur_base_snap.1.as_deref(), Some("Executed"));

    // Income statement filtered by USD must NOT show raw Trading:FX:USD legs as revenue.
    let pnl_usd = manager.get_income_statement_filtered(
        "2026-01-01",
        "2026-01-31",
        false,
        None,
        Some("USD"),
    )?;
    assert_eq!(pnl_usd.total_income_minor, 0);
    assert_eq!(pnl_usd.income_lines.len(), 0);

    // 2. Multi-currency storno reversal must mirror historical base valuation AND copy tags!
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "EUR".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "1.10".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2026-01-10".to_string(),
    })?;
    let eur_expense = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-01-10".to_string(),
        description: "Conference Dinner".to_string(),
        payee: "Bistro".to_string(),
        from_account_id: eur_bank.id.clone(),
        to_account_id: expense_food.clone(),
        amount_expression: "50.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: vec!["travel".to_string()],
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "EUR".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "1.40".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2026-01-20".to_string(),
    })?;
    let reversal = manager.reverse_entry(ReverseEntryInput {
        entry_id: eur_expense.id.clone(),
        reversal_date: "2026-01-20".to_string(),
        description: Some("Duplicate charge".to_string()),
    })?;
    assert_eq!(reversal.tags.len(), 1);
    assert_eq!(reversal.tags[0].name, "travel");

    let pnl_travel = manager.get_income_statement_filtered(
        "2026-01-01",
        "2026-01-31",
        false,
        Some("travel"),
        None,
    )?;
    assert_eq!(pnl_travel.total_expense_minor, 0);
    assert_eq!(pnl_travel.net_income_minor, 0);

    // 3. Balance Sheet CTA stays balanced even with multiple foreign-currency postings causing closing rounding drift.
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "EUR".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "1.113".to_string(),
        rate_type: FxRateType::Closing,
        observed_at: "2026-01-31".to_string(),
    })?;
    for day in ["2026-01-11", "2026-01-12", "2026-01-13"] {
        manager.create_quick_entry(CreateQuickEntryInput {
            kind: QuickEntryKind::Expense,
            entry_date: day.to_string(),
            description: "Coffee".to_string(),
            payee: "Cafe".to_string(),
            from_account_id: eur_bank.id.clone(),
            to_account_id: expense_food.clone(),
            amount_expression: "1.01".to_string(),
            currency_code: None,
            target_amount_expression: None,
            fx_rate_decimal: None,
            tags: Vec::new(),
            save_as_draft: false,
            reference_no: None,
            idempotency_key: None,
        })?;
    }
    let bs = manager.get_balance_sheet("2026-01-31")?;
    assert!(
        bs.equation_balanced,
        "Balance Sheet must remain balanced across multi-posting FX closing rounding (assets={}, L+E={})",
        bs.total_assets_minor, bs.total_liabilities_and_equity_minor
    );

    // 4. Cash Flow mixed split ($400 Cash + $600 Credit Card -> $1,000 Expense) must NOT fabricate $600 cash inflow!
    let laptop_entry = manager.create_split_entry(CreateSplitEntryInput {
        entry_date: "2026-02-05".to_string(),
        description: "Laptop mixed payment".to_string(),
        payee: "TechStore".to_string(),
        reference_no: None,
        tags: vec!["hardware".to_string()],
        save_as_draft: false,
        idempotency_key: None,
        lines: vec![
            SplitLineInput {
                account_id: expense_food.clone(),
                currency_code: "USD".to_string(),
                debit_expression: Some("1000.00".to_string()),
                credit_expression: None,
                memo: "Laptop".to_string(),
            },
            SplitLineInput {
                account_id: usd_cash.clone(),
                currency_code: "USD".to_string(),
                debit_expression: None,
                credit_expression: Some("400.00".to_string()),
                memo: "Cash portion".to_string(),
            },
            SplitLineInput {
                account_id: credit_card,
                currency_code: "USD".to_string(),
                debit_expression: None,
                credit_expression: Some("600.00".to_string()),
                memo: "Card portion".to_string(),
            },
        ],
    })?;
    assert_eq!(laptop_entry.status, JournalStatus::Posted);

    let cf = manager.get_cash_flow_statement("2026-02-01", "2026-02-28")?;
    assert_eq!(cf.total_inflow_minor, 0);
    assert_eq!(cf.total_outflow_minor, 40_000);
    assert_eq!(cf.net_cash_change_minor, -40_000);

    // 5. Visual Analytics filtered by expense tag preserves actual liquid assets runway.
    let salary_id = find_account_id(&manager, "Income:Salary")?;
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Income,
        entry_date: "2026-02-01".to_string(),
        description: "Paycheck".to_string(),
        payee: "Employer".to_string(),
        from_account_id: salary_id,
        to_account_id: usd_cash,
        amount_expression: "5000.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    let analytics_tagged = manager.get_visual_analytics_filtered(
        "2026-02-01",
        "2026-02-28",
        Some("hardware"),
        None,
    )?;
    assert!(
        analytics_tagged.liquid_assets_minor > 400_000,
        "liquid assets must not collapse to 0 when filtering by expense tag"
    );
    assert!(analytics_tagged.runway_months.is_some());

    // 6. Budget persists `created_at` and respects explicit historical `start_date`.
    let budget = manager.upsert_budget(UpsertBudgetInput {
        id: None,
        account_path_prefix: "Expenses:Food".to_string(),
        currency_code: "USD".to_string(),
        limit_expression: "200.00".to_string(),
        period_type: BudgetPeriod::Monthly,
        rollover: true,
        is_active: true,
        start_date: Some("2026-01-01".to_string()),
    })?;
    let stored_created_at: Option<String> = manager.active_connection()?.conn().query_row(
        "SELECT created_at FROM budgets WHERE id = ?1",
        rusqlite::params![budget.id],
        |row| row.get(0),
    )?;
    assert!(
        stored_created_at.as_deref().is_some_and(|s| !s.is_empty()),
        "budgets.created_at must be persisted on insert"
    );
    let feb_budgets = manager.list_budgets(Some("2026-02-15"))?;
    let feb_food = feb_budgets
        .iter()
        .find(|b| b.id == budget.id)
        .ok_or("missing food budget")?;
    assert!(
        feb_food.rollover_carry_minor > 0,
        "explicit historical start_date must allow January unused budget to roll into February"
    );

    // 7. Subtree rename into descendant path (`Assets:Bank` -> `Assets:Bank:EUR`) must succeed without UNIQUE crash.
    let parent_bank = manager.create_account(CreateAccountInput {
        path: "Assets:Bank".to_string(),
        currency_code: None,
        description: "Bank group".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: true,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let renamed_parent = manager.update_account(UpdateAccountInput {
        id: parent_bank.id.clone(),
        path: "Assets:Bank:EUR".to_string(),
        description: "Nested EUR group".to_string(),
        is_placeholder: Some(true),
        currency_code: None,
        cash_flow_activity: None,
        is_cash_equivalent: None,
        cascade_children: true,
    })?;
    assert_eq!(renamed_parent.path, "Assets:Bank:EUR");
    let updated_child = manager.get_account_detail(&eur_bank.id, 1)?;
    assert_eq!(updated_child.account.path, "Assets:Bank:EUR:EUR");

    Ok(())
}

#[test]
fn review_regressions_cashflow_fx_budgets_utf8_cascade_and_scheduled_anchor()
-> Result<(), Box<dyn std::error::Error>> {
    let (_dir, mut manager, _vid) = setup_standard_vault("USD")?;

    manager.set_currency_active("EUR", true)?;
    manager.set_currency_active("JPY", true)?;
    let eur_bank = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:Euro".to_string(),
        currency_code: Some("EUR".to_string()),
        description: "EUR checking".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: Some(true),
    })?;
    let cafe_parent = manager.create_account(CreateAccountInput {
        path: "Expenses:Café".to_string(),
        currency_code: None,
        description: "Non-ASCII parent".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: true,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let cafe_beans = manager.create_account(CreateAccountInput {
        path: "Expenses:Café:Beans".to_string(),
        currency_code: None,
        description: "Coffee beans".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let usd_bank_id = find_account_id(&manager, "Assets:Cash")?;

    // Record a diverging Average EUR/USD rate (2.00) alongside a Spot rate (1.10) on 2026-02-05.
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "EUR".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "2.00".to_string(),
        observed_at: "2026-02-05".to_string(),
        rate_type: FxRateType::Average,
    })?;
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "EUR".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "1.10".to_string(),
        observed_at: "2026-02-05".to_string(),
        rate_type: FxRateType::Spot,
    })?;

    // Post a 100 EUR expense on 2026-02-05 (persists historical Spot base_amount_minor = $110.00).
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-02-05".to_string(),
        description: "EUR roast".to_string(),
        payee: "Roaster".to_string(),
        from_account_id: eur_bank.id.clone(),
        to_account_id: cafe_beans.id.clone(),
        amount_expression: "100.00".to_string(),
        currency_code: Some("EUR".to_string()),
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        reference_no: None,
        save_as_draft: false,
        idempotency_key: None,
    })?;

    // 1. CashflowSeries must match OverviewMetrics & IncomeStatement using historical valuation ($110.00), NOT Average ($200.00).
    let overview =
        manager.get_overview_metrics_for_range(TimeRange::OneMonth, Some("2026-02-20"))?;
    let series = manager.get_cashflow_series(TimeRange::ThreeMonths, Some("2026-02-20"))?;
    let feb_point = series
        .points
        .iter()
        .find(|pt| pt.period == "2026-02")
        .ok_or("missing 2026-02 cashflow point")?;
    assert_eq!(overview.period_outflow_minor, 11_000);
    assert_eq!(feb_point.outflow_minor, 11_000);

    // 2. Non-ASCII UTF-8 account rename must cascade cleanly onto descendant budgets,
    //    and base-currency budgets must honor persisted historical FX valuations ($110.00).
    let beans_budget = manager.upsert_budget(UpsertBudgetInput {
        id: None,
        account_path_prefix: "Expenses:Café:Beans".to_string(),
        currency_code: "USD".to_string(),
        limit_expression: "200.00".to_string(),
        period_type: BudgetPeriod::Monthly,
        rollover: false,
        is_active: true,
        start_date: Some("2026-02-01".to_string()),
    })?;
    let feb_before = manager.list_budgets(Some("2026-02-20"))?;
    let feb_beans_before = feb_before
        .iter()
        .find(|b| b.id == beans_budget.id)
        .ok_or("missing beans budget before rename")?;
    assert_eq!(feb_beans_before.spent_minor, 11_000);

    manager.update_account(UpdateAccountInput {
        id: cafe_parent.id,
        path: "Expenses:Coffee".to_string(),
        description: "Renamed ASCII parent".to_string(),
        is_placeholder: Some(true),
        currency_code: None,
        cash_flow_activity: None,
        is_cash_equivalent: None,
        cascade_children: true,
    })?;
    let budgets_after_rename = manager.list_budgets(Some("2026-02-20"))?;
    let updated_budget = budgets_after_rename
        .iter()
        .find(|b| b.id == beans_budget.id)
        .ok_or("missing cascaded budget")?;
    assert_eq!(updated_budget.account_path_prefix, "Expenses:Coffee:Beans");
    assert_eq!(updated_budget.spent_minor, 11_000);

    // 3. Trading:FX foreign leg with no FX rate to USD must NOT pollute IncomeStatement.missing_fx_currencies.
    manager.set_currency_active("GBP", true)?;
    let gbp_bank = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:Pound".to_string(),
        currency_code: Some("GBP".to_string()),
        description: "GBP cash".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: Some(true),
    })?;
    let jpy_bank = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:Yen".to_string(),
        currency_code: Some("JPY".to_string()),
        description: "JPY cash".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: Some(true),
    })?;
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-02-10".to_string(),
        description: "GBP to JPY cross transfer".to_string(),
        payee: "FX Desk".to_string(),
        from_account_id: gbp_bank.id,
        to_account_id: jpy_bank.id,
        amount_expression: "10.00".to_string(),
        currency_code: Some("GBP".to_string()),
        target_amount_expression: Some("1900".to_string()),
        fx_rate_decimal: None,
        tags: Vec::new(),
        reference_no: None,
        save_as_draft: false,
        idempotency_key: None,
    })?;
    let pnl = manager.get_income_statement("2026-02-01", "2026-02-28", false)?;
    assert!(
        !pnl.missing_fx_currencies.contains(&"JPY".to_string())
            && !pnl.missing_fx_currencies.contains(&"GBP".to_string()),
        "Trading:FX legs without base FX path must not pollute IncomeStatement missing_fx_currencies"
    );

    // 4. run_auto_post_due_scheduled must deduplicate repeated identical failure audit logs across unlocks.
    let mut strict_settings = manager.get_settings()?;
    strict_settings.accounting_policy = AccountingPolicy::StrictAudit;
    strict_settings.lock_before_date = Some("2026-05-01".to_string());
    manager.update_settings(strict_settings)?;

    let failing_sched = manager.upsert_scheduled(UpsertScheduledInput {
        id: None,
        title: "Locked Auto-Post".to_string(),
        frequency: RecurrenceFrequency::Monthly,
        next_due_date: "2026-04-01".to_string(),
        template: ScheduledEntryTemplate {
            kind: QuickEntryKind::Expense,
            description: "Locked".to_string(),
            payee: "Vendor".to_string(),
            from_account_id: usd_bank_id,
            to_account_id: cafe_beans.id,
            amount_expression: "5.00".to_string(),
            currency_code: Some("USD".to_string()),
            tags: Vec::new(),
        },
        auto_post: true,
        is_active: true,
        anchor_day: None,
        end_date: None,
    })?;
    let _ = manager.run_auto_post_due_scheduled(Some("2026-05-10"))?;
    let _ = manager.run_auto_post_due_scheduled(Some("2026-05-10"))?;
    let _ = manager.run_auto_post_due_scheduled(Some("2026-05-10"))?;
    let failure_audit_count: i64 = manager.active_connection()?.conn().query_row(
        "SELECT COUNT(*) FROM audit_log WHERE action = 'scheduled.post_failed' AND entity_id = ?1",
        rusqlite::params![failing_sched.id],
        |row| row.get(0),
    )?;
    assert_eq!(
        failure_audit_count, 1,
        "repeated identical auto-post failures must not spam audit_log on every unlock"
    );

    Ok(())
}

#[test]
fn phase3_cached_books_balanced_beancount_self_contained_and_csv_autodetect_options()
-> Result<(), Box<dyn std::error::Error>> {
    let (dir, mut manager, _vid) = setup_standard_vault("USD")?;
    let cash_id = find_account_id(&manager, "Assets:Cash")?;
    let food_id = find_account_id(&manager, "Expenses:Food")?;
    let salary_id = find_account_id(&manager, "Income:Salary")?;

    // 1. Beancount execute_import works with empty source/fallback accounts (self-contained journal).
    let bean_path = dir.path().join("self_contained.beancount");
    fs::write(
        &bean_path,
        concat!(
            "2026-01-01 open Assets:Bank:Checking USD\n",
            "2026-01-01 open Expenses:Cloud USD\n",
            "2026-03-05 * \"Hetzner\" \"Monthly VPS\"\n",
            "  Assets:Bank:Checking  -25.00 USD\n",
            "  Expenses:Cloud  25.00 USD\n",
        ),
    )?;
    let bean_summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Beancount,
            file_path: bean_path.to_string_lossy().into_owned(),
            source_account_id: String::new(),
            fallback_expense_account_id: String::new(),
            fallback_income_account_id: String::new(),
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(bean_summary.imported, 1);

    // CSV execute_import still rejects missing source account.
    let csv_path = dir.path().join("eu_swapped.csv");
    fs::write(
        &csv_path,
        "Amount;Memo;Merchant;Posted\n-1.234,56;Groceries;Aldi;25/03/2026\n",
    )?;
    let csv_missing_source = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Csv,
            file_path: csv_path.to_string_lossy().into_owned(),
            source_account_id: String::new(),
            fallback_expense_account_id: food_id.clone(),
            fallback_income_account_id: salary_id.clone(),
            csv_mapping: None,
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    );
    assert!(matches!(
        csv_missing_source,
        Err(FinncaError::AccountNotFound { .. })
    ));

    // 2. CSV auto_detect_columns preserves explicit delimiter, date_format, and decimal_separator.
    let auto_eu_mapping = CsvColumnMapping {
        date_col: 0,
        description_col: 1,
        payee_col: None,
        amount_col: 2,
        currency_col: None,
        has_header: true,
        delimiter: Some(";".to_string()),
        date_format: Some("DD/MM/YYYY".to_string()),
        decimal_separator: Some(",".to_string()),
        auto_detect_columns: true,
    };
    let preview = manager.preview_import(&PreviewImportInput {
        format: ImportFormat::Csv,
        file_path: csv_path.to_string_lossy().into_owned(),
        source_account_id: Some(cash_id.clone()),
        csv_mapping: Some(auto_eu_mapping.clone()),
    })?;
    assert_eq!(preview.total_rows, 1);
    assert_eq!(preview.rows[0].entry_date, "2026-03-25");
    assert_eq!(preview.rows[0].amount_minor, -123_456);
    assert_eq!(preview.rows[0].payee, "Aldi");
    assert_eq!(preview.rows[0].description, "Groceries");

    let csv_summary = manager.execute_import(
        &ExecuteImportInput {
            format: ImportFormat::Csv,
            file_path: csv_path.to_string_lossy().into_owned(),
            source_account_id: cash_id.clone(),
            fallback_expense_account_id: food_id,
            fallback_income_account_id: salary_id,
            csv_mapping: Some(auto_eu_mapping),
            skip_duplicates: true,
            apply_rules: false,
        },
        |_| {},
    )?;
    assert_eq!(csv_summary.imported, 1);

    // 3. query_entries & get_vault_telemetry cached books_balanced stays true across queries and invalidates on mutation.
    let page1 = manager.query_entries(&LedgerQueryFilter::default())?;
    let page2 = manager.query_entries(&LedgerQueryFilter {
        search: Some("Aldi".to_string()),
        ..LedgerQueryFilter::default()
    })?;
    let telemetry_before = manager.get_vault_telemetry()?;
    assert!(page1.books_balanced);
    assert!(page2.books_balanced);
    assert!(telemetry_before.books_balanced);
    assert_eq!(telemetry_before.drift_currencies, Vec::<String>::new());
    assert_eq!(page2.items.len(), 1);

    // Corrupt a posting directly on the connection: total_changes() increments and invalidates cache.
    let conn = manager.active_connection()?.conn();
    let bad_entry_id = uuid::Uuid::now_v7().to_string();
    conn.execute(
        "INSERT INTO journal_entries (id, entry_date, description, payee, status, entry_mode, reference_no, created_at, updated_at)
         VALUES (?1, '2026-03-26', 'Broken', '', 'Draft', 'Quick', '', '2026-03-26T00:00:00Z', '2026-03-26T00:00:00Z')",
        rusqlite::params![bad_entry_id],
    )?;
    conn.execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
         VALUES (?1, ?2, ?3, 'USD', 777, '', 'Uncleared', 0)",
        rusqlite::params![uuid::Uuid::now_v7().to_string(), bad_entry_id, cash_id],
    )?;
    conn.execute(
        "DROP TRIGGER IF EXISTS trg_journal_entries_require_balanced_post",
        [],
    )?;
    conn.execute(
        "UPDATE journal_entries SET status = 'Posted' WHERE id = ?1",
        rusqlite::params![bad_entry_id],
    )?;

    let after_drift = manager.query_entries(&LedgerQueryFilter::default())?;
    let telemetry_after = manager.get_vault_telemetry()?;
    assert!(
        !after_drift.books_balanced,
        "cached books_balanced must invalidate immediately after DB mutation"
    );
    assert!(!telemetry_after.books_balanced);
    assert_eq!(telemetry_after.drift_currencies, vec!["USD".to_string()]);

    Ok(())
}

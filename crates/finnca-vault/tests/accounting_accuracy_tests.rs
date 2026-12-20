#![allow(missing_docs, clippy::too_many_lines)]

mod common;

use std::fs;

use finnca_core::{FinncaError, FxRateType, QuickEntryKind, ReconcileState, StarterTemplate};
use finnca_vault::{
    AccountFilter, AccountRegisterFilter, AccountingPolicy, BudgetPeriod,
    CompleteReconciliationInput, CreateAccountInput, CreateQuickEntryInput, CreateVaultInput,
    CsvColumnMapping, ExecuteImportInput, ExportFormat, ImportFormat, LedgerQueryFilter,
    RecordFxRateInput, RecurrenceFrequency, RuleMatchField, ScheduledEntryTemplate, SplitLineInput,
    TimeRange, UpdateAccountInput, UpdateEntryInput, UpsertBudgetInput, UpsertRuleInput,
    UpsertScheduledInput, VaultManager,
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

    // Corrupt a posting bypassing app-level validation while keeping journal header valid.
    let conn = manager.active_connection_mut()?.conn_mut();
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
fn update_entry_preserves_cleared_and_fx_only_while_cross_currency()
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
    })?;
    let exp_food = find_account_id(&manager, "Expenses:Food")?;

    let created = manager.create_quick_entry(CreateQuickEntryInput {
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
    let fx_id_before = created
        .postings
        .iter()
        .find_map(|p| p.fx_rate.as_ref().map(|r| r.id.clone()));
    assert!(fx_id_before.is_some());

    let cash_posting_id = created
        .postings
        .iter()
        .find(|p| p.account_id == usd_cash)
        .ok_or("missing cash posting")?
        .id
        .clone();
    manager.update_posting_reconcile_state(&[cash_posting_id], ReconcileState::Cleared)?;

    // Edit description/date keeping identical multi-currency postings: preserve Cleared & fx_rate_id.
    let updated_multi = manager.update_entry(UpdateEntryInput {
        id: created.id.clone(),
        entry_date: "2026-03-06".to_string(),
        description: "USD -> EUR revised".to_string(),
        payee: "Wise".to_string(),
        reference_no: String::new(),
        lines: created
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
            .collect(),
        tags: Vec::new(),
    })?;
    let updated_cash = updated_multi
        .postings
        .iter()
        .find(|p| p.account_id == usd_cash)
        .ok_or("missing cash posting after update")?;
    assert_eq!(updated_cash.reconcile_state, ReconcileState::Cleared);
    let fx_after_multi = updated_multi
        .postings
        .iter()
        .find_map(|p| p.fx_rate.as_ref().map(|r| r.id.clone()));
    assert_eq!(fx_after_multi, fx_id_before);

    // Edit into single-currency USD lines: drops obsolete transaction FX rate.
    let updated_single = manager.update_entry(UpdateEntryInput {
        id: created.id,
        entry_date: "2026-03-06".to_string(),
        description: "Converted single USD".to_string(),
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
fn reconciliation_undo_respects_policy_and_rejects_future_postings()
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

    let jan_pid = jan
        .postings
        .iter()
        .find(|p| p.account_id == cash_id)
        .ok_or("missing jan posting")?
        .id
        .clone();
    let feb_pid = future
        .postings
        .iter()
        .find(|p| p.account_id == cash_id)
        .ok_or("missing feb posting")?
        .id
        .clone();

    let err_future = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: cash_id.clone(),
        statement_date: "2026-01-31".to_string(),
        statement_balance_expression: "350.00".to_string(),
        posting_ids: vec![jan_pid.clone(), feb_pid],
    });
    assert!(err_future.is_err());

    let rec = manager.complete_reconciliation(CompleteReconciliationInput {
        account_id: cash_id.clone(),
        statement_date: "2026-01-31".to_string(),
        statement_balance_expression: "250.00".to_string(),
        posting_ids: vec![jan_pid],
    })?;

    // StrictAudit blocks undo_reconciliation
    let mut settings = manager.get_settings()?;
    settings.accounting_policy = AccountingPolicy::StrictAudit;
    manager.update_settings(settings.clone())?;
    assert!(matches!(
        manager.undo_reconciliation(&rec.id),
        Err(FinncaError::ImmutableEntry { .. })
    ));

    // FlexiblePersonal allows undo_reconciliation and resets postings to Cleared
    settings.accounting_policy = AccountingPolicy::FlexiblePersonal;
    manager.update_settings(settings)?;
    let restored_count = manager.undo_reconciliation(&rec.id)?;
    assert_eq!(restored_count, 1);

    let session_after = manager.get_reconciliation_session(&cash_id)?;
    assert_eq!(session_after.last_reconciled_balance_minor, 0);
    assert_eq!(session_after.cleared_balance_minor, 25_000);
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

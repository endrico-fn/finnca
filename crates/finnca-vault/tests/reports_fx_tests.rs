mod common;
use common::fast_test_kdf;
use finnca_core::{
    CashFlowActivity, FinncaError, FxRatePoint, FxRateType, QuickEntryKind, StarterTemplate,
    resolve_fx_conversion,
};
use finnca_vault::{
    AccountLiquidityItem, AddCustomCurrencyInput, BalanceSheetReport, CashFlowStatementReport,
    CashflowPoint, CashflowSeries, CreateAccountInput, CreateQuickEntryInput,
    CreateSplitEntryInput, CreateVaultInput, CurrencyExposureItem, DailySpendPoint,
    FxExposureReport, FxRateFilter, FxRateRecord, IncomeStatementReport, NetWorthPoint,
    NetWorthSeries, OverviewMetrics, PathBreakdownItem, RecordFxRateInput, ReverseEntryInput,
    SplitLineInput, StatementLine, TimeRange, TrialBalanceCurrencyTotal, TrialBalanceReport,
    TrialBalanceRow, UpdateAccountInput, VaultCurrencyItem, VaultManager, VisualAnalyticsReport,
};
use tempfile::tempdir;

fn assert_specta_type<T: specta::Type>() {}

fn assert_reports_and_fx_dtos_implement_specta() {
    assert_specta_type::<VaultCurrencyItem>();
    assert_specta_type::<AddCustomCurrencyInput>();
    assert_specta_type::<RecordFxRateInput>();
    assert_specta_type::<FxRateRecord>();
    assert_specta_type::<FxRateFilter>();
    assert_specta_type::<CurrencyExposureItem>();
    assert_specta_type::<FxExposureReport>();
    assert_specta_type::<TimeRange>();
    assert_specta_type::<PathBreakdownItem>();
    assert_specta_type::<AccountLiquidityItem>();
    assert_specta_type::<OverviewMetrics>();
    assert_specta_type::<NetWorthPoint>();
    assert_specta_type::<NetWorthSeries>();
    assert_specta_type::<CashflowPoint>();
    assert_specta_type::<CashflowSeries>();
    assert_specta_type::<StatementLine>();
    assert_specta_type::<IncomeStatementReport>();
    assert_specta_type::<BalanceSheetReport>();
    assert_specta_type::<CashFlowStatementReport>();
    assert_specta_type::<TrialBalanceRow>();
    assert_specta_type::<TrialBalanceCurrencyTotal>();
    assert_specta_type::<TrialBalanceReport>();
    assert_specta_type::<DailySpendPoint>();
    assert_specta_type::<VisualAnalyticsReport>();
}

fn setup_empty_vault(
    dir: &std::path::Path,
    base_currency: &str,
) -> Result<VaultManager, Box<dyn std::error::Error>> {
    let mut manager = VaultManager::with_kdf_params(dir.to_path_buf(), fast_test_kdf())?;
    manager.create_vault(CreateVaultInput {
        name: "Reports FX Test Vault".to_string(),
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
) -> Result<String, Box<dyn std::error::Error>> {
    let item = manager.create_account(CreateAccountInput {
        path: path.to_string(),
        currency_code: currency_code.map(str::to_string),
        description: path.to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    Ok(item.id)
}

fn create_acct_with_ob(
    manager: &mut VaultManager,
    path: &str,
    currency_code: Option<&str>,
    ob_expr: &str,
    ob_date: &str,
) -> Result<String, Box<dyn std::error::Error>> {
    let item = manager.create_account(CreateAccountInput {
        path: path.to_string(),
        currency_code: currency_code.map(str::to_string),
        description: path.to_string(),
        opening_balance_expression: Some(ob_expr.to_string()),
        opening_balance_date: Some(ob_date.to_string()),
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    Ok(item.id)
}

fn book_quick(
    manager: &mut VaultManager,
    kind: QuickEntryKind,
    date: &str,
    from_id: &str,
    to_id: &str,
    amount_expression: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    manager.create_quick_entry(CreateQuickEntryInput {
        kind,
        entry_date: date.to_string(),
        description: format!("{date} entry"),
        payee: String::new(),
        from_account_id: from_id.to_string(),
        to_account_id: to_id.to_string(),
        amount_expression: amount_expression.to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    Ok(())
}

fn book_quick_fx(
    manager: &mut VaultManager,
    date: &str,
    from_id: &str,
    to_id: &str,
    amount_expression: &str,
    fx_rate_decimal: &str,
    save_as_draft: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: date.to_string(),
        description: format!("{date} FX entry"),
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
    })?;
    Ok(())
}

fn book_draft_expense(
    manager: &mut VaultManager,
    date: &str,
    from_id: &str,
    to_id: &str,
    amount_expression: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: date.to_string(),
        description: format!("{date} draft"),
        payee: String::new(),
        from_account_id: from_id.to_string(),
        to_account_id: to_id.to_string(),
        amount_expression: amount_expression.to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: true,
        reference_no: None,
        idempotency_key: None,
    })?;
    Ok(())
}

#[test]
fn fx_resolver_supports_direct_inverse_triangulation_and_missing_rates() {
    assert_reports_and_fx_dtos_implement_specta();

    let rates = vec![
        FxRatePoint {
            from_currency: "USD".to_string(),
            to_currency: "IDR".to_string(),
            rate_decimal: "15000".to_string(),
            observed_at: "2026-01-15".to_string(),
            rate_type: None,
        },
        FxRatePoint {
            from_currency: "USD".to_string(),
            to_currency: "IDR".to_string(),
            rate_decimal: "16000".to_string(),
            observed_at: "2026-03-01".to_string(),
            rate_type: None,
        },
        FxRatePoint {
            from_currency: "EUR".to_string(),
            to_currency: "USD".to_string(),
            rate_decimal: "1.10".to_string(),
            observed_at: "2026-02-01".to_string(),
            rate_type: None,
        },
    ];

    assert_eq!(
        resolve_fx_conversion(10_000, "USD", 2, "IDR", 0, "2026-02-15", &rates, "USD"),
        Some(1_500_000)
    );
    let prime_rate = vec![FxRatePoint {
        from_currency: "USD".to_string(),
        to_currency: "IDR".to_string(),
        rate_decimal: "17000".to_string(),
        observed_at: "2026-02-01".to_string(),
        rate_type: None,
    }];
    assert_eq!(
        resolve_fx_conversion(
            340_000,
            "IDR",
            0,
            "USD",
            2,
            "2026-02-15",
            &prime_rate,
            "USD"
        ),
        Some(2_000)
    );
    assert_eq!(
        resolve_fx_conversion(10_000, "EUR", 2, "IDR", 0, "2026-02-15", &rates, "USD"),
        Some(1_650_000)
    );
    assert_eq!(
        resolve_fx_conversion(1_650_000, "IDR", 0, "EUR", 2, "2026-02-15", &rates, "USD"),
        Some(10_000)
    );
    assert_eq!(
        resolve_fx_conversion(10_000, "USD", 2, "IDR", 0, "2025-12-01", &rates, "USD"),
        None
    );
    assert_eq!(
        resolve_fx_conversion(5_000, "JPY", 0, "USD", 2, "2026-02-15", &rates, "USD"),
        None
    );
}

fn seed_multi_year_fx_vault(
    manager: &mut VaultManager,
) -> Result<(String, String, String), Box<dyn std::error::Error>> {
    let mut settings = manager.get_settings()?;
    settings.fiscal_year_start_month = 7;
    manager.update_settings(settings)?;

    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "USD".to_string(),
        to_currency: "IDR".to_string(),
        rate_decimal: "15000".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2025-01-01".to_string(),
    })?;

    let bank_idr = create_acct_with_ob(
        manager,
        "Assets:Bank:BCA",
        Some("IDR"),
        "10000000",
        "2025-01-01",
    )?;
    let bank_usd = create_acct_with_ob(
        manager,
        "Assets:Bank:USD",
        Some("USD"),
        "1000",
        "2025-01-01",
    )?;
    let loan_idr = create_acct_with_ob(
        manager,
        "Liabilities:Loan",
        Some("IDR"),
        "2000000",
        "2025-01-01",
    )?;
    let income = create_acct(manager, "Income:Consulting", None)?;
    let expense = create_acct(manager, "Expenses:Cloud", None)?;

    // Prior fiscal year (< 2025-07-01): +5M IDR - 100 USD @ 15,000 = 3,500,000 IDR retained earnings
    book_quick(
        manager,
        QuickEntryKind::Income,
        "2025-03-10",
        &income,
        &bank_idr,
        "5000000",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2025-04-10",
        &bank_usd,
        &expense,
        "100",
    )?;

    // Closing rate rises to 16,000 IDR on 2026-01-01
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "USD".to_string(),
        to_currency: "IDR".to_string(),
        rate_decimal: "16000".to_string(),
        rate_type: FxRateType::Closing,
        observed_at: "2026-01-01".to_string(),
    })?;

    // Current fiscal year (>= 2025-07-01): +200 USD @ 16,000 - 1.2M IDR = 2,000,000 IDR net income
    book_quick(
        manager,
        QuickEntryKind::Income,
        "2026-02-15",
        &income,
        &bank_usd,
        "200",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-03-05",
        &bank_idr,
        &expense,
        "1200000",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Transfer,
        "2026-03-10",
        &bank_idr,
        &loan_idr,
        "500000",
    )?;
    Ok((income, expense, bank_usd))
}

#[test]
fn balance_sheet_satisfies_accounting_equation_with_virtual_retained_earnings_and_fx_translation()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "IDR")?;
    let (income, expense, _) = seed_multi_year_fx_vault(&mut manager)?;

    // Draft in unpriced EUR must be excluded cleanly
    let unpriced_eur = create_acct(&mut manager, "Assets:Bank:EUR", Some("EUR"))?;
    book_draft_expense(&mut manager, "2026-03-15", &unpriced_eur, &expense, "50")?;

    let bs = manager.get_balance_sheet("2026-03-31")?;
    assert_eq!(bs.base_currency, "IDR");
    assert_eq!(bs.fiscal_year_start, "2025-07-01");
    assert_eq!(bs.missing_fx_currencies, Vec::<String>::new());
    assert_eq!(bs.total_assets_minor, 30_900_000);
    assert_eq!(bs.total_liabilities_minor, 1_500_000);
    assert_eq!(bs.total_equity_minor, 23_000_000);
    assert_eq!(bs.retained_earnings_minor, 3_500_000);
    assert_eq!(bs.current_period_net_income_minor, 2_000_000);
    assert_eq!(bs.translation_adjustment_minor, 900_000);
    assert_eq!(bs.total_liabilities_and_equity_minor, bs.total_assets_minor);
    assert!(bs.equation_balanced);

    let ytd_is = manager.get_income_statement("2025-07-01", "2026-03-31", false)?;
    assert_eq!(bs.current_period_net_income_minor, ytd_is.net_income_minor);

    // Posted entry in unpriced EUR marks EUR missing and equation_balanced = false
    book_quick(
        &mut manager,
        QuickEntryKind::Income,
        "2026-03-20",
        &income,
        &unpriced_eur,
        "100",
    )?;
    let bs_missing = manager.get_balance_sheet("2026-03-31")?;
    assert_eq!(bs_missing.missing_fx_currencies, vec!["EUR".to_string()]);
    assert!(!bs_missing.equation_balanced);
    assert_eq!(bs_missing.total_assets_minor, 30_900_000);

    Ok(())
}

fn seed_income_and_trial_balance_entries(
    manager: &mut VaultManager,
) -> Result<(), Box<dyn std::error::Error>> {
    let cash_usd =
        create_acct_with_ob(manager, "Assets:Cash", Some("USD"), "5000.00", "2026-01-01")?;
    let bank_eur = create_acct(manager, "Assets:Bank:EUR", Some("EUR"))?;
    let salary = create_acct(manager, "Income:Salary", None)?;
    let food = create_acct(manager, "Expenses:Living:Food", None)?;
    let rent = create_acct(manager, "Expenses:Living:Rent", None)?;

    book_quick(
        manager,
        QuickEntryKind::Income,
        "2026-02-05",
        &salary,
        &cash_usd,
        "2000.00",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-02-10",
        &cash_usd,
        &rent,
        "1000.00",
    )?;

    book_quick(
        manager,
        QuickEntryKind::Income,
        "2026-03-05",
        &salary,
        &cash_usd,
        "3000.00",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-03-12",
        &cash_usd,
        &rent,
        "1000.00",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-03-14",
        &cash_usd,
        &food,
        "200.00",
    )?;
    book_quick_fx(
        manager,
        "2026-03-15",
        &cash_usd,
        &bank_eur,
        "100.00",
        "0.90",
        false,
    )?;
    book_draft_expense(manager, "2026-03-20", &cash_usd, &food, "9999.00")?;
    book_quick_fx(
        manager,
        "2026-03-21",
        &cash_usd,
        &bank_eur,
        "50.00",
        "0.88",
        true,
    )?;
    Ok(())
}

#[test]
fn posting_time_base_snapshots_keep_historical_reports_reproducible()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "IDR")?;
    let rate = manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "USD".to_string(),
        to_currency: "IDR".to_string(),
        rate_decimal: "15000".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2026-01-01".to_string(),
    })?;
    let bank_usd = create_acct(&mut manager, "Assets:Bank:USD", Some("USD"))?;
    let income = create_acct(&mut manager, "Income:Consulting", None)?;
    book_quick(
        &mut manager,
        QuickEntryKind::Income,
        "2026-02-01",
        &income,
        &bank_usd,
        "100.00",
    )?;

    let before = manager.get_income_statement("2026-02-01", "2026-02-28", false)?;
    assert_eq!(before.total_income_minor, 1_500_000);
    assert_eq!(before.missing_fx_currencies, Vec::<String>::new());

    let conn = manager.active_connection_mut()?.conn_mut();
    let (base_amount, base_ccy): (Option<i64>, Option<String>) = conn.query_row(
        "SELECT base_amount_minor, base_currency_code FROM postings
         WHERE currency_code = 'USD' AND amount_minor > 0 LIMIT 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(base_amount, Some(1_500_000));
    assert_eq!(base_ccy.as_deref(), Some("IDR"));

    manager.delete_fx_rate(&rate.id)?;
    let after = manager.get_income_statement("2026-02-01", "2026-02-28", false)?;
    assert_eq!(after.total_income_minor, 1_500_000);
    assert_eq!(after.missing_fx_currencies, Vec::<String>::new());
    Ok(())
}

#[test]
fn income_statement_and_trial_balance_exclude_drafts_and_compare_prior_period()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    seed_income_and_trial_balance_entries(&mut manager)?;

    let is = manager.get_income_statement("2026-03-01", "2026-03-31", true)?;
    assert_eq!(is.prior_date_from.as_deref(), Some("2026-02-01"));
    assert_eq!(is.prior_date_to.as_deref(), Some("2026-02-28"));
    assert_eq!(is.total_income_minor, 300_000);
    assert_eq!(is.total_expense_minor, 120_000);
    assert_eq!(is.net_income_minor, 180_000);
    assert_eq!(is.prior_net_income_minor, Some(100_000));
    assert_eq!(is.net_income_delta_pct.as_deref(), Some("+80.0"));
    assert_eq!(is.missing_fx_currencies, Vec::<String>::new());

    let food_line = is
        .expense_lines
        .iter()
        .find(|line| line.path == "Expenses:Living:Food")
        .ok_or("missing food expense line")?;
    assert_eq!(food_line.base_minor, 20_000);
    assert_eq!(food_line.prior_base_minor, Some(0));
    assert_eq!(food_line.delta_pct, None);

    let tb = manager.get_trial_balance("2026-03-31")?;
    assert!(tb.all_balanced);
    assert_eq!(tb.totals.len(), 2);
    assert!(
        tb.rows
            .iter()
            .any(|r| r.path == "Trading:FX:USD" && r.is_system)
    );
    assert!(
        tb.rows
            .iter()
            .any(|r| r.path == "Trading:FX:EUR" && r.is_system)
    );

    let usd_total = tb
        .totals
        .iter()
        .find(|t| t.currency_code == "USD")
        .ok_or("missing USD")?;
    assert!(usd_total.balanced);
    assert_eq!(usd_total.total_debit_minor, 1_230_000);
    assert_eq!(usd_total.total_credit_minor, 1_230_000);

    let eur_total = tb
        .totals
        .iter()
        .find(|t| t.currency_code == "EUR")
        .ok_or("missing EUR")?;
    assert!(eur_total.balanced);
    assert_eq!(eur_total.total_debit_minor, 9_000);
    assert_eq!(eur_total.total_credit_minor, 9_000);

    Ok(())
}

#[test]
fn custom_currency_and_manual_fx_rate_lifecycle_and_exposure()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;

    assert_custom_currency_and_rate_validation(&mut manager);

    let btc = manager.add_custom_currency(&AddCustomCurrencyInput {
        code: "btc".to_string(),
        name: "Bitcoin".to_string(),
        symbol: "₿".to_string(),
        exponent: 8,
    })?;
    assert_eq!(btc.code, "BTC");
    assert_eq!(btc.exponent, 8);
    assert!(btc.is_custom && btc.is_active);

    assert!(manager.set_currency_active("USD", false).is_err());
    let jpy_off = manager.set_currency_active("JPY", false)?;
    assert!(!jpy_off.is_active);
    assert!(!manager.list_currencies()?.iter().any(|c| c.code == "JPY"));
    assert!(
        manager
            .list_all_currencies()?
            .iter()
            .any(|c| c.code == "JPY" && !c.is_active)
    );
    assert!(manager.set_currency_active("JPY", true)?.is_active);

    let manual_rate = manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "BTC".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "80000.00".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2026-02-15".to_string(),
    })?;
    assert_eq!(manual_rate.source, "manual");
    assert_eq!(manual_rate.rate_decimal, "80000");
    assert!(manual_rate.can_delete);

    let bank_usd = create_acct_with_ob(
        &mut manager,
        "Assets:Bank:USD",
        Some("USD"),
        "10000.00",
        "2026-02-01",
    )?;
    create_acct_with_ob(
        &mut manager,
        "Assets:Crypto:BTC",
        Some("BTC"),
        "0.5",
        "2026-02-01",
    )?;
    let bank_eur = create_acct(&mut manager, "Assets:Bank:EUR", Some("EUR"))?;
    let bank_sgd = create_acct(&mut manager, "Assets:Bank:SGD", Some("SGD"))?;

    assert!(manager.set_currency_active("BTC", false).is_err());
    book_quick_fx(
        &mut manager,
        "2026-02-20",
        &bank_usd,
        &bank_eur,
        "1000.00",
        "0.90",
        false,
    )?;
    book_quick_fx(
        &mut manager,
        "2026-02-25",
        &bank_usd,
        &bank_sgd,
        "100.00",
        "1.35",
        true,
    )?;

    let all_rates = manager.list_fx_rates(&FxRateFilter::default())?;
    assert_eq!(all_rates.len(), 2);
    assert!(!all_rates.iter().any(|r| r.to_currency == "SGD"));

    let tx_rate = all_rates
        .iter()
        .find(|r| r.source == "transaction")
        .ok_or("missing posted transaction FX rate")?;
    assert!(!tx_rate.can_delete);
    assert!(manager.delete_fx_rate(&tx_rate.id).is_err());

    let exposure = manager.get_fx_exposure()?;
    assert_eq!(exposure.base_currency, "USD");
    assert_eq!(exposure.missing_fx_currencies, Vec::<String>::new());

    let btc_exp = exposure
        .items
        .iter()
        .find(|i| i.currency_code == "BTC")
        .ok_or("missing BTC")?;
    assert_eq!(btc_exp.assets_minor, 50_000_000);
    assert_eq!(btc_exp.base_equivalent_minor, Some(4_000_000));
    assert_eq!(btc_exp.latest_rate_decimal.as_deref(), Some("80000"));

    let eur_exp = exposure
        .items
        .iter()
        .find(|i| i.currency_code == "EUR")
        .ok_or("missing EUR")?;
    assert_eq!(eur_exp.assets_minor, 90_000);
    assert_eq!(eur_exp.trading_position_minor, -90_000);
    assert_eq!(eur_exp.base_equivalent_minor, Some(100_000));

    manager.delete_fx_rate(&manual_rate.id)?;
    let after_del = manager.get_fx_exposure()?;
    assert_eq!(after_del.missing_fx_currencies, vec!["BTC".to_string()]);

    Ok(())
}

fn assert_custom_currency_and_rate_validation(manager: &mut VaultManager) {
    assert!(matches!(
        manager.add_custom_currency(&AddCustomCurrencyInput {
            code: "A".to_string(),
            name: "Short".to_string(),
            symbol: "A".to_string(),
            exponent: 2,
        }),
        Err(FinncaError::StorageError { .. })
    ));
    assert!(matches!(
        manager.add_custom_currency(&AddCustomCurrencyInput {
            code: "USD".to_string(),
            name: "Dup".to_string(),
            symbol: "$".to_string(),
            exponent: 2,
        }),
        Err(FinncaError::StorageError { .. })
    ));
    assert!(matches!(
        manager.add_custom_currency(&AddCustomCurrencyInput {
            code: "BTC".to_string(),
            name: "Bitcoin".to_string(),
            symbol: "₿".to_string(),
            exponent: 9,
        }),
        Err(FinncaError::InvalidAmount { .. })
    ));
    assert!(matches!(
        manager.record_fx_rate(&RecordFxRateInput {
            from_currency: "USD".to_string(),
            to_currency: "USD".to_string(),
            rate_decimal: "1".to_string(),
            rate_type: FxRateType::Spot,
            observed_at: "2026-02-01".to_string(),
        }),
        Err(FinncaError::InvalidFxRate { .. })
    ));
    assert!(matches!(
        manager.record_fx_rate(&RecordFxRateInput {
            from_currency: "EUR".to_string(),
            to_currency: "USD".to_string(),
            rate_decimal: "1_000".to_string(),
            rate_type: FxRateType::Spot,
            observed_at: "2026-02-01".to_string(),
        }),
        Err(FinncaError::InvalidFxRate { .. })
    ));
    assert!(matches!(
        manager.record_fx_rate(&RecordFxRateInput {
            from_currency: "ZZZ".to_string(),
            to_currency: "USD".to_string(),
            rate_decimal: "1.5".to_string(),
            rate_type: FxRateType::Spot,
            observed_at: "2026-02-01".to_string(),
        }),
        Err(FinncaError::CurrencyNotFound { .. })
    ));
}

fn seed_overview_and_analytics_entries(
    manager: &mut VaultManager,
) -> Result<(), Box<dyn std::error::Error>> {
    let checking = create_acct_with_ob(
        manager,
        "Assets:Bank:Checking",
        Some("USD"),
        "10000.00",
        "2026-01-01",
    )?;
    let card = create_acct_with_ob(
        manager,
        "Liabilities:CreditCard:Sapphire",
        Some("USD"),
        "1000.00",
        "2026-01-01",
    )?;
    let salary = create_acct(manager, "Income:Salary", None)?;
    let housing = create_acct(manager, "Expenses:Housing:Rent", None)?;
    let dining = create_acct(manager, "Expenses:Food:Dining", None)?;

    book_quick(
        manager,
        QuickEntryKind::Income,
        "2026-02-05",
        &salary,
        &checking,
        "4000.00",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-02-10",
        &checking,
        &housing,
        "1500.00",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-02-18",
        &card,
        &dining,
        "500.00",
    )?;

    manager.create_split_entry(CreateSplitEntryInput {
        entry_date: "2026-03-05".to_string(),
        description: "Mar salary".to_string(),
        payee: "Employer".to_string(),
        lines: vec![
            SplitLineInput {
                account_id: checking.clone(),
                currency_code: "USD".to_string(),
                debit_expression: Some("5000.00".to_string()),
                credit_expression: None,
                memo: "Paycheck".to_string(),
            },
            SplitLineInput {
                account_id: salary,
                currency_code: "USD".to_string(),
                debit_expression: None,
                credit_expression: Some("5000.00".to_string()),
                memo: "Salary".to_string(),
            },
        ],
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-03-10",
        &checking,
        &housing,
        "1500.00",
    )?;
    book_quick(
        manager,
        QuickEntryKind::Expense,
        "2026-03-14",
        &checking,
        &dining,
        "500.00",
    )?;
    Ok(())
}

#[test]
fn overview_metrics_net_worth_and_cashflow_series_compute_accurately()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    seed_overview_and_analytics_entries(&mut manager)?;

    let overview = manager.get_overview_metrics(Some("2026-03-31"))?;
    assert_eq!(overview.total_assets_minor, 1_550_000);
    assert_eq!(overview.total_liabilities_minor, 150_000);
    assert_eq!(overview.net_worth_minor, 1_400_000);
    assert_eq!(overview.period_inflow_minor, 500_000);
    assert_eq!(overview.period_outflow_minor, 200_000);
    assert_eq!(overview.net_cashflow_minor, 300_000);
    assert_eq!(overview.savings_rate_pct.as_deref(), Some("60.0"));
    assert_eq!(overview.net_worth_delta_pct.as_deref(), Some("+27.3"));
    assert_eq!(overview.inflow_delta_pct.as_deref(), Some("+25.0"));
    assert_eq!(overview.outflow_delta_pct.as_deref(), Some("0.0"));
    assert_eq!(
        overview.top_expense_paths[0].path_prefix,
        "Expenses:Housing"
    );
    assert_eq!(overview.top_expense_paths[0].share_pct, "75.0");
    assert_eq!(overview.liquidity_accounts.len(), 2);
    assert_eq!(overview.missing_fx_currencies, Vec::<String>::new());

    let nw_series = manager.get_net_worth_series(TimeRange::SixMonths, Some("2026-03-31"))?;
    let last_nw = nw_series
        .points
        .last()
        .ok_or("expected final net worth point")?;
    assert_eq!(last_nw.date, "2026-03-31");
    assert_eq!(last_nw.net_worth_minor, overview.net_worth_minor);

    let cf_series = manager.get_cashflow_series(TimeRange::ThreeMonths, Some("2026-03-31"))?;
    assert_eq!(cf_series.points.len(), 3);
    assert_eq!(cf_series.points[1].inflow_minor, 400_000);
    assert_eq!(cf_series.points[2].inflow_minor, 500_000);

    let cfs = manager.get_cash_flow_statement("2026-02-01", "2026-03-31")?;
    assert_eq!(cfs.total_inflow_minor, 900_000);
    assert_eq!(cfs.total_outflow_minor, 350_000);
    assert_eq!(cfs.net_cash_change_minor, 550_000);
    assert_eq!(
        cfs.cash_account_lines
            .iter()
            .map(|l| l.base_minor)
            .sum::<i64>(),
        550_000
    );

    let analytics = manager.get_visual_analytics("2026-02-01", "2026-03-31")?;
    assert_eq!(analytics.avg_monthly_burn_minor, 200_000);
    assert_eq!(analytics.liquid_assets_minor, 1_550_000);
    assert_eq!(analytics.runway_months.as_deref(), Some("7.8"));
    assert_eq!(analytics.daily_spending.len(), 59);

    Ok(())
}

#[test]
fn income_statement_and_overview_surface_prior_period_missing_fx()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;

    let checking_usd = create_acct_with_ob(
        &mut manager,
        "Assets:Bank:USD",
        Some("USD"),
        "5000.00",
        "2026-01-01",
    )?;
    let bank_jpy = create_acct(&mut manager, "Assets:Bank:JPY", Some("JPY"))?;
    let salary = create_acct(&mut manager, "Income:Salary", None)?;
    let travel = create_acct(&mut manager, "Expenses:Travel", None)?;

    // Unrated JPY activity only in the prior period (2026-02), netting JPY bank balance to 0
    book_quick(
        &mut manager,
        QuickEntryKind::Income,
        "2026-02-10",
        &salary,
        &bank_jpy,
        "1000",
    )?;
    book_quick(
        &mut manager,
        QuickEntryKind::Expense,
        "2026-02-15",
        &bank_jpy,
        &travel,
        "1000",
    )?;

    // Current period (2026-03) contains only USD postings
    book_quick(
        &mut manager,
        QuickEntryKind::Income,
        "2026-03-05",
        &salary,
        &checking_usd,
        "2000.00",
    )?;
    book_quick(
        &mut manager,
        QuickEntryKind::Expense,
        "2026-03-10",
        &checking_usd,
        &travel,
        "500.00",
    )?;

    let current_only = manager.get_income_statement("2026-03-01", "2026-03-31", false)?;
    assert_eq!(current_only.missing_fx_currencies, Vec::<String>::new());

    let with_prior = manager.get_income_statement("2026-03-01", "2026-03-31", true)?;
    assert_eq!(with_prior.missing_fx_currencies, vec!["JPY".to_string()]);

    let overview = manager.get_overview_metrics(Some("2026-03-31"))?;
    assert_eq!(overview.missing_fx_currencies, vec!["JPY".to_string()]);

    Ok(())
}

#[test]
fn reversal_preserves_transaction_fx_snapshot_for_reports_and_rate_listing()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;

    let bank_usd = create_acct_with_ob(
        &mut manager,
        "Assets:Bank:USD",
        Some("USD"),
        "5000.00",
        "2026-02-01",
    )?;
    let bank_eur = create_acct(&mut manager, "Assets:Bank:EUR", Some("EUR"))?;
    let salary = create_acct(&mut manager, "Income:Salary", None)?;

    let original = manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-02-20".to_string(),
        description: "FX transfer to reverse".to_string(),
        payee: String::new(),
        from_account_id: bank_usd,
        to_account_id: bank_eur.clone(),
        amount_expression: "100.00".to_string(),
        currency_code: None,
        target_amount_expression: None,
        fx_rate_decimal: Some("0.90".to_string()),
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    let tx_rate = manager
        .list_fx_rates(&FxRateFilter::default())?
        .into_iter()
        .find(|rate| rate.source == "transaction")
        .ok_or("missing transaction FX rate")?;
    assert_eq!(original.postings.len(), 4);
    assert!(original.postings.iter().all(|posting| {
        posting.fx_rate.as_ref().map(|rate| rate.id.as_str()) == Some(tx_rate.id.as_str())
    }));

    let reversal = manager.reverse_entry(ReverseEntryInput {
        entry_id: original.id.clone(),
        reversal_date: "2026-02-21".to_string(),
        description: Some("Storno FX transfer".to_string()),
    })?;
    assert_eq!(reversal.postings.len(), original.postings.len());
    for (orig_posting, rev_posting) in original.postings.iter().zip(reversal.postings.iter()) {
        assert_eq!(
            orig_posting.fx_rate.as_ref().map(|rate| rate.id.as_str()),
            rev_posting.fx_rate.as_ref().map(|rate| rate.id.as_str())
        );
        assert_eq!(
            rev_posting.fx_rate.as_ref().map(|rate| rate.id.as_str()),
            Some(tx_rate.id.as_str())
        );
    }

    let rates_after_reversal = manager.list_fx_rates(&FxRateFilter::default())?;
    assert!(
        rates_after_reversal
            .iter()
            .any(|rate| rate.id == tx_rate.id)
    );

    book_quick(
        &mut manager,
        QuickEntryKind::Income,
        "2026-02-25",
        &salary,
        &bank_eur,
        "50.00",
    )?;

    let exposure = manager.get_fx_exposure()?;
    assert_eq!(exposure.missing_fx_currencies, Vec::<String>::new());
    let eur_exposure = exposure
        .items
        .iter()
        .find(|item| item.currency_code == "EUR")
        .ok_or("missing EUR exposure")?;
    assert_eq!(eur_exposure.assets_minor, 5_000);
    assert_eq!(eur_exposure.base_equivalent_minor, Some(5_556));

    let balance_sheet = manager.get_balance_sheet("2026-02-28")?;
    assert_eq!(balance_sheet.missing_fx_currencies, Vec::<String>::new());
    assert_eq!(balance_sheet.total_assets_minor, 505_556);

    Ok(())
}

#[test]
fn stored_account_classification_drives_cash_flow_and_liquidity()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;

    let checking = create_acct_with_ob(
        &mut manager,
        "Assets:Bank:Checking",
        Some("USD"),
        "10000.00",
        "2026-01-01",
    )?;
    let investments = create_acct_with_ob(
        &mut manager,
        "Assets:Investments",
        Some("USD"),
        "5000.00",
        "2026-01-01",
    )?;
    let brokerage_fees = manager
        .create_account(CreateAccountInput {
            path: "Expenses:Brokerage".to_string(),
            currency_code: None,
            description: "Brokerage fees".to_string(),
            opening_balance_expression: None,
            opening_balance_date: None,
            opening_balance_currency: None,
            is_placeholder: false,
            cash_flow_activity: Some(CashFlowActivity::Investing),
            is_cash_equivalent: None,
        })?
        .id;

    book_quick(
        &mut manager,
        QuickEntryKind::Expense,
        "2026-02-10",
        &checking,
        &brokerage_fees,
        "100.00",
    )?;
    book_quick(
        &mut manager,
        QuickEntryKind::Transfer,
        "2026-02-11",
        &checking,
        &investments,
        "200.00",
    )?;

    let cfs = manager.get_cash_flow_statement("2026-02-01", "2026-02-28")?;
    assert_eq!(cfs.beginning_cash_minor, 1_000_000);
    assert_eq!(cfs.ending_cash_minor, 970_000);
    assert_eq!(cfs.operating_net_minor, 0);
    assert_eq!(cfs.investing_net_minor, -30_000);
    assert_eq!(cfs.financing_net_minor, 0);
    assert_eq!(cfs.total_outflow_minor, 30_000);
    assert_eq!(cfs.fx_effect_minor, 0);

    let analytics = manager.get_visual_analytics("2026-02-01", "2026-02-28")?;
    assert_eq!(analytics.liquid_assets_minor, 970_000);

    let overview = manager.get_overview_metrics(Some("2026-02-28"))?;
    let liquidity_paths: Vec<&str> = overview
        .liquidity_accounts
        .iter()
        .map(|item| item.path.as_str())
        .collect();
    assert_eq!(
        liquidity_paths,
        vec!["Assets:Bank:Checking", "Assets:Investments"]
    );

    manager.update_account(UpdateAccountInput {
        id: investments,
        path: "Assets:Investments".to_string(),
        description: "Brokerage".to_string(),
        is_placeholder: None,
        currency_code: None,
        cash_flow_activity: None,
        is_cash_equivalent: Some(true),
        cascade_children: true,
    })?;

    let cfs_cash = manager.get_cash_flow_statement("2026-02-01", "2026-02-28")?;
    assert_eq!(cfs_cash.beginning_cash_minor, 1_500_000);
    assert_eq!(cfs_cash.ending_cash_minor, 1_490_000);
    assert_eq!(cfs_cash.operating_net_minor, 0);
    assert_eq!(cfs_cash.investing_net_minor, -10_000);
    assert_eq!(cfs_cash.total_outflow_minor, 10_000);

    let analytics_cash = manager.get_visual_analytics("2026-02-01", "2026-02-28")?;
    assert_eq!(analytics_cash.liquid_assets_minor, 1_490_000);

    Ok(())
}

#[test]
fn non_base_fx_trade_spread_stays_in_cta_and_preserves_bs_is_articulation()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    manager.set_currency_active("EUR", true)?;
    manager.set_currency_active("GBP", true)?;

    let eur_bank = create_acct(&mut manager, "Assets:Bank:EUR", Some("EUR"))?;
    let gbp_bank = create_acct(&mut manager, "Assets:Bank:GBP", Some("GBP"))?;
    let income = create_acct(&mut manager, "Income:Salary", None)?;

    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "EUR".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "1.10".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2026-01-01".to_string(),
    })?;
    manager.record_fx_rate(&RecordFxRateInput {
        from_currency: "GBP".to_string(),
        to_currency: "USD".to_string(),
        rate_decimal: "1.30".to_string(),
        rate_type: FxRateType::Spot,
        observed_at: "2026-01-01".to_string(),
    })?;

    // Fund EUR 100.00 (worth USD 110.00).
    book_quick(
        &mut manager,
        QuickEntryKind::Income,
        "2026-01-05",
        &income,
        &eur_bank,
        "100.00",
    )?;

    // Convert EUR 100.00 -> GBP 90.00 (GBP 90 * 1.30 = USD 117.00, +USD 7.00 FX spread in Trading:FX).
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Transfer,
        entry_date: "2026-01-10".to_string(),
        description: "EUR to GBP conversion".to_string(),
        payee: "FX Desk".to_string(),
        from_account_id: eur_bank,
        to_account_id: gbp_bank,
        amount_expression: "100.00".to_string(),
        currency_code: Some("EUR".to_string()),
        target_amount_expression: Some("90.00".to_string()),
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft: false,
        reference_no: None,
        idempotency_key: None,
    })?;

    let bs = manager.get_balance_sheet("2026-01-31")?;
    let ytd_is = manager.get_income_statement("2026-01-01", "2026-01-31", false)?;

    assert!(bs.equation_balanced);
    assert_eq!(bs.total_assets_minor, bs.total_liabilities_and_equity_minor);
    assert_eq!(bs.current_period_net_income_minor, ytd_is.net_income_minor);
    assert_eq!(ytd_is.net_income_minor, 11_000);
    assert_eq!(bs.translation_adjustment_minor, 700);

    Ok(())
}

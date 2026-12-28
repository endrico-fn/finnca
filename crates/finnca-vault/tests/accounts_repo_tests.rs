mod common;
use common::fast_test_kdf;
use finnca_core::{
    AccountType, CashFlowActivity, FinncaError, JournalStatus, QuickEntryKind, ReconcileState,
    StarterTemplate,
};
use finnca_vault::repositories::accounts::{
    AccountDetail, AccountFilter, AccountListItem, AccountPostingSummary, CreateAccountInput,
    CurrencyBalance, UpdateAccountInput, archive_account, create_account, delete_account,
    get_account_detail, list_accounts, update_account,
};
use finnca_vault::repositories::ledger::{CreateQuickEntryInput, create_quick_entry};
use finnca_vault::repositories::planning::{
    RecurrenceFrequency, ScheduledEntryTemplate, UpsertScheduledInput, upsert_scheduled,
};
use finnca_vault::repositories::reconciliation::{
    CompleteReconciliationInput, complete_reconciliation,
};
use finnca_vault::repositories::rules::{RuleMatchField, UpsertRuleInput, upsert_rule};
use finnca_vault::repositories::{
    CurrencyMeta, convert_minor_using_latest_fx, ensure_opening_balances_account,
    ensure_trading_fx_account, lookup_currency, verify_entry_balanced_in_db,
};
use finnca_vault::{AccountingPolicy, CreateVaultInput, VaultManager, VaultPaths};
use rusqlite::{Connection, TransactionBehavior, params};
use tempfile::tempdir;
use uuid::Uuid;

fn assert_specta_type<T: specta::Type>() {}

fn setup_empty_vault(
    dir: &std::path::Path,
    base_currency: &str,
) -> Result<VaultManager, Box<dyn std::error::Error>> {
    let mut manager = VaultManager::with_kdf_params(dir.to_path_buf(), fast_test_kdf())?;
    manager.create_vault(CreateVaultInput {
        name: "Ledger Test Vault".to_string(),
        password: "strong-test-password".to_string(),
        confirm_password: "strong-test-password".to_string(),
        base_currency: base_currency.to_string(),
        template: StarterTemplate::EmptyLedger,
        custom_dir: None,
    })?;
    Ok(manager)
}

fn account_input(path: &str, currency_code: Option<&str>, description: &str) -> CreateAccountInput {
    CreateAccountInput {
        path: path.to_string(),
        currency_code: currency_code.map(str::to_string),
        description: description.to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    }
}

fn opening_input(
    path: &str,
    currency_code: Option<&str>,
    description: &str,
    expr: &str,
    date: &str,
    ob_currency: Option<&str>,
) -> CreateAccountInput {
    CreateAccountInput {
        path: path.to_string(),
        currency_code: currency_code.map(str::to_string),
        description: description.to_string(),
        opening_balance_expression: Some(expr.to_string()),
        opening_balance_date: Some(date.to_string()),
        opening_balance_currency: ob_currency.map(str::to_string),
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    }
}

fn insert_posted_entry(
    conn: &Connection,
    date: &str,
    description: &str,
    postings: &[(&str, &str, i64, &str, &str)],
) -> Result<String, Box<dyn std::error::Error>> {
    let entry_id = Uuid::now_v7().to_string();
    conn.execute(
        "INSERT INTO journal_entries (id, entry_date, description, payee, status, entry_mode, reference_no, created_at, updated_at)
         VALUES (?1, ?2, ?3, '', 'Draft', 'Quick', '', '2026-01-20T00:00:00Z', '2026-01-20T00:00:00Z')",
        params![entry_id, date, description],
    )?;
    for (idx, (account_id, currency, amount_minor, memo, reconcile)) in postings.iter().enumerate()
    {
        let order = i64::try_from(idx)?;
        conn.execute(
            "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                Uuid::now_v7().to_string(),
                entry_id,
                account_id,
                currency,
                amount_minor,
                memo,
                reconcile,
                order,
            ],
        )?;
    }
    conn.execute(
        "UPDATE journal_entries SET status = 'Posted' WHERE id = ?1",
        params![entry_id],
    )?;
    Ok(entry_id)
}

#[test]
fn create_account_enforces_currency_semantics() -> Result<(), Box<dyn std::error::Error>> {
    assert_specta_type::<CurrencyMeta>();
    assert_specta_type::<CurrencyBalance>();
    assert_specta_type::<AccountListItem>();
    assert_specta_type::<AccountFilter>();
    assert_specta_type::<CreateAccountInput>();
    assert_specta_type::<UpdateAccountInput>();
    assert_specta_type::<AccountPostingSummary>();
    assert_specta_type::<AccountDetail>();

    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    assert!(matches!(
        create_account(conn, account_input("Assets:Cash", None, "Cash")),
        Err(FinncaError::CurrencyMismatch { .. })
    ));
    assert!(matches!(
        create_account(conn, account_input("Liabilities:Card", Some("   "), "Card")),
        Err(FinncaError::CurrencyMismatch { .. })
    ));
    assert!(matches!(
        create_account(conn, account_input("Assets:Crypto", Some("ZZZ"), "Bad ccy")),
        Err(FinncaError::CurrencyNotFound { .. })
    ));
    assert!(matches!(
        create_account(
            conn,
            account_input("Trading:FX:USD", Some("USD"), "Should fail")
        ),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    let income = create_account(conn, account_input("Income:Salary", None, "Salary"))?;
    assert_eq!(income.account_type, AccountType::Income);
    assert_eq!(income.currency_code, None);
    assert_eq!(income.balances, []);

    let expense = create_account(conn, account_input("Expenses:Food", None, "Food"))?;
    assert_eq!(expense.account_type, AccountType::Expense);
    assert_eq!(expense.currency_code, None);

    let pinned_expense = create_account(
        conn,
        account_input("Expenses:Software", Some("usd"), "Subscriptions"),
    )?;
    assert_eq!(pinned_expense.currency_code.as_deref(), Some("USD"));
    assert_eq!(
        pinned_expense.balances,
        vec![CurrencyBalance {
            currency_code: "USD".to_string(),
            symbol: "$".to_string(),
            exponent: 2,
            amount_minor: 0,
            base_equivalent_minor: Some(0),
        }]
    );

    let equity = create_account(conn, account_input("Equity:Retained", None, "Retained"))?;
    assert_eq!(equity.account_type, AccountType::Equity);

    let bca = create_account(
        conn,
        account_input("Assets:Bank:bca", Some("idr"), "Bank Central Asia"),
    )?;
    assert_eq!(bca.path, "Assets:Bank:bca");
    assert_eq!(bca.currency_code.as_deref(), Some("IDR"));
    assert_eq!(
        bca.balances,
        vec![CurrencyBalance {
            currency_code: "IDR".to_string(),
            symbol: "Rp".to_string(),
            exponent: 0,
            amount_minor: 0,
            base_equivalent_minor: None,
        }]
    );

    assert!(matches!(
        create_account(
            conn,
            account_input("Assets:Bank:BCA", Some("IDR"), "Duplicate")
        ),
        Err(FinncaError::DuplicateAccountPath { .. })
    ));
    Ok(())
}

#[test]
fn create_account_with_opening_balance_auto_provisions_equity_contra()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;

    let wise = create_account(
        manager.active_connection_mut()?.conn_mut(),
        opening_input(
            "Assets:Bank:Wise",
            Some("USD"),
            "Wise USD",
            "250.00 + 250.00",
            "2026-01-15",
            None,
        ),
    )?;
    assert_eq!(wise.posting_count, 1);
    assert_eq!(wise.last_activity_date.as_deref(), Some("2026-01-15"));
    assert_eq!(wise.balances[0].amount_minor, 50_000);
    assert_eq!(wise.balances[0].base_equivalent_minor, Some(50_000));

    let card = create_account(
        manager.active_connection_mut()?.conn_mut(),
        opening_input(
            "Liabilities:Card",
            Some("USD"),
            "Credit card",
            "200.00",
            "2026-01-16",
            None,
        ),
    )?;
    assert_eq!(card.balances[0].amount_minor, -20_000);

    {
        let conn = manager.active_connection()?.conn();
        let accounts = list_accounts(conn, &AccountFilter::default())?;
        assert_eq!(accounts.len(), 3);
        let eq = accounts
            .iter()
            .find(|acc| acc.path == "Equity:Opening-Balances")
            .ok_or("missing auto-provisioned Equity:Opening-Balances")?;
        assert!(!eq.is_system);
        assert_eq!(eq.account_type, AccountType::Equity);
        assert_eq!(eq.cash_flow_activity, CashFlowActivity::Financing);
        assert!(!eq.is_cash_equivalent);
        assert_eq!(eq.currency_code, None);
        assert_eq!(eq.posting_count, 2);
        assert_eq!(eq.last_activity_date.as_deref(), Some("2026-01-16"));
        assert_eq!(eq.balances[0].amount_minor, -30_000);

        let entry_id: String = conn.query_row(
            "SELECT entry_id FROM postings WHERE account_id = ?1 LIMIT 1",
            params![wise.id],
            |row| row.get(0),
        )?;
        verify_entry_balanced_in_db(conn, &entry_id)?;
    }

    let zero_ob = create_account(
        manager.active_connection_mut()?.conn_mut(),
        opening_input(
            "Assets:PettyCash",
            Some("USD"),
            "Zero OB",
            "100 - 100",
            "2026-01-20",
            None,
        ),
    )?;
    assert_eq!(zero_ob.posting_count, 0);
    assert_eq!(zero_ob.balances[0].amount_minor, 0);

    let mut strict = manager.get_settings()?;
    strict.accounting_policy = AccountingPolicy::StrictAudit;
    strict.lock_before_date = Some("2026-02-01".to_string());
    manager.update_settings(strict)?;

    let conn = manager.active_connection_mut()?.conn_mut();
    assert!(matches!(
        create_account(
            conn,
            opening_input(
                "Assets:Backdated",
                Some("USD"),
                "Locked",
                "100.00",
                "2026-01-15",
                None
            )
        ),
        Err(FinncaError::LockedPeriod { .. })
    ));
    let accounts_after = list_accounts(conn, &AccountFilter::default())?;
    assert!(
        !accounts_after
            .iter()
            .any(|acc| acc.path == "Assets:Backdated")
    );
    Ok(())
}

#[test]
fn create_account_opening_balance_guards_and_multi_currency()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    assert!(matches!(
        create_account(
            conn,
            opening_input(
                "Equity:Opening-Balances",
                None,
                "Self OB",
                "100.00",
                "2026-02-10",
                None
            )
        ),
        Err(FinncaError::InvalidAccountPath { .. })
    ));
    for (path, expression) in [
        ("Expenses:Adjustment", "100.00"),
        ("Income:Adjustment", "100.00"),
        ("Expenses:ZeroAdjustment", "0"),
    ] {
        assert!(
            matches!(
                create_account(
                    conn,
                    opening_input(path, None, "P&L opening", expression, "2026-02-10", None)
                ),
                Err(FinncaError::InvalidAccountPath { .. })
            ),
            "expected InvalidAccountPath for opening balance on '{path}'"
        );
    }
    assert!(matches!(
        create_account(
            conn,
            opening_input(
                "Assets:EuroChecking",
                Some("EUR"),
                "Mismatch",
                "100.00",
                "2026-02-10",
                Some("USD")
            )
        ),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    let accounts_after = list_accounts(conn, &AccountFilter::default())?;
    assert!(
        !accounts_after
            .iter()
            .any(|acc| acc.path == "Assets:EuroChecking")
    );

    let multi_ccy_equity = create_account(
        conn,
        opening_input(
            "Equity:OwnerCapital",
            None,
            "Owner capital",
            "250.00",
            "2026-02-10",
            Some("EUR"),
        ),
    )?;
    assert_eq!(multi_ccy_equity.balances[0].currency_code, "EUR");
    assert_eq!(multi_ccy_equity.balances[0].amount_minor, -25_000);
    Ok(())
}

fn insert_draft_entry(
    conn: &Connection,
    debit_acct: &str,
    credit_acct: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let draft_id = Uuid::now_v7().to_string();
    conn.execute(
        "INSERT INTO journal_entries (id, entry_date, description, payee, status, entry_mode, reference_no, created_at, updated_at)
         VALUES (?1, '2026-02-05', 'Draft hosting', 'AWS', 'Draft', 'Quick', '', '2026-02-05T00:00:00Z', '2026-02-05T00:00:00Z')",
        params![draft_id],
    )?;
    conn.execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
         VALUES (?1, ?2, ?3, 'USD', 5000, 'Draft debit', 'Uncleared', 0)",
        params![Uuid::now_v7().to_string(), draft_id, debit_acct],
    )?;
    conn.execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
         VALUES (?1, ?2, ?3, 'USD', -5000, 'Draft credit', 'Uncleared', 1)",
        params![Uuid::now_v7().to_string(), draft_id, credit_acct],
    )?;
    Ok(())
}

fn make_filter(
    account_type: Option<AccountType>,
    search: Option<&str>,
    include_archived: bool,
    include_system: bool,
) -> AccountFilter {
    AccountFilter {
        account_type,
        search: search.map(str::to_string),
        include_archived,
        include_system,
    }
}

#[test]
fn list_accounts_filters_archived_system_type_and_flat_path_search()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    let cash = create_account(
        conn,
        opening_input(
            "Assets:Cash",
            Some("USD"),
            "Wallet",
            "100.00",
            "2026-01-10",
            None,
        ),
    )?;
    let _archived_cash = archive_account(conn, &cash.id, true)?;
    let bca = create_account(
        conn,
        opening_input(
            "Assets:Bank:BCA",
            Some("IDR"),
            "Rupiah checking",
            "1585000",
            "2026-01-12",
            None,
        ),
    )?;
    let mufg = create_account(
        conn,
        opening_input(
            "Assets:Bank:MUFG",
            Some("JPY"),
            "Tokyo savings",
            "1000",
            "2026-01-12",
            None,
        ),
    )?;
    let cloud = create_account(
        conn,
        account_input("Expenses:Cloud", None, "AWS and server hosting"),
    )?;

    let trading_usd_id = {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        assert!(matches!(
            ensure_trading_fx_account(&tx, "ZZZ"),
            Err(FinncaError::CurrencyNotFound { .. })
        ));
        let id_first = ensure_trading_fx_account(&tx, "usd")?;
        assert_eq!(id_first, ensure_trading_fx_account(&tx, "USD")?);
        assert_ne!(ensure_opening_balances_account(&tx)?, "");
        tx.commit()?;
        id_first
    };

    conn.execute(
        "INSERT INTO fx_rates (id, from_currency, to_currency, rate_decimal, rate_type, observed_at, source)
         VALUES (?1, 'USD', 'IDR', '15850', 'Spot', '2026-02-01', 'manual')",
        params![Uuid::now_v7().to_string()],
    )?;
    insert_draft_entry(conn, &cloud.id, &cash.id)?;

    let default_list = list_accounts(conn, &AccountFilter::default())?;
    assert!(default_list.iter().all(|a| !a.is_archived && !a.is_system));
    assert!(
        !default_list
            .iter()
            .any(|a| a.id == cash.id || a.id == trading_usd_id)
    );

    let bca_item = default_list
        .iter()
        .find(|a| a.id == bca.id)
        .ok_or("BCA missing")?;
    assert_eq!(bca_item.balances[0].amount_minor, 1_585_000);
    assert_eq!(bca_item.balances[0].base_equivalent_minor, Some(10_000));
    let mufg_item = default_list
        .iter()
        .find(|a| a.id == mufg.id)
        .ok_or("MUFG missing")?;
    assert_eq!(mufg_item.balances[0].base_equivalent_minor, None);
    let cloud_item = default_list
        .iter()
        .find(|a| a.id == cloud.id)
        .ok_or("Cloud missing")?;
    assert_eq!(cloud_item.balances, []);
    assert_eq!(cloud_item.posting_count, 0);

    let with_archived = list_accounts(conn, &make_filter(None, None, true, false))?;
    assert!(with_archived.iter().any(|a| a.id == cash.id));
    let with_system = list_accounts(conn, &make_filter(None, None, false, true))?;
    assert!(with_system.iter().any(|a| a.id == trading_usd_id));
    let assets_only = list_accounts(
        conn,
        &make_filter(Some(AccountType::Asset), None, false, false),
    )?;
    assert_eq!(assets_only.len(), 2);

    let by_path = list_accounts(conn, &make_filter(None, Some("bca"), false, false))?;
    assert_eq!(by_path.len(), 1);
    assert_eq!(by_path[0].id, bca.id);
    let by_desc = list_accounts(conn, &make_filter(None, Some("HOSTING"), false, false))?;
    assert_eq!(by_desc.len(), 1);
    assert_eq!(by_desc[0].id, cloud.id);
    Ok(())
}

fn update_input(id: &str, path: &str, description: &str) -> UpdateAccountInput {
    UpdateAccountInput {
        id: id.to_string(),
        path: path.to_string(),
        description: description.to_string(),
        is_placeholder: None,
        cash_flow_activity: None,
        is_cash_equivalent: None,
        currency_code: None,
        cascade_children: true,
    }
}

#[test]
fn update_and_archive_account_guards_system_and_root_type() -> Result<(), Box<dyn std::error::Error>>
{
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    let checking = create_account(
        conn,
        opening_input(
            "Assets:Bank:bca",
            Some("USD"),
            "Old desc",
            "300.00",
            "2026-01-05",
            None,
        ),
    )?;
    let _savings = create_account(
        conn,
        account_input("Assets:Savings", Some("USD"), "Savings"),
    )?;

    let case_renamed = update_account(
        conn,
        update_input(&checking.id, "Assets:Bank:BCA", "Updated BCA checking"),
    )?;
    assert_eq!(case_renamed.path, "Assets:Bank:BCA");
    assert_eq!(case_renamed.description, "Updated BCA checking");

    assert!(matches!(
        update_account(
            conn,
            update_input(&checking.id, "Expenses:Bank:BCA", "Invalid root")
        ),
        Err(FinncaError::InvalidAccountPath { .. })
    ));
    assert!(matches!(
        update_account(
            conn,
            update_input(&checking.id, "Assets:savings", "Collision")
        ),
        Err(FinncaError::DuplicateAccountPath { .. })
    ));
    assert!(matches!(
        update_account(
            conn,
            update_input("non-existent-id", "Assets:Missing", "None")
        ),
        Err(FinncaError::AccountNotFound { .. })
    ));

    let (trading_id, eq_id) = {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let trading = ensure_trading_fx_account(&tx, "USD")?;
        let equity = ensure_opening_balances_account(&tx)?;
        tx.commit()?;
        (trading, equity)
    };
    assert!(matches!(
        update_account(conn, update_input(&trading_id, "Trading:FX:USD2", "Nope")),
        Err(FinncaError::InvalidAccountPath { .. })
    ));
    assert!(matches!(
        archive_account(conn, &trading_id, true),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    assert!(archive_account(conn, &checking.id, true)?.is_archived);
    assert!(!archive_account(conn, &checking.id, false)?.is_archived);

    let e1 = insert_posted_entry(
        conn,
        "2026-01-10",
        "Deposit 1",
        &[
            (&checking.id, "USD", 5_000, "Deposit 1", "Cleared"),
            (&eq_id, "USD", -5_000, "Deposit 1", "Uncleared"),
        ],
    )?;
    verify_entry_balanced_in_db(conn, &e1)?;
    let e2 = insert_posted_entry(
        conn,
        "2026-01-20",
        "Fee 2",
        &[
            (&checking.id, "USD", -2_500, "Fee 2", "Cleared"),
            (&eq_id, "USD", 2_500, "Fee 2", "Uncleared"),
        ],
    )?;
    verify_entry_balanced_in_db(conn, &e2)?;

    let detail = get_account_detail(conn, &checking.id, 2)?;
    assert_eq!(detail.account.id, checking.id);
    assert_eq!(detail.account.posting_count, 3);
    assert_eq!(detail.account.balances[0].amount_minor, 32_500);
    assert_eq!(detail.recent_postings.len(), 2);
    assert_eq!(detail.recent_postings[0].entry_date, "2026-01-20");
    assert_eq!(detail.recent_postings[0].status, JournalStatus::Posted);
    assert_eq!(
        detail.recent_postings[0].reconcile_state,
        ReconcileState::Cleared
    );
    assert_eq!(detail.recent_postings[0].amount_minor, -2_500);
    assert_eq!(detail.recent_postings[1].entry_date, "2026-01-10");
    assert!(matches!(
        get_account_detail(conn, "does-not-exist", 50),
        Err(FinncaError::AccountNotFound { .. })
    ));
    Ok(())
}

#[test]
fn verify_entry_balanced_and_fx_conversion_edge_cases() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    let usd_acct = create_account(conn, account_input("Assets:USD", Some("USD"), "USD"))?;
    let idr_acct = create_account(conn, account_input("Assets:IDR", Some("IDR"), "IDR"))?;
    let (fx_usd, fx_idr) = {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let u = ensure_trading_fx_account(&tx, "USD")?;
        let i = ensure_trading_fx_account(&tx, "IDR")?;
        tx.commit()?;
        (u, i)
    };

    let selinger_id = insert_posted_entry(
        conn,
        "2026-02-01",
        "FX wire",
        &[
            (&usd_acct.id, "USD", -10_000, "Wire out", "Uncleared"),
            (&fx_usd, "USD", 10_000, "FX clear", "Uncleared"),
            (&fx_idr, "IDR", -1_585_000, "FX clear", "Uncleared"),
            (&idr_acct.id, "IDR", 1_585_000, "Wire in", "Uncleared"),
        ],
    )?;
    verify_entry_balanced_in_db(conn, &selinger_id)?;

    let bad_entry_id = Uuid::now_v7().to_string();
    conn.execute(
        "INSERT INTO journal_entries (id, entry_date, description, payee, status, entry_mode, reference_no, created_at, updated_at)
         VALUES (?1, '2026-02-01', 'Broken', '', 'Draft', 'Split', '', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')",
        params![bad_entry_id],
    )?;
    conn.execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
         VALUES (?1, ?2, ?3, 'USD', 1000, '', 'Uncleared', 0)",
        params![Uuid::now_v7().to_string(), bad_entry_id, usd_acct.id],
    )?;
    assert!(matches!(
        verify_entry_balanced_in_db(conn, &bad_entry_id),
        Err(FinncaError::InvalidAmount { .. })
    ));

    conn.execute(
        "INSERT INTO postings (id, entry_id, account_id, currency_code, amount_minor, memo, reconcile_state, sort_order)
         VALUES (?1, ?2, ?3, 'USD', -900, '', 'Uncleared', 1)",
        params![Uuid::now_v7().to_string(), bad_entry_id, fx_usd],
    )?;
    assert_eq!(
        verify_entry_balanced_in_db(conn, &bad_entry_id),
        Err(FinncaError::UnbalancedJournal {
            currency: "USD".to_string(),
            delta_minor: 100,
        })
    );

    conn.execute(
        "INSERT INTO fx_rates (id, from_currency, to_currency, rate_decimal, rate_type, observed_at, source)
         VALUES (?1, 'EUR', 'USD', '1.05', 'Spot', '2026-01-01', 'manual')",
        params!["0001"],
    )?;
    conn.execute(
        "INSERT INTO fx_rates (id, from_currency, to_currency, rate_decimal, rate_type, observed_at, source)
         VALUES (?1, 'EUR', 'USD', '1.085', 'Spot', '2026-02-01', 'manual')",
        params!["0002"],
    )?;
    conn.execute(
        "INSERT INTO fx_rates (id, from_currency, to_currency, rate_decimal, rate_type, observed_at, source)
         VALUES (?1, 'USD', 'IDR', '15850', 'Spot', '2026-02-01', 'manual')",
        params!["0003"],
    )?;

    assert_eq!(
        convert_minor_using_latest_fx(conn, 10_000, "EUR", 2, "USD", 2)?,
        Some(10_850)
    );
    assert_eq!(
        convert_minor_using_latest_fx(conn, 1, "USD", 2, "IDR", 0)?,
        Some(159)
    );
    assert_eq!(
        convert_minor_using_latest_fx(conn, -1, "USD", 2, "IDR", 0)?,
        Some(-159)
    );
    assert_eq!(
        convert_minor_using_latest_fx(conn, 42_000, "USD", 2, "USD", 2)?,
        Some(42_000)
    );
    assert_eq!(lookup_currency(conn, "usd")?.exponent, 2);

    Ok(())
}

#[test]
fn create_account_opening_balance_rejects_archived_or_pinned_equity()
-> Result<(), Box<dyn std::error::Error>> {
    let dir_pinned = tempdir()?;
    let mut manager_pinned = setup_empty_vault(dir_pinned.path(), "USD")?;
    let conn_pinned = manager_pinned.active_connection_mut()?.conn_mut();

    let _pinned_eq = create_account(
        conn_pinned,
        account_input(
            "Equity:Opening-Balances",
            Some("USD"),
            "Pinned USD opening balances",
        ),
    )?;
    assert!(matches!(
        create_account(
            conn_pinned,
            opening_input(
                "Assets:Bank:BCA",
                Some("IDR"),
                "BCA IDR",
                "500000",
                "2026-02-10",
                None
            )
        ),
        Err(FinncaError::CurrencyMismatch { .. })
    ));
    let pinned_accounts = list_accounts(conn_pinned, &AccountFilter::default())?;
    assert!(!pinned_accounts.iter().any(|a| a.path == "Assets:Bank:BCA"));

    let compatible_usd = create_account(
        conn_pinned,
        opening_input(
            "Assets:Bank:Wise",
            Some("USD"),
            "Wise USD",
            "100.00",
            "2026-02-10",
            None,
        ),
    )?;
    assert_eq!(compatible_usd.balances[0].amount_minor, 10_000);

    let dir_archived = tempdir()?;
    let mut manager_archived = setup_empty_vault(dir_archived.path(), "USD")?;
    let conn_archived = manager_archived.active_connection_mut()?.conn_mut();

    let eq = create_account(
        conn_archived,
        account_input("Equity:Opening-Balances", None, "Opening balances"),
    )?;
    let _archived_eq = archive_account(conn_archived, &eq.id, true)?;

    {
        let tx = conn_archived.transaction_with_behavior(TransactionBehavior::Immediate)?;
        assert!(matches!(
            ensure_opening_balances_account(&tx),
            Err(FinncaError::AccountArchived { .. })
        ));
    }

    assert!(matches!(
        create_account(
            conn_archived,
            opening_input(
                "Assets:Bank:BCA",
                Some("IDR"),
                "BCA IDR",
                "500000",
                "2026-02-10",
                None
            )
        ),
        Err(FinncaError::AccountArchived { .. })
    ));
    let archived_accounts = list_accounts(conn_archived, &make_filter(None, None, true, false))?;
    assert!(
        !archived_accounts
            .iter()
            .any(|a| a.path == "Assets:Bank:BCA")
    );

    Ok(())
}

#[test]
fn delete_account_succeeds_for_unused_and_rejects_missing_or_system()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    // Missing account returns AccountNotFound.
    assert!(matches!(
        delete_account(conn, "nonexistent-account"),
        Err(FinncaError::AccountNotFound { .. })
    ));

    // Unused user account deletes cleanly (even if archived).
    let unused = create_account(conn, account_input("Expenses:TempUnused", None, "Unused"))?;
    let _ = archive_account(conn, &unused.id, true)?;
    delete_account(conn, &unused.id)?;
    let remaining = list_accounts(conn, &make_filter(None, None, true, true))?;
    assert!(!remaining.iter().any(|a| a.id == unused.id));

    // System account (Trading:FX:USD) cannot be deleted.
    let trading_id = {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id = ensure_trading_fx_account(&tx, "USD")?;
        tx.commit()?;
        id
    };
    assert!(matches!(
        delete_account(conn, &trading_id),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    // VaultManager::delete_account delegates properly.
    let disposable = manager.create_account(account_input(
        "Expenses:ManagerDisposable",
        None,
        "Disposable",
    ))?;
    manager.delete_account(&disposable.id)?;
    assert!(matches!(
        manager.get_account_detail(&disposable.id, 10),
        Err(FinncaError::AccountNotFound { .. })
    ));

    Ok(())
}

fn quick_expense(
    from_account_id: &str,
    to_account_id: &str,
    entry_date: &str,
    amount_expression: &str,
    save_as_draft: bool,
) -> CreateQuickEntryInput {
    CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: entry_date.to_string(),
        description: "Test expense".to_string(),
        payee: "Vendor".to_string(),
        from_account_id: from_account_id.to_string(),
        to_account_id: to_account_id.to_string(),
        amount_expression: amount_expression.to_string(),
        currency_code: Some("USD".to_string()),
        target_amount_expression: None,
        fx_rate_decimal: None,
        tags: Vec::new(),
        save_as_draft,
        reference_no: None,
        idempotency_key: None,
    }
}

#[test]
fn delete_account_rejects_accounts_referenced_by_postings_reconciliations_schedules_or_rules()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    let bank = create_account(conn, account_input("Assets:Bank:Main", Some("USD"), "Main"))?;
    let bank_reconciled = create_account(
        conn,
        account_input("Assets:Bank:Reconciled", Some("USD"), "Rec"),
    )?;
    let expense_posted = create_account(conn, account_input("Expenses:Posted", None, "Posted"))?;
    let expense_draft = create_account(conn, account_input("Expenses:Draft", None, "Draft"))?;
    let expense_sched = create_account(conn, account_input("Expenses:Scheduled", None, "Sched"))?;
    let expense_rule = create_account(conn, account_input("Expenses:RuleTarget", None, "Rule"))?;

    // Posted entry blocks deletion.
    let _posted = create_quick_entry(
        conn,
        quick_expense(&bank.id, &expense_posted.id, "2026-03-10", "25.00", false),
    )?;
    assert!(matches!(
        delete_account(conn, &expense_posted.id),
        Err(FinncaError::AccountInUse { .. })
    ));

    // Draft posting also blocks deletion.
    let _draft = create_quick_entry(
        conn,
        quick_expense(&bank.id, &expense_draft.id, "2026-03-11", "10.00", true),
    )?;
    assert!(matches!(
        delete_account(conn, &expense_draft.id),
        Err(FinncaError::AccountInUse { .. })
    ));

    // Reconciliation record blocks deletion even without postings.
    let _rec = complete_reconciliation(
        conn,
        CompleteReconciliationInput {
            account_id: bank_reconciled.id.clone(),
            statement_date: "2026-03-15".to_string(),
            statement_balance_expression: "0.00".to_string(),
            posting_ids: Vec::new(),
        },
    )?;
    assert!(matches!(
        delete_account(conn, &bank_reconciled.id),
        Err(FinncaError::AccountInUse { .. })
    ));

    // Scheduled entry referencing account blocks deletion.
    let _sched = upsert_scheduled(
        conn,
        UpsertScheduledInput {
            id: None,
            title: "Monthly Rent".to_string(),
            frequency: RecurrenceFrequency::Monthly,
            next_due_date: "2026-04-01".to_string(),
            template: ScheduledEntryTemplate {
                kind: QuickEntryKind::Expense,
                description: "Rent".to_string(),
                payee: "Landlord".to_string(),
                from_account_id: bank.id,
                to_account_id: expense_sched.id.clone(),
                amount_expression: "1000.00".to_string(),
                currency_code: Some("USD".to_string()),
                tags: Vec::new(),
            },
            auto_post: false,
            is_active: true,
            anchor_day: None,
            end_date: None,
        },
    )?;
    assert!(matches!(
        delete_account(conn, &expense_sched.id),
        Err(FinncaError::AccountInUse { .. })
    ));

    // Automation rule referencing target_account_id blocks deletion.
    let _rule = upsert_rule(
        conn,
        &UpsertRuleInput {
            id: None,
            name: "Coffee Rule".to_string(),
            priority: 10,
            match_field: RuleMatchField::Payee,
            match_pattern: "coffee".to_string(),
            target_account_id: expense_rule.id.clone(),
            tag_names: Vec::new(),
            is_active: true,
        },
    )?;
    assert!(matches!(
        delete_account(conn, &expense_rule.id),
        Err(FinncaError::AccountInUse { .. })
    ));

    Ok(())
}

#[test]
fn vault_manager_with_separated_xdg_paths_splits_registry_and_vault_files()
-> Result<(), Box<dyn std::error::Error>> {
    let root = tempdir()?;
    let paths = VaultPaths {
        config_dir: root.path().join("config/finnca"),
        data_dir: root.path().join("data/finnca"),
        state_dir: root.path().join("state/finnca"),
        cache_dir: root.path().join("cache/finnca"),
    };

    let mut manager = VaultManager::with_paths(paths.clone(), fast_test_kdf())?;
    let session = manager.create_vault(CreateVaultInput {
        name: "XDG Personal".to_string(),
        password: "strong-test-password".to_string(),
        confirm_password: "strong-test-password".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    assert!(paths.registry_file().is_file());
    assert!(!paths.data_dir.join("registry.json").exists());
    let created_path = std::path::PathBuf::from(&session.file_path);
    assert!(created_path.is_file());
    assert!(created_path.starts_with(paths.vaults_dir()));
    Ok(())
}

#[test]
#[allow(clippy::too_many_lines)]
fn account_register_computes_exact_running_balances_and_reconcile_summaries()
-> Result<(), Box<dyn std::error::Error>> {
    use finnca_core::{QuickEntryKind, ReconcileState};
    use finnca_vault::{
        AccountRegisterFilter, CreateQuickEntryInput, CreateSplitEntryInput, SplitLineInput,
    };

    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;

    let checking = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:Checking".to_string(),
        currency_code: Some("USD".to_string()),
        description: "Primary checking".to_string(),
        opening_balance_expression: Some("1000.00".to_string()),
        opening_balance_date: Some("2026-01-01".to_string()),
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let salary = manager.create_account(CreateAccountInput {
        path: "Income:Salary".to_string(),
        currency_code: None,
        description: String::new(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let groceries = manager.create_account(CreateAccountInput {
        path: "Expenses:Food:Groceries".to_string(),
        currency_code: None,
        description: String::new(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let tax = manager.create_account(CreateAccountInput {
        path: "Expenses:Tax:Income".to_string(),
        currency_code: None,
        description: String::new(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;

    // Entry 2: Split paycheck (+2500 checking, +500 tax, -3000 salary) on 2026-01-10
    let paycheck = manager.create_split_entry(CreateSplitEntryInput {
        entry_date: "2026-01-10".to_string(),
        description: "January Paycheck".to_string(),
        payee: "Acme Corp".to_string(),
        save_as_draft: false,
        tags: vec![],
        reference_no: None,
        idempotency_key: None,
        lines: vec![
            SplitLineInput {
                account_id: checking.id.clone(),
                currency_code: "USD".to_string(),
                debit_expression: Some("2500.00".to_string()),
                credit_expression: None,
                memo: "Net deposit".to_string(),
            },
            SplitLineInput {
                account_id: tax.id.clone(),
                currency_code: "USD".to_string(),
                debit_expression: Some("500.00".to_string()),
                credit_expression: None,
                memo: "Withholding".to_string(),
            },
            SplitLineInput {
                account_id: salary.id.clone(),
                currency_code: "USD".to_string(),
                debit_expression: None,
                credit_expression: Some("3000.00".to_string()),
                memo: "Gross".to_string(),
            },
        ],
    })?;

    // Mark paycheck checking posting as Cleared
    let paycheck_checking_posting = paycheck
        .postings
        .iter()
        .find(|p| p.account_id == checking.id)
        .ok_or("missing checking posting")?;
    manager.update_posting_reconcile_state(
        std::slice::from_ref(&paycheck_checking_posting.id),
        ReconcileState::Cleared,
    )?;

    // Entry 3: Groceries expense (-125.50) on 2026-01-15
    manager.create_quick_entry(CreateQuickEntryInput {
        kind: QuickEntryKind::Expense,
        entry_date: "2026-01-15".to_string(),
        description: "Weekly Groceries".to_string(),
        payee: "Fresh Mart".to_string(),
        from_account_id: checking.id.clone(),
        to_account_id: groceries.id.clone(),
        amount_expression: "125.50".to_string(),
        currency_code: Some("USD".to_string()),
        target_amount_expression: None,
        fx_rate_decimal: None,
        save_as_draft: false,
        tags: vec![],
        reference_no: None,
        idempotency_key: None,
    })?;

    let register = manager.get_account_register(&checking.id, &AccountRegisterFilter::default())?;
    assert_eq!(register.total_count, 3);
    assert_eq!(register.summaries.len(), 1);
    let usd = &register.summaries[0];
    assert_eq!(usd.currency_code, "USD");
    assert_eq!(usd.total_minor, 337_450); // 1000 + 2500 - 125.50 = 3374.50
    assert_eq!(usd.cleared_minor, 250_000); // Only paycheck is Cleared
    assert_eq!(usd.reconciled_minor, 0);
    assert_eq!(usd.uncleared_count, 2); // Opening + Groceries

    // Newest-first display order with exact chronological running balances:
    assert_eq!(register.rows[0].entry_date, "2026-01-15");
    assert_eq!(register.rows[0].amount_minor, -12_550);
    assert_eq!(register.rows[0].running_balance_minor, 337_450);
    assert_eq!(
        register.rows[0].counter_account_path.as_deref(),
        Some("Expenses:Food:Groceries")
    );
    assert!(!register.rows[0].is_split);

    assert_eq!(register.rows[1].entry_date, "2026-01-10");
    assert_eq!(register.rows[1].amount_minor, 250_000);
    assert_eq!(register.rows[1].running_balance_minor, 350_000);
    assert!(register.rows[1].is_split);
    assert_eq!(register.rows[1].splits.len(), 3);

    assert_eq!(register.rows[2].entry_date, "2026-01-01");
    assert_eq!(register.rows[2].amount_minor, 100_000);
    assert_eq!(register.rows[2].running_balance_minor, 100_000);

    // Search filter preserves exact running balance of the matched row!
    let filtered = manager.get_account_register(
        &checking.id,
        &AccountRegisterFilter {
            search: Some("Groceries".to_string()),
            ..AccountRegisterFilter::default()
        },
    )?;
    assert_eq!(filtered.total_count, 1);
    assert_eq!(filtered.rows[0].running_balance_minor, 337_450);

    Ok(())
}

#[test]
#[allow(clippy::too_many_lines)]
fn placeholder_rollup_and_unused_currency_edit() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    manager.set_currency_active("EUR", true)?;

    assert!(matches!(
        manager.create_account(CreateAccountInput {
            path: "Assets:Bank".to_string(),
            currency_code: None,
            description: "Bank group".to_string(),
            opening_balance_expression: Some("100.00".to_string()),
            opening_balance_date: None,
            opening_balance_currency: None,
            is_placeholder: true,
            cash_flow_activity: None,
            is_cash_equivalent: None,
        }),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    let bank_group = manager.create_account(CreateAccountInput {
        path: "Assets:Bank".to_string(),
        currency_code: None,
        description: "All bank accounts".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: true,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    assert!(bank_group.is_placeholder);
    assert_eq!(bank_group.currency_code, None);

    let checking = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:Checking".to_string(),
        currency_code: Some("USD".to_string()),
        description: "Main checking".to_string(),
        opening_balance_expression: Some("1200.00".to_string()),
        opening_balance_date: Some("2026-01-01".to_string()),
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let _savings = manager.create_account(CreateAccountInput {
        path: "Assets:Bank:Reserve:EUR".to_string(),
        currency_code: Some("EUR".to_string()),
        description: "Euro savings".to_string(),
        opening_balance_expression: Some("300.00".to_string()),
        opening_balance_date: Some("2026-01-01".to_string()),
        opening_balance_currency: None,
        is_placeholder: false,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let expense = manager.create_account(account_input("Expenses:Office:SaaS", None, "Cloud"))?;

    assert!(matches!(
        manager.create_quick_entry(CreateQuickEntryInput {
            kind: QuickEntryKind::Expense,
            entry_date: "2026-01-05".to_string(),
            description: "Blocked placeholder posting".to_string(),
            payee: "Vendor".to_string(),
            from_account_id: bank_group.id.clone(),
            to_account_id: expense.id.clone(),
            amount_expression: "10.00".to_string(),
            currency_code: None,
            target_amount_expression: None,
            fx_rate_decimal: None,
            save_as_draft: false,
            tags: vec![],
            reference_no: None,
            idempotency_key: None,
        }),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    let updated_exp = manager.update_account(UpdateAccountInput {
        id: expense.id.clone(),
        path: "Expenses:Office:SaaS".to_string(),
        description: "Cloud".to_string(),
        is_placeholder: None,
        cash_flow_activity: None,
        is_cash_equivalent: None,
        currency_code: Some("USD".to_string()),
        cascade_children: true,
    })?;
    assert_eq!(updated_exp.currency_code.as_deref(), Some("USD"));
    assert!(matches!(
        manager.update_account(UpdateAccountInput {
            id: checking.id.clone(),
            path: checking.path.clone(),
            description: checking.description.clone(),
            is_placeholder: None,
            cash_flow_activity: None,
            is_cash_equivalent: None,
            currency_code: Some("EUR".to_string()),
            cascade_children: true,
        }),
        Err(FinncaError::AccountInUse { .. })
    ));

    let listed = manager.list_accounts(&AccountFilter::default())?;
    let rolled_bank = listed
        .iter()
        .find(|a| a.id == bank_group.id)
        .ok_or("missing bank group")?;
    assert_eq!(rolled_bank.child_count, 2);
    assert_eq!(rolled_bank.balances.len(), 0);
    assert_eq!(rolled_bank.rollup_balances.len(), 2);
    assert_eq!(rolled_bank.rollup_balances[0].currency_code, "EUR");
    assert_eq!(rolled_bank.rollup_balances[0].amount_minor, 30_000);
    assert_eq!(rolled_bank.rollup_balances[1].currency_code, "USD");
    assert_eq!(rolled_bank.rollup_balances[1].amount_minor, 120_000);

    Ok(())
}

#[test]
fn cascade_rename_archive_and_delete_guards() -> Result<(), Box<dyn std::error::Error>> {
    use finnca_vault::repositories::accounts::archive_account_with_options;
    use finnca_vault::repositories::planning::{
        BudgetPeriod, UpsertBudgetInput, list_budgets, upsert_budget,
    };

    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    manager.set_currency_active("EUR", true)?;

    let bank_group = manager.create_account(CreateAccountInput {
        path: "Assets:Bank".to_string(),
        currency_code: None,
        description: "All bank accounts".to_string(),
        opening_balance_expression: None,
        opening_balance_date: None,
        opening_balance_currency: None,
        is_placeholder: true,
        cash_flow_activity: None,
        is_cash_equivalent: None,
    })?;
    let checking = manager.create_account(account_input(
        "Assets:Bank:Checking",
        Some("USD"),
        "Main checking",
    ))?;
    let savings = manager.create_account(account_input(
        "Assets:Bank:Reserve:EUR",
        Some("EUR"),
        "Euro savings",
    ))?;

    assert!(matches!(
        manager.delete_account(&bank_group.id),
        Err(FinncaError::AccountInUse { .. })
    ));

    {
        let conn = manager.active_connection_mut()?.conn_mut();
        let _ = upsert_budget(
            conn,
            UpsertBudgetInput {
                id: None,
                account_path_prefix: "Assets:Bank:Reserve".to_string(),
                currency_code: "EUR".to_string(),
                limit_expression: "500.00".to_string(),
                period_type: BudgetPeriod::Monthly,
                rollover: false,
                is_active: true,
                start_date: None,
            },
        )?;
    }

    let renamed = manager.update_account(UpdateAccountInput {
        id: bank_group.id.clone(),
        path: "Assets:Banking".to_string(),
        description: "All banking".to_string(),
        is_placeholder: None,
        cash_flow_activity: None,
        is_cash_equivalent: None,
        currency_code: None,
        cascade_children: true,
    })?;
    assert_eq!(renamed.path, "Assets:Banking");
    assert_eq!(renamed.child_count, 2);

    let after = manager.list_accounts(&AccountFilter::default())?;
    assert!(
        after
            .iter()
            .any(|a| a.id == checking.id && a.path == "Assets:Banking:Checking")
    );
    assert!(
        after
            .iter()
            .any(|a| a.id == savings.id && a.path == "Assets:Banking:Reserve:EUR")
    );

    let conn = manager.active_connection_mut()?.conn_mut();
    let budgets = list_budgets(conn, None)?;
    assert!(
        budgets
            .iter()
            .any(|b| b.account_path_prefix == "Assets:Banking:Reserve")
    );

    let _ = archive_account_with_options(conn, &bank_group.id, true, true)?;
    assert!(matches!(
        archive_account_with_options(conn, &checking.id, false, false),
        Err(FinncaError::AccountArchived { .. })
    ));
    assert!(matches!(
        create_account(
            conn,
            account_input("Assets:Banking:Vault", Some("USD"), "New child")
        ),
        Err(FinncaError::AccountArchived { .. })
    ));

    Ok(())
}

#[test]
fn delete_account_guards_exact_budgets() -> Result<(), Box<dyn std::error::Error>> {
    use finnca_vault::repositories::planning::{BudgetPeriod, UpsertBudgetInput, upsert_budget};

    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    let unused = create_account(conn, account_input("Expenses:Temp", None, "Temp"))?;
    let _ = upsert_budget(
        conn,
        UpsertBudgetInput {
            id: None,
            account_path_prefix: "Expenses:Temp".to_string(),
            currency_code: "USD".to_string(),
            limit_expression: "100.00".to_string(),
            period_type: BudgetPeriod::Monthly,
            rollover: false,
            is_active: true,
            start_date: None,
        },
    )?;
    assert!(matches!(
        delete_account(conn, &unused.id),
        Err(FinncaError::AccountInUse { .. })
    ));

    Ok(())
}

#[test]
fn account_metadata_infers_overrides_and_validates_cash_equivalence()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = setup_empty_vault(dir.path(), "USD")?;
    let conn = manager.active_connection_mut()?.conn_mut();

    let checking = create_account(
        conn,
        account_input("Assets:Bank:Checking", Some("USD"), "Checking"),
    )?;
    assert_eq!(checking.cash_flow_activity, CashFlowActivity::Operating);
    assert!(checking.is_cash_equivalent);

    let investments = create_account(
        conn,
        CreateAccountInput {
            cash_flow_activity: Some(CashFlowActivity::Financing),
            is_cash_equivalent: Some(true),
            ..account_input("Assets:Investments", Some("USD"), "Brokerage")
        },
    )?;
    assert_eq!(investments.cash_flow_activity, CashFlowActivity::Financing);
    assert!(investments.is_cash_equivalent);

    let food = create_account(
        conn,
        CreateAccountInput {
            cash_flow_activity: Some(CashFlowActivity::Investing),
            ..account_input("Expenses:Food", None, "Food")
        },
    )?;
    assert_eq!(food.cash_flow_activity, CashFlowActivity::Investing);
    assert!(!food.is_cash_equivalent);

    assert!(matches!(
        create_account(
            conn,
            CreateAccountInput {
                is_cash_equivalent: Some(true),
                ..account_input("Liabilities:Card", Some("USD"), "Card")
            }
        ),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    let updated = update_account(
        conn,
        UpdateAccountInput {
            cash_flow_activity: Some(CashFlowActivity::Operating),
            is_cash_equivalent: Some(false),
            ..update_input(&investments.id, &investments.path, &investments.description)
        },
    )?;
    assert_eq!(updated.cash_flow_activity, CashFlowActivity::Operating);
    assert!(!updated.is_cash_equivalent);

    let unchanged = update_account(
        conn,
        update_input(&updated.id, &updated.path, "Renamed brokerage"),
    )?;
    assert_eq!(unchanged.cash_flow_activity, CashFlowActivity::Operating);
    assert!(!unchanged.is_cash_equivalent);

    assert!(matches!(
        update_account(
            conn,
            UpdateAccountInput {
                is_cash_equivalent: Some(true),
                ..update_input(&food.id, &food.path, &food.description)
            }
        ),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let _ = ensure_trading_fx_account(&tx, "USD")?;
        tx.commit()?;
    }
    let all_accounts = list_accounts(conn, &make_filter(None, None, false, true))?;
    let trading = all_accounts
        .iter()
        .find(|account| account.path == "Trading:FX:USD")
        .ok_or("missing Trading:FX:USD account")?;
    assert_eq!(trading.cash_flow_activity, CashFlowActivity::Operating);
    assert!(!trading.is_cash_equivalent);

    Ok(())
}

#[test]
fn starter_catalog_persists_account_classification() -> Result<(), Box<dyn std::error::Error>> {
    let dir = tempdir()?;
    let mut manager = VaultManager::with_kdf_params(dir.path().to_path_buf(), fast_test_kdf())?;
    manager.create_vault(CreateVaultInput {
        name: "Starter Vault".to_string(),
        password: "strong-test-password".to_string(),
        confirm_password: "strong-test-password".to_string(),
        base_currency: "USD".to_string(),
        template: StarterTemplate::StandardUniversal,
        custom_dir: None,
    })?;

    let conn = manager.active_connection_mut()?.conn_mut();
    let accounts = list_accounts(conn, &AccountFilter::default())?;
    let by_path = |target: &str| {
        accounts
            .iter()
            .find(|account| account.path == target)
            .unwrap_or_else(|| panic!("missing starter account '{target}'"))
    };

    assert!(by_path("Assets:Cash").is_cash_equivalent);
    assert!(!by_path("Assets:Investments").is_cash_equivalent);
    assert_eq!(
        by_path("Assets:Investments").cash_flow_activity,
        CashFlowActivity::Investing
    );
    assert_eq!(
        by_path("Liabilities:Loans").cash_flow_activity,
        CashFlowActivity::Financing
    );
    assert_eq!(
        by_path("Equity:Capital").cash_flow_activity,
        CashFlowActivity::Financing
    );
    Ok(())
}

//! Unit tests for double-entry accounting invariants, Selinger FX compilation, and policy guards.

use crate::accounts::AccountType;
use crate::error::FinncaError;

#[cfg(feature = "specta")]
use super::CompiledJournal;
use super::{
    CompiledPosting, FxRateDraft, FxRateType, JournalStatus, PostingDraft, QuickAccountRef,
    QuickCompileInput, QuickEntryKind, ReconcileState, ReversedPosting, StoredPostingRef,
    build_storno_reversal, compile_quick_entry, ensure_date_unlocked, ensure_entry_mutable,
    validate_iso_date, validate_split_postings,
};

#[cfg(feature = "specta")]
fn assert_specta_type<T: specta::Type>() {}

fn sample_account(
    id: &str,
    path: &str,
    account_type: AccountType,
    currency_code: Option<&str>,
) -> QuickAccountRef {
    QuickAccountRef {
        id: id.to_string(),
        path: path.to_string(),
        account_type,
        currency_code: currency_code.map(str::to_string),
        is_archived: false,
    }
}

fn quick_input(
    from: QuickAccountRef,
    to: QuickAccountRef,
    expr: &str,
    src_ccy: (&str, u8),
    dst_ccy: (&str, u8),
) -> QuickCompileInput {
    QuickCompileInput {
        from_account: from,
        to_account: to,
        amount_expression: expr.to_string(),
        source_currency: src_ccy.0.to_string(),
        source_exponent: src_ccy.1,
        target_currency: dst_ccy.0.to_string(),
        target_exponent: dst_ccy.1,
        target_amount_expression: None,
        fx_rate_decimal: None,
        memo: String::new(),
    }
}

fn posting(
    account_path: &str,
    account_type: AccountType,
    account_currency: Option<&str>,
    currency_code: &str,
    amount_minor: i64,
) -> PostingDraft {
    PostingDraft {
        account_id: format!("id-{account_path}"),
        account_path: account_path.to_string(),
        account_type,
        account_currency: account_currency.map(str::to_string),
        currency_code: currency_code.to_string(),
        amount_minor,
        memo: String::new(),
    }
}

fn posted_ref(
    account_id: &str,
    currency_code: &str,
    amount_minor: i64,
    memo: &str,
    sort_order: i32,
) -> StoredPostingRef {
    StoredPostingRef {
        account_id: account_id.to_string(),
        currency_code: currency_code.to_string(),
        amount_minor,
        memo: memo.to_string(),
        sort_order,
        fx_rate_id: None,
    }
}

#[test]
fn accounting_types_implement_specta_and_db_roundtrips() {
    #[cfg(feature = "specta")]
    {
        assert_specta_type::<JournalStatus>();
        assert_specta_type::<ReconcileState>();
        assert_specta_type::<QuickEntryKind>();
        assert_specta_type::<FxRateType>();
        assert_specta_type::<PostingDraft>();
        assert_specta_type::<FxRateDraft>();
        assert_specta_type::<CompiledPosting>();
        assert_specta_type::<CompiledJournal>();
        assert_specta_type::<QuickAccountRef>();
        assert_specta_type::<QuickCompileInput>();
        assert_specta_type::<StoredPostingRef>();
        assert_specta_type::<ReversedPosting>();
    }

    for status in [
        JournalStatus::Draft,
        JournalStatus::Posted,
        JournalStatus::Reversed,
    ] {
        assert_eq!(JournalStatus::from_str_db(status.as_str()), Ok(status));
    }
    assert!(matches!(
        JournalStatus::from_str_db("Unknown"),
        Err(FinncaError::StorageError { .. })
    ));

    for state in [
        ReconcileState::Uncleared,
        ReconcileState::Cleared,
        ReconcileState::Reconciled,
    ] {
        assert_eq!(ReconcileState::from_str_db(state.as_str()), Ok(state));
    }
    assert!(matches!(
        ReconcileState::from_str_db("Pending"),
        Err(FinncaError::StorageError { .. })
    ));

    for rate_type in [
        FxRateType::Executed,
        FxRateType::Spot,
        FxRateType::Closing,
        FxRateType::Average,
    ] {
        assert_eq!(FxRateType::from_str_db(rate_type.as_str()), Ok(rate_type));
    }
    assert!(matches!(
        FxRateType::from_str_db("Manual"),
        Err(FinncaError::StorageError { .. })
    ));
}

#[test]
fn validate_split_postings_enforces_per_currency_zero_sum_and_single_currency_accounts() {
    let valid = vec![
        posting(
            "Assets:Bank:BCA",
            AccountType::Asset,
            Some("IDR"),
            "IDR",
            -150_000,
        ),
        posting("Expenses:Food", AccountType::Expense, None, "IDR", 100_000),
        posting(
            "Expenses:Tax",
            AccountType::Expense,
            Some("IDR"),
            "IDR",
            50_000,
        ),
    ];
    assert_eq!(validate_split_postings(&valid), Ok(()));

    let asset_no_ccy = vec![
        posting("Assets:Cash", AccountType::Asset, None, "USD", 1_000),
        posting(
            "Equity:Opening-Balances",
            AccountType::Equity,
            None,
            "USD",
            -1_000,
        ),
    ];
    assert!(matches!(
        validate_split_postings(&asset_no_ccy),
        Err(FinncaError::CurrencyMismatch { .. })
    ));

    let liability_mismatch = vec![
        posting(
            "Liabilities:Card",
            AccountType::Liability,
            Some("USD"),
            "EUR",
            -2_000,
        ),
        posting("Expenses:Travel", AccountType::Expense, None, "EUR", 2_000),
    ];
    assert_eq!(
        validate_split_postings(&liability_mismatch),
        Err(FinncaError::CurrencyMismatch {
            account_path: "Liabilities:Card".to_string(),
            expected: "USD".to_string(),
            actual: "EUR".to_string(),
        })
    );

    let unbalanced_multi = vec![
        posting(
            "Assets:Bank:IDR",
            AccountType::Asset,
            Some("IDR"),
            "IDR",
            -100_000,
        ),
        posting("Expenses:Food", AccountType::Expense, None, "IDR", 100_000),
        posting(
            "Assets:Bank:USD",
            AccountType::Asset,
            Some("USD"),
            "USD",
            -5_000,
        ),
        posting("Expenses:Cloud", AccountType::Expense, None, "USD", 4_500),
    ];
    assert_eq!(
        validate_split_postings(&unbalanced_multi),
        Err(FinncaError::UnbalancedJournal {
            currency: "USD".to_string(),
            delta_minor: -500,
        })
    );
}

#[test]
fn validate_split_postings_handles_extremes_and_line_constraints() {
    let valid_multi = vec![
        posting(
            "Assets:Bank:USD",
            AccountType::Asset,
            Some("USD"),
            "USD",
            -10_000,
        ),
        posting("Trading:FX:USD", AccountType::Trading, None, "USD", 10_000),
        posting(
            "Trading:FX:IDR",
            AccountType::Trading,
            None,
            "IDR",
            -1_585_000,
        ),
        posting(
            "Expenses:Cloud",
            AccountType::Expense,
            None,
            "IDR",
            1_585_000,
        ),
    ];
    assert_eq!(validate_split_postings(&valid_multi), Ok(()));

    let zero_line = vec![
        posting("Assets:Cash", AccountType::Asset, Some("USD"), "USD", 0),
        posting("Expenses:Misc", AccountType::Expense, None, "USD", 0),
    ];
    assert!(matches!(
        validate_split_postings(&zero_line),
        Err(FinncaError::InvalidAmount { .. })
    ));
    assert!(matches!(
        validate_split_postings(&valid_multi[..1]),
        Err(FinncaError::InvalidAmount { .. })
    ));

    let empty_ccy = vec![
        posting("Assets:Cash", AccountType::Asset, Some(""), "", -500),
        posting("Expenses:Misc", AccountType::Expense, None, "", 500),
    ];
    assert!(matches!(
        validate_split_postings(&empty_ccy),
        Err(FinncaError::CurrencyNotFound { .. })
    ));

    let extreme_balanced = vec![
        posting(
            "Assets:BigA",
            AccountType::Asset,
            Some("IDR"),
            "IDR",
            i64::MAX,
        ),
        posting(
            "Assets:BigB",
            AccountType::Asset,
            Some("IDR"),
            "IDR",
            i64::MAX,
        ),
        posting("Equity:Offset", AccountType::Equity, None, "IDR", -i64::MAX),
        posting(
            "Equity:Offset2",
            AccountType::Equity,
            None,
            "IDR",
            -i64::MAX,
        ),
    ];
    assert_eq!(validate_split_postings(&extreme_balanced), Ok(()));

    let extreme_unbalanced = vec![
        posting(
            "Assets:BigA",
            AccountType::Asset,
            Some("IDR"),
            "IDR",
            i64::MAX,
        ),
        posting(
            "Assets:BigB",
            AccountType::Asset,
            Some("IDR"),
            "IDR",
            i64::MAX,
        ),
    ];
    assert_eq!(
        validate_split_postings(&extreme_unbalanced),
        Err(FinncaError::UnbalancedJournal {
            currency: "IDR".to_string(),
            delta_minor: i64::MAX,
        })
    );
}

#[test]
fn validate_split_postings_rejects_irreversible_i64_min() {
    let irreversible_min = vec![
        posting(
            "Assets:BigA",
            AccountType::Asset,
            Some("IDR"),
            "IDR",
            i64::MAX,
        ),
        posting("Assets:One", AccountType::Asset, Some("IDR"), "IDR", 1),
        posting("Equity:Offset", AccountType::Equity, None, "IDR", i64::MIN),
    ];
    assert!(matches!(
        validate_split_postings(&irreversible_min),
        Err(FinncaError::InvalidAmount { .. })
    ));
}

#[test]
fn quick_entry_kind_allows_only_matching_account_roles() {
    assert!(QuickEntryKind::Expense.allows(AccountType::Asset, AccountType::Expense));
    assert!(QuickEntryKind::Expense.allows(AccountType::Liability, AccountType::Expense));
    assert!(QuickEntryKind::Expense.allows(AccountType::Expense, AccountType::Asset));
    assert!(!QuickEntryKind::Expense.allows(AccountType::Asset, AccountType::Asset));
    assert!(!QuickEntryKind::Expense.allows(AccountType::Income, AccountType::Expense));
    assert!(!QuickEntryKind::Expense.allows(AccountType::Expense, AccountType::Income));

    assert!(QuickEntryKind::Income.allows(AccountType::Income, AccountType::Asset));
    assert!(QuickEntryKind::Income.allows(AccountType::Asset, AccountType::Income));
    assert!(!QuickEntryKind::Income.allows(AccountType::Expense, AccountType::Asset));
    assert!(!QuickEntryKind::Income.allows(AccountType::Income, AccountType::Expense));

    assert!(QuickEntryKind::Transfer.allows(AccountType::Asset, AccountType::Equity));
    assert!(QuickEntryKind::Transfer.allows(AccountType::Liability, AccountType::Asset));
    assert!(!QuickEntryKind::Transfer.allows(AccountType::Asset, AccountType::Expense));
    assert!(!QuickEntryKind::Transfer.allows(AccountType::Income, AccountType::Asset));
    assert!(!QuickEntryKind::Transfer.allows(AccountType::Asset, AccountType::Trading));
}

#[test]
fn compile_quick_entry_same_currency_and_math_expression() {
    let mut input = quick_input(
        sample_account("acc-cash", "Assets:Cash", AccountType::Asset, Some("IDR")),
        sample_account("acc-food", "Expenses:Food", AccountType::Expense, None),
        "45000 + 12500",
        ("idr", 0),
        ("IDR", 0),
    );
    input.memo = "Lunch and coffee".to_string();

    let Ok(compiled) = compile_quick_entry(input) else {
        panic!("expected same-currency quick entry to compile");
    };
    assert_eq!(compiled.fx_rate, None);
    assert_eq!(
        compiled.postings,
        vec![
            CompiledPosting {
                account_id: Some("acc-cash".to_string()),
                trading_currency: None,
                currency_code: "IDR".to_string(),
                amount_minor: -57_500,
                memo: "Lunch and coffee".to_string(),
                uses_fx_rate: false,
            },
            CompiledPosting {
                account_id: Some("acc-food".to_string()),
                trading_currency: None,
                currency_code: "IDR".to_string(),
                amount_minor: 57_500,
                memo: "Lunch and coffee".to_string(),
                uses_fx_rate: false,
            },
        ]
    );

    let same_acct = quick_input(
        sample_account("acc-cash", "Assets:Cash", AccountType::Asset, Some("USD")),
        sample_account("acc-cash", "Assets:Cash", AccountType::Asset, Some("USD")),
        "10",
        ("USD", 2),
        ("USD", 2),
    );
    assert!(matches!(
        compile_quick_entry(same_acct),
        Err(FinncaError::InvalidAccountPath { .. })
    ));

    let archived = quick_input(
        QuickAccountRef {
            is_archived: true,
            ..sample_account("acc-cash", "Assets:Cash", AccountType::Asset, Some("USD"))
        },
        sample_account("acc-exp", "Expenses:Misc", AccountType::Expense, None),
        "25.00",
        ("USD", 2),
        ("USD", 2),
    );
    assert_eq!(
        compile_quick_entry(archived),
        Err(FinncaError::AccountArchived {
            path: "Assets:Cash".to_string(),
        })
    );
}

#[test]
fn compile_quick_entry_cross_currency_generates_selinger_fx_legs() {
    let mut by_target_expr = quick_input(
        sample_account(
            "acc-usd",
            "Assets:Bank:USD",
            AccountType::Asset,
            Some("USD"),
        ),
        sample_account(
            "acc-idr",
            "Assets:Bank:IDR",
            AccountType::Asset,
            Some("IDR"),
        ),
        "100.00",
        ("USD", 2),
        ("IDR", 0),
    );
    by_target_expr.target_amount_expression = Some("1500000 + 85000".to_string());
    by_target_expr.fx_rate_decimal = Some("15000".to_string());
    by_target_expr.memo = "USD to IDR wire".to_string();

    let Ok(compiled_a) = compile_quick_entry(by_target_expr) else {
        panic!("expected cross-currency quick entry with target expression to compile");
    };
    assert_eq!(
        compiled_a.fx_rate,
        Some(FxRateDraft {
            from_currency: "USD".to_string(),
            to_currency: "IDR".to_string(),
            rate_decimal: "15850".to_string(),
            rate_type: FxRateType::Executed,
        })
    );
    assert_eq!(
        compiled_a.postings,
        vec![
            CompiledPosting {
                account_id: Some("acc-usd".to_string()),
                trading_currency: None,
                currency_code: "USD".to_string(),
                amount_minor: -10_000,
                memo: "USD to IDR wire".to_string(),
                uses_fx_rate: true,
            },
            CompiledPosting {
                account_id: None,
                trading_currency: Some("USD".to_string()),
                currency_code: "USD".to_string(),
                amount_minor: 10_000,
                memo: "USD to IDR wire".to_string(),
                uses_fx_rate: true,
            },
            CompiledPosting {
                account_id: None,
                trading_currency: Some("IDR".to_string()),
                currency_code: "IDR".to_string(),
                amount_minor: -1_585_000,
                memo: "USD to IDR wire".to_string(),
                uses_fx_rate: true,
            },
            CompiledPosting {
                account_id: Some("acc-idr".to_string()),
                trading_currency: None,
                currency_code: "IDR".to_string(),
                amount_minor: 1_585_000,
                memo: "USD to IDR wire".to_string(),
                uses_fx_rate: true,
            },
        ]
    );

    let mut by_rate = quick_input(
        sample_account(
            "acc-usd",
            "Assets:Bank:USD",
            AccountType::Asset,
            Some("USD"),
        ),
        sample_account("acc-exp", "Expenses:Software", AccountType::Expense, None),
        "10.00",
        ("USD", 2),
        ("EUR", 2),
    );
    by_rate.fx_rate_decimal = Some("0.923500".to_string());
    by_rate.memo = "SaaS subscription".to_string();

    let Ok(compiled_b) = compile_quick_entry(by_rate) else {
        panic!("expected cross-currency quick entry with FX rate to compile");
    };
    assert_eq!(
        compiled_b.fx_rate,
        Some(FxRateDraft {
            from_currency: "USD".to_string(),
            to_currency: "EUR".to_string(),
            rate_decimal: "0.9235".to_string(),
            rate_type: FxRateType::Executed,
        })
    );
    assert_eq!(compiled_b.postings[2].amount_minor, -924);
    assert_eq!(compiled_b.postings[3].amount_minor, 924);
}

#[test]
fn compile_quick_entry_rejects_invalid_amounts_and_fx_rates() {
    for bad_expr in ["10 - 10", "-5", "10 / 3"] {
        let input = quick_input(
            sample_account("acc-cash", "Assets:Cash", AccountType::Asset, Some("USD")),
            sample_account("acc-exp", "Expenses:Misc", AccountType::Expense, None),
            bad_expr,
            ("USD", 2),
            ("USD", 2),
        );
        assert!(matches!(
            compile_quick_entry(input),
            Err(FinncaError::InvalidAmount { .. })
        ));
    }

    let missing_fx = quick_input(
        sample_account(
            "acc-usd",
            "Assets:Bank:USD",
            AccountType::Asset,
            Some("USD"),
        ),
        sample_account(
            "acc-idr",
            "Assets:Bank:IDR",
            AccountType::Asset,
            Some("IDR"),
        ),
        "50",
        ("USD", 2),
        ("IDR", 0),
    );
    assert!(matches!(
        compile_quick_entry(missing_fx),
        Err(FinncaError::InvalidFxRate { .. })
    ));

    for bad_rate in ["0", "-1.5", "1_000", "1e2", "abc"] {
        let mut input = quick_input(
            sample_account(
                "acc-usd",
                "Assets:Bank:USD",
                AccountType::Asset,
                Some("USD"),
            ),
            sample_account(
                "acc-idr",
                "Assets:Bank:IDR",
                AccountType::Asset,
                Some("IDR"),
            ),
            "50",
            ("USD", 2),
            ("IDR", 0),
        );
        input.fx_rate_decimal = Some(bad_rate.to_string());
        assert!(matches!(
            compile_quick_entry(input),
            Err(FinncaError::InvalidFxRate { .. })
        ));
    }
}

#[test]
fn reversal_and_policy_guards_enforce_immutability() {
    let posted_lines = vec![
        posted_ref("acc-1", "USD", -2_500, "Coffee", 0),
        posted_ref("acc-2", "USD", 2_500, "Coffee", 1),
    ];

    let Ok(reversed) = build_storno_reversal(JournalStatus::Posted, &posted_lines, "entry-1")
    else {
        panic!("expected storno reversal of Posted entry to succeed");
    };
    assert_eq!(
        reversed,
        vec![
            ReversedPosting {
                account_id: "acc-1".to_string(),
                currency_code: "USD".to_string(),
                amount_minor: 2_500,
                memo: "Coffee".to_string(),
                sort_order: 0,
                fx_rate_id: None,
            },
            ReversedPosting {
                account_id: "acc-2".to_string(),
                currency_code: "USD".to_string(),
                amount_minor: -2_500,
                memo: "Coffee".to_string(),
                sort_order: 1,
                fx_rate_id: None,
            },
        ]
    );

    for bad_status in [JournalStatus::Draft, JournalStatus::Reversed] {
        assert_eq!(
            build_storno_reversal(bad_status, &posted_lines, "entry-2"),
            Err(FinncaError::ImmutableEntry {
                entry_id: "entry-2".to_string(),
            })
        );
    }

    let min_lines = vec![
        posted_ref("a1", "IDR", i64::MIN, "", 0),
        posted_ref("a2", "IDR", i64::MAX, "", 1),
        posted_ref("a3", "IDR", 1, "", 2),
    ];
    assert!(matches!(
        build_storno_reversal(JournalStatus::Posted, &min_lines, "entry-min"),
        Err(FinncaError::InvalidAmount { .. })
    ));

    assert_eq!(
        ensure_entry_mutable(JournalStatus::Draft, false, true, "e1"),
        Ok(())
    );
    assert_eq!(
        ensure_entry_mutable(JournalStatus::Draft, false, false, "e1b"),
        Ok(())
    );
    for (status, reconciled, strict, id) in [
        (JournalStatus::Posted, false, false, "e2"),
        (JournalStatus::Posted, false, true, "e3"),
        (JournalStatus::Posted, true, false, "e4"),
        (JournalStatus::Draft, true, false, "e4b"),
        (JournalStatus::Reversed, false, false, "e5"),
    ] {
        assert_eq!(
            ensure_entry_mutable(status, reconciled, strict, id),
            Err(FinncaError::ImmutableEntry {
                entry_id: id.to_string(),
            })
        );
    }

    assert_eq!(
        ensure_date_unlocked("2026-01-31", Some("2026-02-01"), true),
        Err(FinncaError::LockedPeriod {
            entry_date: "2026-01-31".to_string(),
            lock_before_date: "2026-02-01".to_string(),
        })
    );
    assert_eq!(
        ensure_date_unlocked("2026-01-31", Some("2026-02-01"), false),
        Err(FinncaError::LockedPeriod {
            entry_date: "2026-01-31".to_string(),
            lock_before_date: "2026-02-01".to_string(),
        })
    );
    assert_eq!(
        ensure_date_unlocked("2026-02-01", Some("2026-02-01"), true),
        Ok(())
    );
    assert_eq!(
        ensure_date_unlocked("2026-02-01", Some("2026-02-01"), false),
        Ok(())
    );
    assert!(matches!(
        ensure_date_unlocked("2026-02-30", None, false),
        Err(FinncaError::StorageError { .. })
    ));
}

#[test]
fn validate_iso_date_enforces_strict_calendar_rules() {
    assert_eq!(validate_iso_date("2024-02-29"), Ok(()));
    assert_eq!(validate_iso_date("2000-02-29"), Ok(()));
    for bad_date in [
        "2026-02-30",
        "2026-02-29",
        "1900-02-29",
        "2026-04-31",
        "2026-13-01",
        "2026-00-10",
        "2026-01-00",
        "2026-1-01",
        " 2026-01-01",
        "2026/01/01",
        "",
    ] {
        assert!(matches!(
            validate_iso_date(bad_date),
            Err(FinncaError::StorageError { .. })
        ));
        assert!(matches!(
            ensure_date_unlocked(bad_date, None, false),
            Err(FinncaError::StorageError { .. })
        ));
    }
}

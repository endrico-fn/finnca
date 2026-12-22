//! Double-entry accounting invariants, Selinger FX clearing compiler, storno reversal,
//! and accounting policy guards.

use std::collections::BTreeMap;

use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};

use crate::accounts::AccountType;
use crate::currency::{parse_decimal_to_minor, validate_custom_exponent, validate_safe_js_minor};
use crate::error::FinncaError;
use crate::expression::evaluate_expression;

/// Lifecycle state of a persisted journal entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum JournalStatus {
    /// Editable unposted entry excluded from finalized ledger balances.
    Draft,
    /// Finalized double-entry journal entry included in ledger balances.
    Posted,
    /// Posted entry that has been offset by a storno reversal entry.
    Reversed,
}

crate::db_string_enum!(JournalStatus, "journal status" {
    Draft => "Draft",
    Posted => "Posted",
    Reversed => "Reversed",
});

/// Reconciliation state of a journal posting against an external statement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum ReconcileState {
    /// Posting has not been cleared against an external statement.
    Uncleared,
    /// Posting has been matched during an in-progress reconciliation.
    Cleared,
    /// Posting is locked as part of a completed statement reconciliation.
    Reconciled,
}

crate::db_string_enum!(ReconcileState, "reconcile state" {
    Uncleared => "Uncleared",
    Cleared => "Cleared",
    Reconciled => "Reconciled",
});

/// Classification for two-account quick journal entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum QuickEntryKind {
    /// Outflow from an asset/liability account to an expense account.
    Expense,
    /// Inflow from an income account to an asset/liability account.
    Income,
    /// Movement between asset/liability/equity accounts.
    Transfer,
}

impl QuickEntryKind {
    /// Returns whether this semantic kind permits postings between the two account types.
    ///
    /// `Expense` and `Income` require the matching P&L account on either posting side,
    /// while `Transfer` accepts only balance-sheet accounts.
    #[must_use]
    pub const fn allows(self, from: AccountType, to: AccountType) -> bool {
        let from_balance_sheet = matches!(
            from,
            AccountType::Asset | AccountType::Liability | AccountType::Equity
        );
        let to_balance_sheet = matches!(
            to,
            AccountType::Asset | AccountType::Liability | AccountType::Equity
        );
        match self {
            Self::Expense => {
                (from_balance_sheet && matches!(to, AccountType::Expense))
                    || (matches!(from, AccountType::Expense) && to_balance_sheet)
            }
            Self::Income => {
                (matches!(from, AccountType::Income) && to_balance_sheet)
                    || (from_balance_sheet && matches!(to, AccountType::Income))
            }
            Self::Transfer => from_balance_sheet && to_balance_sheet,
        }
    }
}

/// Provenance classification for a foreign-exchange conversion rate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum FxRateType {
    /// Actual rate implied or recorded when a transaction executed.
    Executed,
    /// Point-in-time market spot rate.
    Spot,
    /// Period-end closing rate for balance sheet translation.
    Closing,
    /// Period average rate for income statement translation.
    Average,
}

crate::db_string_enum!(FxRateType, "FX rate type" {
    Executed => "Executed",
    Spot => "Spot",
    Closing => "Closing",
    Average => "Average",
});

/// Candidate split-mode posting validated for double-entry invariants.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PostingDraft {
    /// Target account identifier.
    pub account_id: String,
    /// Account path used in diagnostics and error reporting.
    pub account_path: String,
    /// Classification of the target account.
    pub account_type: AccountType,
    /// Fixed currency required by the target account, or `None` if multi-currency.
    pub account_currency: Option<String>,
    /// Currency code of this posting line.
    pub currency_code: String,
    /// Signed minor-unit posting amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Optional posting-level memo.
    pub memo: String,
}

/// Exchange rate record generated during cross-currency quick-entry compilation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FxRateDraft {
    /// Source currency code.
    pub from_currency: String,
    /// Destination currency code.
    pub to_currency: String,
    /// Exact normalized decimal string representation of the rate.
    pub rate_decimal: String,
    /// Provenance classification of the rate.
    pub rate_type: FxRateType,
}

/// Compiled posting ready for persistence, targeting either a user account or `Trading:FX:<CCY>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CompiledPosting {
    /// Concrete account ID for user accounts, or `None` for lazy `Trading:FX:<CCY>` clearing accounts.
    pub account_id: Option<String>,
    /// Currency code suffix when targeting a lazy `Trading:FX:<CCY>` clearing account.
    pub trading_currency: Option<String>,
    /// Posting currency code.
    pub currency_code: String,
    /// Signed minor-unit amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Posting-level memo.
    pub memo: String,
    /// Whether this posting should be linked to the compiled FX rate record.
    pub uses_fx_rate: bool,
}

/// Output of [`compile_quick_entry`] containing balanced postings and optional FX metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CompiledJournal {
    /// Compiled balanced postings (2 for same-currency, 4 for Selinger FX cross-currency).
    pub postings: Vec<CompiledPosting>,
    /// Executed FX rate metadata when source and target currencies differ.
    pub fx_rate: Option<FxRateDraft>,
}

/// Account metadata snapshot required to compile a quick entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct QuickAccountRef {
    /// Unique account identifier.
    pub id: String,
    /// Colon-delimited account path.
    pub path: String,
    /// Account classification.
    pub account_type: AccountType,
    /// Account currency constraint, or `None` for multi-currency accounts.
    pub currency_code: Option<String>,
    /// Whether the account has been archived.
    pub is_archived: bool,
}

/// Input parameters for compiling a two-account quick entry (same-currency or cross-currency).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct QuickCompileInput {
    /// Credited source account (`-src_minor`).
    pub from_account: QuickAccountRef,
    /// Debited destination account (`+dst_minor`).
    pub to_account: QuickAccountRef,
    /// Arithmetic or decimal expression for the source amount in major units.
    pub amount_expression: String,
    /// Currency code of the source leg.
    pub source_currency: String,
    /// Minor-unit decimal exponent of `source_currency` (`0..=8`).
    pub source_exponent: u8,
    /// Currency code of the destination leg.
    pub target_currency: String,
    /// Minor-unit decimal exponent of `target_currency` (`0..=8`).
    pub target_exponent: u8,
    /// Optional explicit destination amount expression in major units.
    pub target_amount_expression: Option<String>,
    /// Optional FX rate decimal string (`target = source * rate`).
    pub fx_rate_decimal: Option<String>,
    /// Memo propagated to generated postings.
    pub memo: String,
}

/// Stored posting summary passed into [`build_storno_reversal`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StoredPostingRef {
    /// Account identifier of the stored posting.
    pub account_id: String,
    /// Currency code of the stored posting.
    pub currency_code: String,
    /// Signed minor-unit amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Stored memo text.
    pub memo: String,
    /// Original line ordering index.
    pub sort_order: i32,
    /// Executed FX rate snapshot linked to this posting, if any.
    pub fx_rate_id: Option<String>,
}

/// Reversed posting produced by [`build_storno_reversal`] with negated `amount_minor`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReversedPosting {
    /// Account identifier preserved from the original posting.
    pub account_id: String,
    /// Currency code preserved from the original posting.
    pub currency_code: String,
    /// Negated minor-unit amount.
    pub amount_minor: i64,
    /// Memo preserved from the original posting.
    pub memo: String,
    /// Line ordering preserved from the original posting.
    pub sort_order: i32,
    /// FX rate snapshot preserved from the original posting.
    pub fx_rate_id: Option<String>,
}

/// Validates that `date` uses strict `YYYY-MM-DD` formatting and represents a real calendar date.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `date` is malformed or outside calendar bounds.
pub fn validate_iso_date(date: &str) -> Result<(), FinncaError> {
    let bytes = date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return Err(FinncaError::StorageError {
            message: format!("invalid ISO date '{date}': expected YYYY-MM-DD"),
        });
    }

    let (Some(year), Some(month), Some(day)) = (
        parse_ascii_digits(&bytes[0..4]),
        parse_ascii_digits(&bytes[5..7]),
        parse_ascii_digits(&bytes[8..10]),
    ) else {
        return Err(FinncaError::StorageError {
            message: format!("invalid ISO date '{date}': expected numeric YYYY-MM-DD"),
        });
    };

    let Some(max_day) = days_in_month(year, month) else {
        return Err(FinncaError::StorageError {
            message: format!("invalid ISO date '{date}': month {month} is out of range 1..=12"),
        });
    };

    if day == 0 || day > max_day {
        return Err(FinncaError::StorageError {
            message: format!(
                "invalid ISO date '{date}': day {day} is out of range for {year:04}-{month:02}"
            ),
        });
    }

    Ok(())
}

/// Validates split-mode postings for minimum count, non-zero amounts, account currency
/// compatibility, and exact per-currency zero-sum balance.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`], [`FinncaError::CurrencyNotFound`],
/// [`FinncaError::CurrencyMismatch`], or [`FinncaError::UnbalancedJournal`].
pub fn validate_split_postings(postings: &[PostingDraft]) -> Result<(), FinncaError> {
    if postings.len() < 2 {
        return Err(FinncaError::InvalidAmount {
            input: format!("{} posting(s)", postings.len()),
            reason: "journal entry must contain at least 2 postings".to_string(),
        });
    }

    for posting in postings {
        if posting.amount_minor == 0 {
            return Err(FinncaError::InvalidAmount {
                input: "0".to_string(),
                reason: format!(
                    "posting amount for account '{}' cannot be zero",
                    posting.account_path
                ),
            });
        }
        validate_account_currency(
            &posting.account_path,
            posting.account_type,
            posting.account_currency.as_deref(),
            &posting.currency_code,
        )?;
    }

    verify_per_currency_zero_sum(
        postings
            .iter()
            .map(|posting| (posting.currency_code.as_str(), posting.amount_minor)),
    )
}

/// Compiles a quick entry into balanced same-currency postings or 4-leg Selinger FX postings.
///
/// # Errors
///
/// Returns [`FinncaError::AccountArchived`], [`FinncaError::InvalidAccountPath`],
/// [`FinncaError::CurrencyNotFound`], [`FinncaError::CurrencyMismatch`],
/// [`FinncaError::InvalidExpression`], [`FinncaError::InvalidAmount`],
/// [`FinncaError::InvalidFxRate`], or [`FinncaError::UnbalancedJournal`].
pub fn compile_quick_entry(input: QuickCompileInput) -> Result<CompiledJournal, FinncaError> {
    let source_currency = input.source_currency.trim().to_ascii_uppercase();
    let target_currency = input.target_currency.trim().to_ascii_uppercase();

    validate_quick_accounts(
        &input.from_account,
        &input.to_account,
        &source_currency,
        &target_currency,
    )?;

    let (src_major, src_minor) =
        evaluate_positive_minor(&input.amount_expression, input.source_exponent, "amount")?;
    let _ = validate_safe_js_minor(src_minor, &input.amount_expression)?;
    let neg_src_minor = checked_neg_minor(src_minor, &input.amount_expression)?;

    if source_currency == target_currency {
        if input.source_exponent != input.target_exponent {
            return Err(FinncaError::InvalidAmount {
                input: input.target_exponent.to_string(),
                reason: format!(
                    "mismatched currency exponents ({} vs {}) for {source_currency}",
                    input.source_exponent, input.target_exponent
                ),
            });
        }
        return build_same_currency_journal(
            input.from_account.id,
            input.to_account.id,
            source_currency,
            src_minor,
            neg_src_minor,
            input.memo,
        );
    }

    let (dst_minor, rate_decimal) = resolve_cross_currency_target(
        src_major,
        input.target_exponent,
        input
            .target_amount_expression
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        input
            .fx_rate_decimal
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    )?;
    let _ = validate_safe_js_minor(dst_minor, &dst_minor.to_string())?;
    let neg_dst_minor = checked_neg_minor(dst_minor, &dst_minor.to_string())?;

    build_selinger_fx_journal(SelingerParams {
        from_account_id: input.from_account.id,
        to_account_id: input.to_account.id,
        source_currency,
        target_currency,
        src_minor,
        neg_src_minor,
        dst_minor,
        neg_dst_minor,
        rate_decimal,
        memo: input.memo,
    })
}

/// Builds a storno reversal posting set by negating every posting of a posted journal entry.
///
/// # Errors
///
/// Returns [`FinncaError::ImmutableEntry`] if the entry is not [`JournalStatus::Posted`],
/// [`FinncaError::InvalidAmount`] if postings are insufficient, zero, or overflow `i64` negation,
/// or [`FinncaError::UnbalancedJournal`] if postings do not balance per currency.
pub fn build_storno_reversal(
    original_status: JournalStatus,
    original_postings: &[StoredPostingRef],
    entry_id: &str,
) -> Result<Vec<ReversedPosting>, FinncaError> {
    if original_status != JournalStatus::Posted {
        return Err(FinncaError::ImmutableEntry {
            entry_id: entry_id.to_string(),
        });
    }

    if original_postings.len() < 2 {
        return Err(FinncaError::InvalidAmount {
            input: format!("{} posting(s)", original_postings.len()),
            reason: "journal entry must contain at least 2 postings to reverse".to_string(),
        });
    }

    let mut reversed = Vec::with_capacity(original_postings.len());
    for posting in original_postings {
        if posting.amount_minor == 0 {
            return Err(FinncaError::InvalidAmount {
                input: "0".to_string(),
                reason: "posting amount cannot be zero".to_string(),
            });
        }
        let negated =
            posting
                .amount_minor
                .checked_neg()
                .ok_or_else(|| FinncaError::InvalidAmount {
                    input: posting.amount_minor.to_string(),
                    reason: "cannot negate i64::MIN minor amount during reversal".to_string(),
                })?;

        reversed.push(ReversedPosting {
            account_id: posting.account_id.clone(),
            currency_code: posting.currency_code.clone(),
            amount_minor: negated,
            memo: posting.memo.clone(),
            sort_order: posting.sort_order,
            fx_rate_id: posting.fx_rate_id.clone(),
        });
    }

    verify_per_currency_zero_sum(
        reversed
            .iter()
            .map(|line| (line.currency_code.as_str(), line.amount_minor)),
    )?;

    Ok(reversed)
}

/// Enforces posted-entry immutability: only `Draft` entries may be edited or deleted.
///
/// `Posted` and `Reversed` entries are immutable; corrections must use a storno reversal.
/// The reconciliation and audit-policy parameters remain part of the API for callers, but
/// neither can waive posted-entry immutability.
///
/// # Errors
///
/// Returns [`FinncaError::ImmutableEntry`] when editing or deleting the entry is prohibited.
pub fn ensure_entry_mutable(
    status: JournalStatus,
    has_reconciled_posting: bool,
    _strict_audit: bool,
    entry_id: &str,
) -> Result<(), FinncaError> {
    if has_reconciled_posting {
        return Err(FinncaError::ImmutableEntry {
            entry_id: entry_id.to_string(),
        });
    }

    match status {
        JournalStatus::Draft => Ok(()),
        JournalStatus::Posted | JournalStatus::Reversed => Err(FinncaError::ImmutableEntry {
            entry_id: entry_id.to_string(),
        }),
    }
}

/// Validates `entry_date` and enforces the configured closed-period cutoff.
///
/// The cutoff applies to every accounting policy so a configured lock date is a real
/// bookkeeping boundary, not a UI preference. The third parameter is retained for compatibility
/// with existing callers and does not weaken enforcement.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if a date string is invalid, or
/// [`FinncaError::LockedPeriod`] if `entry_date < lock_before_date`.
pub fn ensure_date_unlocked(
    entry_date: &str,
    lock_before_date: Option<&str>,
    _strict_audit: bool,
) -> Result<(), FinncaError> {
    validate_iso_date(entry_date)?;

    if let Some(lock_date) = lock_before_date {
        validate_iso_date(lock_date)?;
        if entry_date < lock_date {
            return Err(FinncaError::LockedPeriod {
                entry_date: entry_date.to_string(),
                lock_before_date: lock_date.to_string(),
            });
        }
    }

    Ok(())
}

struct SelingerParams {
    from_account_id: String,
    to_account_id: String,
    source_currency: String,
    target_currency: String,
    src_minor: i64,
    neg_src_minor: i64,
    dst_minor: i64,
    neg_dst_minor: i64,
    rate_decimal: String,
    memo: String,
}

fn validate_quick_accounts(
    from_account: &QuickAccountRef,
    to_account: &QuickAccountRef,
    source_currency: &str,
    target_currency: &str,
) -> Result<(), FinncaError> {
    if from_account.is_archived {
        return Err(FinncaError::AccountArchived {
            path: from_account.path.clone(),
        });
    }
    if to_account.is_archived {
        return Err(FinncaError::AccountArchived {
            path: to_account.path.clone(),
        });
    }
    if from_account.id == to_account.id {
        return Err(FinncaError::InvalidAccountPath {
            path: to_account.path.clone(),
            reason: "source and destination accounts cannot be the same".to_string(),
        });
    }

    validate_account_currency(
        &from_account.path,
        from_account.account_type,
        from_account.currency_code.as_deref(),
        source_currency,
    )?;
    validate_account_currency(
        &to_account.path,
        to_account.account_type,
        to_account.currency_code.as_deref(),
        target_currency,
    )
}

fn build_same_currency_journal(
    from_account_id: String,
    to_account_id: String,
    currency_code: String,
    src_minor: i64,
    neg_src_minor: i64,
    memo: String,
) -> Result<CompiledJournal, FinncaError> {
    let postings = vec![
        CompiledPosting {
            account_id: Some(from_account_id),
            trading_currency: None,
            currency_code: currency_code.clone(),
            amount_minor: neg_src_minor,
            memo: memo.clone(),
            uses_fx_rate: false,
        },
        CompiledPosting {
            account_id: Some(to_account_id),
            trading_currency: None,
            currency_code,
            amount_minor: src_minor,
            memo,
            uses_fx_rate: false,
        },
    ];
    verify_compiled_zero_sum(&postings)?;
    Ok(CompiledJournal {
        postings,
        fx_rate: None,
    })
}

fn build_selinger_fx_journal(params: SelingerParams) -> Result<CompiledJournal, FinncaError> {
    let postings = vec![
        CompiledPosting {
            account_id: Some(params.from_account_id),
            trading_currency: None,
            currency_code: params.source_currency.clone(),
            amount_minor: params.neg_src_minor,
            memo: params.memo.clone(),
            uses_fx_rate: true,
        },
        CompiledPosting {
            account_id: None,
            trading_currency: Some(params.source_currency.clone()),
            currency_code: params.source_currency.clone(),
            amount_minor: params.src_minor,
            memo: params.memo.clone(),
            uses_fx_rate: true,
        },
        CompiledPosting {
            account_id: None,
            trading_currency: Some(params.target_currency.clone()),
            currency_code: params.target_currency.clone(),
            amount_minor: params.neg_dst_minor,
            memo: params.memo.clone(),
            uses_fx_rate: true,
        },
        CompiledPosting {
            account_id: Some(params.to_account_id),
            trading_currency: None,
            currency_code: params.target_currency.clone(),
            amount_minor: params.dst_minor,
            memo: params.memo,
            uses_fx_rate: true,
        },
    ];
    verify_compiled_zero_sum(&postings)?;
    Ok(CompiledJournal {
        postings,
        fx_rate: Some(FxRateDraft {
            from_currency: params.source_currency,
            to_currency: params.target_currency,
            rate_decimal: params.rate_decimal,
            rate_type: FxRateType::Executed,
        }),
    })
}

fn verify_compiled_zero_sum(postings: &[CompiledPosting]) -> Result<(), FinncaError> {
    verify_per_currency_zero_sum(
        postings
            .iter()
            .map(|line| (line.currency_code.as_str(), line.amount_minor)),
    )
}

fn checked_neg_minor(amount_minor: i64, input_label: &str) -> Result<i64, FinncaError> {
    amount_minor
        .checked_neg()
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: input_label.to_string(),
            reason: "amount overflows signed 64-bit negation".to_string(),
        })
}

fn parse_ascii_digits(bytes: &[u8]) -> Option<u32> {
    let mut value: u32 = 0;
    for &byte in bytes {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value * 10 + u32::from(byte - b'0');
    }
    Some(value)
}

const fn is_leap_year(year: u32) -> bool {
    (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
}

const fn days_in_month(year: u32, month: u32) -> Option<u32> {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => Some(31),
        4 | 6 | 9 | 11 => Some(30),
        2 => Some(if is_leap_year(year) { 29 } else { 28 }),
        _ => None,
    }
}

fn validate_account_currency(
    account_path: &str,
    account_type: AccountType,
    account_currency: Option<&str>,
    posting_currency: &str,
) -> Result<(), FinncaError> {
    if posting_currency.trim().is_empty() {
        return Err(FinncaError::CurrencyNotFound {
            code: posting_currency.to_string(),
        });
    }

    if account_type.is_single_currency_required() && account_currency.is_none() {
        return Err(FinncaError::CurrencyMismatch {
            account_path: account_path.to_string(),
            expected: "configured single currency".to_string(),
            actual: "none".to_string(),
        });
    }

    if let Some(expected) = account_currency
        && expected != posting_currency
    {
        return Err(FinncaError::CurrencyMismatch {
            account_path: account_path.to_string(),
            expected: expected.to_string(),
            actual: posting_currency.to_string(),
        });
    }

    Ok(())
}

fn verify_per_currency_zero_sum<'a, I>(items: I) -> Result<(), FinncaError>
where
    I: IntoIterator<Item = (&'a str, i64)>,
{
    let mut sums: BTreeMap<&'a str, i128> = BTreeMap::new();
    for (currency, amount_minor) in items {
        let entry = sums.entry(currency).or_insert(0);
        *entry += i128::from(amount_minor);
    }

    for (currency, sum) in sums {
        if sum != 0 {
            let delta_minor =
                i64::try_from(sum).unwrap_or(if sum < 0 { i64::MIN } else { i64::MAX });
            return Err(FinncaError::UnbalancedJournal {
                currency: currency.to_string(),
                delta_minor,
            });
        }
    }

    Ok(())
}

fn evaluate_positive_minor(
    expression: &str,
    exponent: u8,
    label: &str,
) -> Result<(Decimal, i64), FinncaError> {
    validate_custom_exponent(exponent)?;
    let value = evaluate_expression(expression)?;
    if value <= Decimal::ZERO {
        return Err(FinncaError::InvalidAmount {
            input: expression.to_string(),
            reason: format!("{label} must be greater than zero"),
        });
    }

    let minor = parse_decimal_to_minor(&value.to_string(), exponent)?;
    if minor <= 0 {
        return Err(FinncaError::InvalidAmount {
            input: expression.to_string(),
            reason: format!("{label} must be greater than zero"),
        });
    }

    Ok((value, minor))
}

fn resolve_cross_currency_target(
    src_major: Decimal,
    target_exponent: u8,
    target_amount_expression: Option<&str>,
    fx_rate_decimal: Option<&str>,
) -> Result<(i64, String), FinncaError> {
    if let Some(target_expr) = target_amount_expression {
        let (dst_major, dst_minor) =
            evaluate_positive_minor(target_expr, target_exponent, "target amount")?;
        let rate = dst_major
            .checked_div(src_major)
            .ok_or_else(|| FinncaError::InvalidFxRate {
                reason: "FX rate calculation overflowed".to_string(),
            })?
            .normalize();
        if rate <= Decimal::ZERO {
            return Err(FinncaError::InvalidFxRate {
                reason: "computed FX rate must be greater than zero".to_string(),
            });
        }
        return Ok((dst_minor, rate.to_string()));
    }

    if let Some(rate_raw) = fx_rate_decimal {
        if rate_raw.contains('_') {
            return Err(FinncaError::InvalidFxRate {
                reason: "FX rate cannot contain underscores".to_string(),
            });
        }
        let rate = Decimal::from_str_exact(rate_raw).map_err(|err| FinncaError::InvalidFxRate {
            reason: err.to_string(),
        })?;
        if rate <= Decimal::ZERO {
            return Err(FinncaError::InvalidFxRate {
                reason: "FX rate must be greater than zero".to_string(),
            });
        }

        let dst_product =
            src_major
                .checked_mul(rate)
                .ok_or_else(|| FinncaError::InvalidFxRate {
                    reason: "converted amount overflowed decimal range".to_string(),
                })?;
        let dst_rounded = dst_product.round_dp_with_strategy(
            u32::from(target_exponent),
            RoundingStrategy::MidpointAwayFromZero,
        );
        let dst_minor = parse_decimal_to_minor(&dst_rounded.to_string(), target_exponent)?;
        if dst_minor <= 0 {
            return Err(FinncaError::InvalidAmount {
                input: dst_rounded.to_string(),
                reason: "converted target amount must be greater than zero".to_string(),
            });
        }
        return Ok((dst_minor, rate.normalize().to_string()));
    }

    Err(FinncaError::InvalidFxRate {
        reason: "cross-currency entry requires either target amount or FX rate".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use crate::accounts::AccountType;
    use crate::error::FinncaError;

    use super::{
        CompiledJournal, CompiledPosting, FxRateDraft, FxRateType, JournalStatus, PostingDraft,
        QuickAccountRef, QuickCompileInput, QuickEntryKind, ReconcileState, ReversedPosting,
        StoredPostingRef, build_storno_reversal, compile_quick_entry, ensure_date_unlocked,
        ensure_entry_mutable, validate_iso_date, validate_split_postings,
    };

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
            posting("Equity:Offset", AccountType::Equity, None, "IDR", i64::MIN),
            posting("Equity:Offset2", AccountType::Equity, None, "IDR", i64::MIN),
            posting("Equity:Offset3", AccountType::Equity, None, "IDR", 2),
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
}

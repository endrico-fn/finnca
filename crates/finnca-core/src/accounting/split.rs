//! Split-posting validation, account-currency enforcement, and per-currency zero-sum checks.

use std::collections::BTreeMap;

use crate::accounts::AccountType;
use crate::error::FinncaError;

use super::{CompiledPosting, PostingDraft};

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
        if posting.amount_minor == i64::MIN {
            return Err(FinncaError::InvalidAmount {
                input: i64::MIN.to_string(),
                reason: format!(
                    "posting amount for account '{}' overflows signed 64-bit negation",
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

pub(super) fn verify_compiled_zero_sum(postings: &[CompiledPosting]) -> Result<(), FinncaError> {
    verify_per_currency_zero_sum(
        postings
            .iter()
            .map(|line| (line.currency_code.as_str(), line.amount_minor)),
    )
}

pub(super) fn checked_neg_minor(amount_minor: i64, input_label: &str) -> Result<i64, FinncaError> {
    amount_minor
        .checked_neg()
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: input_label.to_string(),
            reason: "amount overflows signed 64-bit negation".to_string(),
        })
}

pub(super) fn validate_account_currency(
    account_path: &str,
    account_type: AccountType,
    account_currency: Option<&str>,
    posting_currency: &str,
) -> Result<(), FinncaError> {
    let normalized_posting = posting_currency.trim().to_ascii_uppercase();
    if normalized_posting.is_empty() {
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

    if let Some(expected) = account_currency {
        let normalized_expected = expected.trim().to_ascii_uppercase();
        if normalized_expected != normalized_posting {
            return Err(FinncaError::CurrencyMismatch {
                account_path: account_path.to_string(),
                expected: normalized_expected,
                actual: normalized_posting,
            });
        }
    }

    Ok(())
}

pub(super) fn verify_per_currency_zero_sum<'a, I>(items: I) -> Result<(), FinncaError>
where
    I: IntoIterator<Item = (&'a str, i64)>,
{
    let mut sums: BTreeMap<String, i128> = BTreeMap::new();
    for (currency, amount_minor) in items {
        let normalized = currency.trim().to_ascii_uppercase();
        let entry = sums.entry(normalized).or_insert(0);
        *entry += i128::from(amount_minor);
    }

    for (currency, sum) in sums {
        if sum != 0 {
            let delta_minor =
                i64::try_from(sum).unwrap_or(if sum < 0 { i64::MIN } else { i64::MAX });
            return Err(FinncaError::UnbalancedJournal {
                currency,
                delta_minor,
            });
        }
    }

    Ok(())
}

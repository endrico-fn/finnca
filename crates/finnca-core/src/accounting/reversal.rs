//! Storno reversal builder for immutable posted journal entries.

use crate::error::FinncaError;

use super::split::verify_per_currency_zero_sum;
use super::{JournalStatus, ReversedPosting, StoredPostingRef};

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

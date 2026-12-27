//! Strict ISO calendar date validation and accounting immutability/period-lock guards.

use crate::error::FinncaError;

use super::JournalStatus;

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

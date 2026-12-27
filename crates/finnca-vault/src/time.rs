//! Shared clock and civil-date helpers backed by `jiff`.

use finnca_core::FinncaError;
use jiff::civil::Date;
use jiff::{Span, Timestamp, ZonedDateTime};

/// Returns the current UTC instant formatted as an RFC 3339 timestamp.
pub(crate) fn utc_now_iso() -> String {
    Timestamp::now().to_string()
}

/// Returns the current local calendar date formatted as `YYYY-MM-DD`.
pub(crate) fn today_local_iso() -> String {
    ZonedDateTime::now().date().to_string()
}

/// Parses an ISO 8601 calendar date (`YYYY-MM-DD`).
pub(crate) fn parse_date(iso: &str) -> Result<Date, FinncaError> {
    iso.parse::<Date>()
        .map_err(|err| FinncaError::StorageError {
            message: format!("invalid ISO date '{iso}': {err}"),
        })
}

/// Builds a civil date from its components, mapping invalid dates to a storage error.
pub(crate) fn date_from_ymd(
    year: i16,
    month: i8,
    day: i8,
    context: &str,
) -> Result<Date, FinncaError> {
    Date::new(year, month, day).map_err(|_| FinncaError::StorageError {
        message: format!("{context}: invalid date {year:04}-{month:02}-{day:02}"),
    })
}

/// Returns the last calendar day of the given year and month.
pub(crate) fn last_day_of_month(year: i16, month: i8) -> Result<Date, FinncaError> {
    date_from_ymd(year, month, 1, "invalid year/month").map(Date::last_of_month)
}

/// Returns the number of whole calendar days from `from` to `to`.
pub(crate) fn days_between(from: Date, to: Date) -> i64 {
    to.duration_since(from).as_hours() / 24
}

/// Adds a calendar month span, clamping the day to the target month's end.
pub(crate) fn checked_add_months(date: Date, months: i64) -> Option<Date> {
    date.checked_add(Span::new().months(months)).ok()
}

/// Subtracts a calendar month span, clamping the day to the target month's end.
pub(crate) fn checked_sub_months(date: Date, months: i64) -> Option<Date> {
    date.checked_sub(Span::new().months(months)).ok()
}

/// Adds a day span.
pub(crate) fn checked_add_days(date: Date, days: i64) -> Option<Date> {
    date.checked_add(Span::new().days(days)).ok()
}

/// Subtracts a day span.
pub(crate) fn checked_sub_days(date: Date, days: i64) -> Option<Date> {
    date.checked_sub(Span::new().days(days)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(iso: &str) -> Date {
        parse_date(iso).expect("valid ISO date")
    }

    #[test]
    fn month_arithmetic_clamps_to_last_day_and_handles_leap_years() {
        assert_eq!(
            checked_add_months(date("2024-01-31"), 1),
            Some(date("2024-02-29"))
        );
        assert_eq!(
            checked_add_months(date("2023-01-31"), 1),
            Some(date("2023-02-28"))
        );
        assert_eq!(
            checked_sub_months(date("2024-03-31"), 1),
            Some(date("2024-02-29"))
        );
        assert_eq!(last_day_of_month(2024, 2).ok(), Some(date("2024-02-29")));
        assert_eq!(last_day_of_month(2023, 2).ok(), Some(date("2023-02-28")));
    }

    #[test]
    fn day_arithmetic_and_differences_match_calendar_days() {
        assert_eq!(
            checked_add_days(date("2024-02-28"), 1),
            Some(date("2024-02-29"))
        );
        assert_eq!(
            checked_sub_days(date("2024-03-01"), 1),
            Some(date("2024-02-29"))
        );
        assert_eq!(days_between(date("2024-01-01"), date("2024-03-01")), 60);
        assert_eq!(days_between(date("2024-03-01"), date("2024-01-01")), -60);
    }

    #[test]
    fn clock_helpers_emit_valid_iso_formats() {
        let today = today_local_iso();
        assert_eq!(today.len(), 10);
        assert!(parse_date(&today).is_ok());
        assert!(utc_now_iso().parse::<jiff::Timestamp>().is_ok());
    }
}

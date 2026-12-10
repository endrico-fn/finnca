//! Pure financial report helpers, fiscal calendar math, and FX graph conversion resolver.

use std::cmp::Ordering;
use std::collections::BTreeSet;

use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};

use crate::accounting::validate_iso_date;
use crate::currency::{MAX_CUSTOM_EXPONENT, parse_decimal_to_minor};
use crate::error::FinncaError;

/// Observed exchange rate snapshot fed into the pure FX graph conversion resolver.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FxRatePoint {
    /// Source currency code (`from_currency`).
    pub from_currency: String,
    /// Target currency code (`to_currency`).
    pub to_currency: String,
    /// Positive decimal rate string (`1 from_currency = rate to_currency`).
    pub rate_decimal: String,
    /// ISO observation date (`YYYY-MM-DD`).
    pub observed_at: String,
}

#[derive(Debug, Clone, Copy)]
enum RateHop {
    Direct(Decimal),
    Inverse(Decimal),
}

impl RateHop {
    const fn is_direct(self) -> bool {
        matches!(self, Self::Direct(_))
    }
}

struct ParsedRate<'a> {
    from: String,
    to: String,
    rate: Decimal,
    observed_at: &'a str,
}

/// Converts `amount_minor` from `from_ccy` (`from_exp`) to `to_ccy` (`to_exp`) as of `as_of_date`.
///
/// Resolution priority:
/// 1. Same currency returns `Some(amount_minor)` (when `from_exp == to_exp`).
/// 2. Historical rates with `observed_at <= as_of_date`:
///    - Best direct `(from -> to)` or exact inverse `(to -> from)` using `from_major / rate`,
///      selecting the most recent `observed_at` and preferring direct over inverse on ties.
///    - Otherwise 1-hop triangulation through `pivot_ccy`, then through any other intermediate
///      currency present in `rates`, multiplying before dividing to avoid premature truncation.
/// 3. Fallback to the latest available rate in `rates` using the same direct/inverse and 1-hop
///    precedence if no rate exists on or before `as_of_date`.
///
/// Returns `None` if exponents exceed `8`, currencies are empty/mismatched, no reachable FX path
/// exists, or conversion overflows `i64` minor units.
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn resolve_fx_conversion(
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    to_ccy: &str,
    to_exp: u8,
    as_of_date: &str,
    rates: &[FxRatePoint],
    pivot_ccy: &str,
) -> Option<i64> {
    if from_exp > MAX_CUSTOM_EXPONENT || to_exp > MAX_CUSTOM_EXPONENT {
        return None;
    }

    let from = from_ccy.trim().to_ascii_uppercase();
    let to = to_ccy.trim().to_ascii_uppercase();
    if from.is_empty() || to.is_empty() {
        return None;
    }

    if from == to {
        return (from_exp == to_exp).then_some(amount_minor);
    }

    let (first, second) = resolve_fx_hops(&from, &to, as_of_date, rates, pivot_ccy)?;
    let from_major = Decimal::new(amount_minor, u32::from(from_exp));
    let converted_major = apply_path_to_decimal(from_major, first, second)?;
    let rounded = converted_major
        .round_dp_with_strategy(u32::from(to_exp), RoundingStrategy::MidpointAwayFromZero);
    parse_decimal_to_minor(&rounded.to_string(), to_exp).ok()
}

/// Resolves the effective `Decimal` rate (`1 from_ccy = rate to_ccy`) as of `as_of_date`.
#[must_use]
pub fn resolve_fx_rate_decimal(
    from_ccy: &str,
    to_ccy: &str,
    as_of_date: &str,
    rates: &[FxRatePoint],
    pivot_ccy: &str,
) -> Option<Decimal> {
    let from = from_ccy.trim().to_ascii_uppercase();
    let to = to_ccy.trim().to_ascii_uppercase();
    if from.is_empty() || to.is_empty() {
        return None;
    }
    if from == to {
        return Some(Decimal::ONE);
    }

    let (first, second) = resolve_fx_hops(&from, &to, as_of_date, rates, pivot_ccy)?;
    apply_path_to_decimal(Decimal::ONE, first, second).map(|d| d.normalize())
}

/// Computes the inclusive `YYYY-MM-01` start date of the fiscal year containing `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `as_of_date` is not a valid `YYYY-MM-DD` date,
/// `fiscal_year_start_month` is outside `1..=12`, or the fiscal year would precede year `0000`.
pub fn fiscal_year_start_date(
    as_of_date: &str,
    fiscal_year_start_month: u8,
) -> Result<String, FinncaError> {
    let trimmed = as_of_date.trim();
    validate_iso_date(trimmed)?;
    if !(1..=12).contains(&fiscal_year_start_month) {
        return Err(FinncaError::StorageError {
            message: format!(
                "fiscal_year_start_month must be between 1 and 12, got {fiscal_year_start_month}"
            ),
        });
    }

    let year: u32 = trimmed[0..4]
        .parse()
        .map_err(|err| FinncaError::StorageError {
            message: format!("invalid year in date '{trimmed}': {err}"),
        })?;
    let month: u8 = trimmed[5..7]
        .parse()
        .map_err(|err| FinncaError::StorageError {
            message: format!("invalid month in date '{trimmed}': {err}"),
        })?;

    let fy_year = if month >= fiscal_year_start_month {
        year
    } else {
        year.checked_sub(1)
            .ok_or_else(|| FinncaError::StorageError {
                message: format!("fiscal year underflow for date '{trimmed}'"),
            })?
    };

    Ok(format!("{fy_year:04}-{fiscal_year_start_month:02}-01"))
}

/// Formats an exact percentage change between `current_minor` and `previous_minor` to 1 decimal place.
///
/// Returns `None` when `previous_minor == 0`, or strings like `"+12.4"`, `"-5.0"`, or `"0.0"`.
#[must_use]
pub fn compute_delta_pct(current_minor: i64, previous_minor: i64) -> Option<String> {
    if previous_minor == 0 {
        return None;
    }

    let diff = i128::from(current_minor) - i128::from(previous_minor);
    let prev_abs = i128::from(previous_minor).unsigned_abs();
    let num = Decimal::from(diff).checked_mul(Decimal::from(100))?;
    let den = Decimal::from(prev_abs);
    let mut rounded = num
        .checked_div(den)?
        .round_dp_with_strategy(1, RoundingStrategy::MidpointAwayFromZero);
    rounded.rescale(1);

    if rounded.is_zero() {
        Some("0.0".to_string())
    } else if rounded.is_sign_positive() {
        Some(format!("+{rounded}"))
    } else {
        Some(rounded.to_string())
    }
}

/// Computes exact savings rate `(inflow - outflow) / inflow * 100` rounded to 1 decimal place.
///
/// Returns `None` when `inflow_minor <= 0`.
#[must_use]
pub fn compute_savings_rate_pct(inflow_minor: i64, outflow_minor: i64) -> Option<String> {
    if inflow_minor <= 0 {
        return None;
    }

    let saved = i128::from(inflow_minor) - i128::from(outflow_minor);
    let num = Decimal::from(saved).checked_mul(Decimal::from(100))?;
    let den = Decimal::from(inflow_minor);
    let mut rounded = num
        .checked_div(den)?
        .round_dp_with_strategy(1, RoundingStrategy::MidpointAwayFromZero);
    rounded.rescale(1);

    if rounded.is_zero() {
        Some("0.0".to_string())
    } else {
        Some(rounded.to_string())
    }
}

/// Truncates a colon-delimited account `path` to at most `max_depth` segments.
#[must_use]
pub fn path_group_prefix(path: &str, max_depth: usize) -> String {
    if max_depth == 0 {
        return String::new();
    }
    path.split(':')
        .take(max_depth)
        .collect::<Vec<_>>()
        .join(":")
}

fn resolve_fx_hops(
    from: &str,
    to: &str,
    as_of_date: &str,
    rates: &[FxRatePoint],
    pivot_ccy: &str,
) -> Option<(RateHop, Option<RateHop>)> {
    let as_of = as_of_date.trim();
    if validate_iso_date(as_of).is_err() {
        return None;
    }

    let parsed = parse_valid_rates(rates);
    if parsed.is_empty() {
        return None;
    }

    let pivot = pivot_ccy.trim().to_ascii_uppercase();
    find_conversion_path(from, to, &parsed, &pivot, Some(as_of))
        .or_else(|| find_conversion_path(from, to, &parsed, &pivot, None))
}

fn parse_valid_rates(rates: &[FxRatePoint]) -> Vec<ParsedRate<'_>> {
    let mut out = Vec::with_capacity(rates.len());
    for point in rates {
        let from = point.from_currency.trim().to_ascii_uppercase();
        let to = point.to_currency.trim().to_ascii_uppercase();
        if from.is_empty() || to.is_empty() || from == to {
            continue;
        }
        let observed = point.observed_at.trim();
        if validate_iso_date(observed).is_err() {
            continue;
        }
        let raw_rate = point.rate_decimal.trim();
        if raw_rate.is_empty() || raw_rate.contains('_') {
            continue;
        }
        let Ok(rate) = Decimal::from_str_exact(raw_rate) else {
            continue;
        };
        if rate <= Decimal::ZERO {
            continue;
        }
        out.push(ParsedRate {
            from,
            to,
            rate,
            observed_at: observed,
        });
    }
    out
}

fn find_best_hop<'a>(
    from: &str,
    to: &str,
    parsed: &[ParsedRate<'a>],
    max_date: Option<&str>,
) -> Option<(RateHop, &'a str)> {
    let mut best: Option<(RateHop, &'a str)> = None;
    for candidate in parsed {
        if let Some(cutoff) = max_date
            && candidate.observed_at > cutoff
        {
            continue;
        }
        let hop = if candidate.from == from && candidate.to == to {
            RateHop::Direct(candidate.rate)
        } else if candidate.from == to && candidate.to == from {
            RateHop::Inverse(candidate.rate)
        } else {
            continue;
        };

        let replace = match best {
            None => true,
            Some((best_hop, best_date)) => match candidate.observed_at.cmp(best_date) {
                Ordering::Greater => true,
                Ordering::Equal => hop.is_direct() && !best_hop.is_direct(),
                Ordering::Less => false,
            },
        };
        if replace {
            best = Some((hop, candidate.observed_at));
        }
    }
    best
}

fn find_conversion_path(
    from: &str,
    to: &str,
    parsed: &[ParsedRate<'_>],
    pivot: &str,
    max_date: Option<&str>,
) -> Option<(RateHop, Option<RateHop>)> {
    if let Some((hop, _)) = find_best_hop(from, to, parsed, max_date) {
        return Some((hop, None));
    }

    if !pivot.is_empty()
        && pivot != from
        && pivot != to
        && let (Some((h1, _)), Some((h2, _))) = (
            find_best_hop(from, pivot, parsed, max_date),
            find_best_hop(pivot, to, parsed, max_date),
        )
    {
        return Some((h1, Some(h2)));
    }

    let mut intermediates = BTreeSet::new();
    for rate in parsed {
        if let Some(cutoff) = max_date
            && rate.observed_at > cutoff
        {
            continue;
        }
        if rate.from != from && rate.from != to && rate.from != pivot {
            intermediates.insert(rate.from.as_str());
        }
        if rate.to != from && rate.to != to && rate.to != pivot {
            intermediates.insert(rate.to.as_str());
        }
    }

    let mut best_triangulation: Option<((&str, &str), RateHop, RateHop)> = None;
    for mid in intermediates {
        let (Some((h1, d1)), Some((h2, d2))) = (
            find_best_hop(from, mid, parsed, max_date),
            find_best_hop(mid, to, parsed, max_date),
        ) else {
            continue;
        };
        let freshness = if d1 <= d2 { (d1, d2) } else { (d2, d1) };
        let replace = match best_triangulation {
            None => true,
            Some((best_freshness, _, _)) => freshness > best_freshness,
        };
        if replace {
            best_triangulation = Some((freshness, h1, h2));
        }
    }

    best_triangulation.map(|(_, h1, h2)| (h1, Some(h2)))
}

fn apply_path_to_decimal(
    from_major: Decimal,
    first: RateHop,
    second: Option<RateHop>,
) -> Option<Decimal> {
    match (first, second) {
        (RateHop::Direct(r), None) => from_major.checked_mul(r),
        (RateHop::Inverse(r), None) => from_major.checked_div(r),
        (RateHop::Direct(r1), Some(RateHop::Direct(r2))) => from_major
            .checked_mul(r1)
            .and_then(|v| v.checked_mul(r2))
            .or_else(|| r1.checked_mul(r2).and_then(|r| from_major.checked_mul(r))),
        (RateHop::Direct(r1), Some(RateHop::Inverse(r2))) => from_major
            .checked_mul(r1)
            .and_then(|v| v.checked_div(r2))
            .or_else(|| from_major.checked_div(r2).and_then(|v| v.checked_mul(r1))),
        (RateHop::Inverse(r1), Some(RateHop::Direct(r2))) => from_major
            .checked_mul(r2)
            .and_then(|v| v.checked_div(r1))
            .or_else(|| from_major.checked_div(r1).and_then(|v| v.checked_mul(r2))),
        (RateHop::Inverse(r1), Some(RateHop::Inverse(r2))) => r1
            .checked_mul(r2)
            .and_then(|den| from_major.checked_div(den))
            .or_else(|| from_major.checked_div(r1).and_then(|v| v.checked_div(r2))),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        FxRatePoint, compute_delta_pct, compute_savings_rate_pct, fiscal_year_start_date,
        path_group_prefix, resolve_fx_conversion, resolve_fx_rate_decimal,
    };

    fn assert_specta_type<T: specta::Type>() {}

    fn rate(from: &str, to: &str, val: &str, observed_at: &str) -> FxRatePoint {
        FxRatePoint {
            from_currency: from.to_string(),
            to_currency: to.to_string(),
            rate_decimal: val.to_string(),
            observed_at: observed_at.to_string(),
        }
    }

    #[test]
    fn fx_resolver_handles_direct_exact_inverse_triangulation_and_dates() {
        assert_specta_type::<FxRatePoint>();

        let rates = vec![
            rate("USD", "IDR", "15000", "2026-01-10"),
            rate("USD", "IDR", "16000", "2026-03-01"),
            rate("EUR", "USD", "1.10", "2026-02-01"),
            rate("USD", "SGD", "1.35", "2026-02-15"),
            // Invalid rates must be ignored without panicking or failing valid paths.
            rate("GBP", "USD", "-1.2", "2026-02-01"),
            rate("JPY", "USD", "0", "2026-02-01"),
            rate("CAD", "USD", "1_000", "2026-02-01"),
        ];

        // Same currency
        assert_eq!(
            resolve_fx_conversion(12_345, "usd", 2, "USD", 2, "2026-02-01", &rates, "USD"),
            Some(12_345)
        );
        assert_eq!(
            resolve_fx_conversion(12_345, "USD", 2, "USD", 0, "2026-02-01", &rates, "USD"),
            None
        );

        // Historical direct rate <= as_of_date (uses 15000 on 2026-02-15, not future 16000)
        assert_eq!(
            resolve_fx_conversion(10_000, "USD", 2, "IDR", 0, "2026-02-15", &rates, "IDR"),
            Some(1_500_000)
        );
        // Latest rate on 2026-03-01
        assert_eq!(
            resolve_fx_conversion(10_000, "USD", 2, "IDR", 0, "2026-03-15", &rates, "IDR"),
            Some(1_600_000)
        );

        // Exact inverse without premature 1/rate truncation: 170000 IDR / 17000 == 10.00 USD exact
        let exact_inv_rates = vec![rate("USD", "IDR", "17000", "2026-02-01")];
        assert_eq!(
            resolve_fx_conversion(
                170_000,
                "IDR",
                0,
                "USD",
                2,
                "2026-02-10",
                &exact_inv_rates,
                "USD"
            ),
            Some(1_000)
        );

        // 1-hop triangulation through pivot_ccy (EUR -> USD -> IDR on 2026-02-15: 100 EUR * 1.10 * 15000 = 1,650,000 IDR)
        assert_eq!(
            resolve_fx_conversion(10_000, "EUR", 2, "IDR", 0, "2026-02-15", &rates, "USD"),
            Some(1_650_000)
        );

        // 1-hop inverse + direct via intermediate USD (IDR -> USD -> SGD): 150,000 IDR / 15000 * 1.35 = 13.50 SGD
        assert_eq!(
            resolve_fx_conversion(150_000, "IDR", 0, "SGD", 2, "2026-02-20", &rates, "USD"),
            Some(1_350)
        );

        // Fallback to latest rate when all observed_at > as_of_date
        assert_eq!(
            resolve_fx_conversion(10_000, "USD", 2, "IDR", 0, "2025-12-01", &rates, "USD"),
            Some(1_600_000)
        );

        // Missing / invalid rate returns None even when amount is zero
        assert_eq!(
            resolve_fx_conversion(0, "GBP", 2, "USD", 2, "2026-02-15", &rates, "USD"),
            None
        );
        assert_eq!(
            resolve_fx_conversion(5_000, "AUD", 2, "USD", 2, "2026-02-15", &rates, "USD"),
            None
        );

        // Decimal rate helper
        assert_eq!(
            resolve_fx_rate_decimal("USD", "USD", "2026-02-15", &rates, "USD"),
            Some(rust_decimal::Decimal::ONE)
        );
        assert!(resolve_fx_rate_decimal("EUR", "IDR", "2026-02-15", &rates, "USD").is_some());
    }

    #[test]
    fn fiscal_year_start_date_handles_calendar_and_midyear_starts() {
        assert_eq!(
            fiscal_year_start_date("2026-03-15", 1).as_deref(),
            Ok("2026-01-01")
        );
        assert_eq!(
            fiscal_year_start_date("2026-03-15", 7).as_deref(),
            Ok("2025-07-01")
        );
        assert_eq!(
            fiscal_year_start_date("2026-07-01", 7).as_deref(),
            Ok("2026-07-01")
        );
        assert_eq!(
            fiscal_year_start_date("2026-08-20", 7).as_deref(),
            Ok("2026-07-01")
        );
        assert!(fiscal_year_start_date("2026-02-30", 1).is_err());
        assert!(fiscal_year_start_date("2026-02-10", 0).is_err());
        assert!(fiscal_year_start_date("2026-02-10", 13).is_err());
    }

    #[test]
    fn delta_savings_rate_and_path_group_prefix_compute_exact_decimals() {
        assert_eq!(compute_delta_pct(1124, 1000).as_deref(), Some("+12.4"));
        assert_eq!(compute_delta_pct(950, 1000).as_deref(), Some("-5.0"));
        assert_eq!(compute_delta_pct(1000, 1000).as_deref(), Some("0.0"));
        assert_eq!(compute_delta_pct(10_001, 10_000).as_deref(), Some("0.0"));
        assert_eq!(compute_delta_pct(9_999, 10_000).as_deref(), Some("0.0"));
        assert_eq!(compute_delta_pct(50, -100).as_deref(), Some("+150.0"));
        assert_eq!(compute_delta_pct(500, 0), None);

        assert_eq!(compute_savings_rate_pct(1000, 750).as_deref(), Some("25.0"));
        assert_eq!(
            compute_savings_rate_pct(1000, 1100).as_deref(),
            Some("-10.0")
        );
        assert_eq!(compute_savings_rate_pct(1000, 1000).as_deref(), Some("0.0"));
        assert_eq!(compute_savings_rate_pct(0, 100), None);
        assert_eq!(compute_savings_rate_pct(-500, 100), None);

        assert_eq!(
            path_group_prefix("Expenses:Business:Cloud:AWS", 2),
            "Expenses:Business"
        );
        assert_eq!(path_group_prefix("Expenses:Food", 2), "Expenses:Food");
        assert_eq!(path_group_prefix("Expenses:Food", 4), "Expenses:Food");
        assert_eq!(path_group_prefix("Expenses:Food", 1), "Expenses");
        assert_eq!(path_group_prefix("Expenses:Food", 0), "");
    }
}

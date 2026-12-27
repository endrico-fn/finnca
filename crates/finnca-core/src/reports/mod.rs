//! Pure financial report helpers, fiscal calendar math, and FX graph conversion resolver.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};

use crate::accounting::{FxRateType, validate_iso_date};
use crate::currency::MAX_CUSTOM_EXPONENT;
use crate::error::FinncaError;

/// Observed exchange rate snapshot fed into the pure FX graph conversion resolver.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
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
    /// Recorded rate classification (`Closing`, `Average`, `Spot`, `Executed`) for statement selection.
    #[serde(default)]
    pub rate_type: Option<FxRateType>,
}

/// Rate classification preference when multiple FX observations exist on the same date.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FxRatePreference {
    /// Prefer market spot rates (live account valuations & transaction-date fallback).
    #[default]
    Spot,
    /// Prefer period-end closing rates (Balance Sheet & net-worth snapshots).
    Closing,
    /// Prefer period-average rates (Income Statement & Cash Flow flow items).
    Average,
}

#[derive(Debug, Clone, Copy)]
struct TwoHopCandidate<'a> {
    freshness: (&'a str, &'a str),
    score: u8,
    is_pivot: bool,
    h1: RateHop,
    h2: RateHop,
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

#[derive(Debug, Clone)]
struct IndexedRate {
    forward: bool,
    rate: Decimal,
    observed_at: String,
    rate_type: Option<FxRateType>,
}

/// Pre-indexed FX conversion graph avoiding repeated O(N) parsing across statement postings.
#[derive(Debug, Clone, Default)]
pub struct FxGraph {
    pairs: BTreeMap<(String, String), Vec<IndexedRate>>,
    currencies: BTreeSet<String>,
}

impl FxGraph {
    /// Compiles and sorts all valid positive FX observations once for repeated historical queries.
    #[must_use]
    pub fn new(rates: &[FxRatePoint]) -> Self {
        let mut pairs: BTreeMap<(String, String), Vec<IndexedRate>> = BTreeMap::new();
        let mut currencies = BTreeSet::new();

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

            currencies.insert(from.clone());
            currencies.insert(to.clone());
            let (key, forward) = if from < to {
                ((from, to), true)
            } else {
                ((to, from), false)
            };
            pairs.entry(key).or_default().push(IndexedRate {
                forward,
                rate,
                observed_at: observed.to_string(),
                rate_type: point.rate_type,
            });
        }

        for list in pairs.values_mut() {
            list.sort_by(|a, b| a.observed_at.cmp(&b.observed_at));
        }

        Self { pairs, currencies }
    }

    /// Converts `amount_minor` using strict historical `observed_at <= as_of_date` resolution
    /// and the specified [`FxRatePreference`].
    #[must_use]
    #[allow(clippy::too_many_arguments)]
    pub fn resolve_conversion(
        &self,
        amount_minor: i64,
        from_ccy: &str,
        from_exp: u8,
        to_ccy: &str,
        to_exp: u8,
        as_of_date: &str,
        pivot_ccy: &str,
        pref: FxRatePreference,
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

        let hops = self.resolve_hops(&from, &to, as_of_date, pivot_ccy, pref)?;
        let from_major = Decimal::new(amount_minor, u32::from(from_exp));
        let converted_major = apply_hops_to_decimal(from_major, &hops)?;
        let rounded = converted_major
            .round_dp_with_strategy(u32::from(to_exp), RoundingStrategy::MidpointAwayFromZero);
        decimal_to_minor_direct(rounded, to_exp)
    }

    /// Resolves the effective `Decimal` rate (`1 from_ccy = rate to_ccy`) strictly on or before `as_of_date`.
    #[must_use]
    pub fn resolve_rate_decimal(
        &self,
        from_ccy: &str,
        to_ccy: &str,
        as_of_date: &str,
        pivot_ccy: &str,
        pref: FxRatePreference,
    ) -> Option<Decimal> {
        let from = from_ccy.trim().to_ascii_uppercase();
        let to = to_ccy.trim().to_ascii_uppercase();
        if from.is_empty() || to.is_empty() {
            return None;
        }
        if from == to {
            return Some(Decimal::ONE);
        }
        let hops = self.resolve_hops(&from, &to, as_of_date, pivot_ccy, pref)?;
        apply_hops_to_decimal(Decimal::ONE, &hops).map(|d| d.normalize())
    }

    fn resolve_hops(
        &self,
        from: &str,
        to: &str,
        as_of_date: &str,
        pivot_ccy: &str,
        pref: FxRatePreference,
    ) -> Option<Vec<RateHop>> {
        let as_of = as_of_date.trim();
        if validate_iso_date(as_of).is_err() || self.pairs.is_empty() {
            return None;
        }
        let pivot = pivot_ccy.trim().to_ascii_uppercase();
        self.find_conversion_path(from, to, &pivot, as_of, pref, false)
            .or_else(|| self.find_conversion_path(from, to, &pivot, as_of, pref, true))
    }

    fn find_best_hop<'a>(
        &'a self,
        from: &str,
        to: &str,
        cutoff: &str,
        pref: FxRatePreference,
        allow_executed: bool,
    ) -> Option<(RateHop, &'a str, u8)> {
        if from == to {
            return None;
        }
        let ask_forward = from < to;
        let key = if ask_forward {
            (from.to_string(), to.to_string())
        } else {
            (to.to_string(), from.to_string())
        };
        let list = self.pairs.get(&key)?;
        let end = list.partition_point(|r| r.observed_at.as_str() <= cutoff);
        if end == 0 {
            return None;
        }

        let mut best: Option<(RateHop, &'a str, u8)> = None;
        for item in &list[..end] {
            if !allow_executed && item.rate_type == Some(FxRateType::Executed) {
                continue;
            }
            let hop = if item.forward == ask_forward {
                RateHop::Direct(item.rate)
            } else {
                RateHop::Inverse(item.rate)
            };
            let score = score_rate_type(item.rate_type, pref);
            let replace = match best {
                None => true,
                Some((best_hop, best_date, best_score)) => {
                    match item.observed_at.as_str().cmp(best_date) {
                        Ordering::Greater => true,
                        Ordering::Equal => match score.cmp(&best_score) {
                            Ordering::Greater => true,
                            Ordering::Equal => hop.is_direct() && !best_hop.is_direct(),
                            Ordering::Less => false,
                        },
                        Ordering::Less => false,
                    }
                }
            };
            if replace {
                best = Some((hop, item.observed_at.as_str(), score));
            }
        }
        best
    }

    fn find_conversion_path(
        &self,
        from: &str,
        to: &str,
        pivot: &str,
        cutoff: &str,
        pref: FxRatePreference,
        allow_executed: bool,
    ) -> Option<Vec<RateHop>> {
        if let Some((hop, _, _)) = self.find_best_hop(from, to, cutoff, pref, allow_executed) {
            return Some(vec![hop]);
        }

        // Compare ALL 2-hop candidates (including pivot) by freshness first, then score,
        // breaking ties in favor of the base pivot currency so stale pivot quotes cannot
        // override fresher triangulation paths.
        let mut best_two_hop: Option<TwoHopCandidate<'_>> = None;
        for mid in &self.currencies {
            let mid_str = mid.as_str();
            if mid_str == from || mid_str == to {
                continue;
            }
            let (Some((h1, d1, s1)), Some((h2, d2, s2))) = (
                self.find_best_hop(from, mid_str, cutoff, pref, allow_executed),
                self.find_best_hop(mid_str, to, cutoff, pref, allow_executed),
            ) else {
                continue;
            };
            let freshness = if d1 <= d2 { (d1, d2) } else { (d2, d1) };
            let min_score = s1.min(s2);
            let is_pivot = !pivot.is_empty() && mid_str == pivot;
            let replace = match &best_two_hop {
                None => true,
                Some(best) => match freshness.cmp(&best.freshness) {
                    Ordering::Greater => true,
                    Ordering::Equal => match min_score.cmp(&best.score) {
                        Ordering::Greater => true,
                        Ordering::Equal => is_pivot && !best.is_pivot,
                        Ordering::Less => false,
                    },
                    Ordering::Less => false,
                },
            };
            if replace {
                best_two_hop = Some(TwoHopCandidate {
                    freshness,
                    score: min_score,
                    is_pivot,
                    h1,
                    h2,
                });
            }
        }
        if let Some(best) = best_two_hop {
            return Some(vec![best.h1, best.h2]);
        }

        // 3-hop fallback (e.g. A -> B -> C -> D) selecting the freshest valid chain.
        let mut best_three_hop: Option<(&str, u8, RateHop, RateHop, RateHop)> = None;
        for mid1 in &self.currencies {
            let m1 = mid1.as_str();
            if m1 == from || m1 == to {
                continue;
            }
            let Some((h1, d1, s1)) = self.find_best_hop(from, m1, cutoff, pref, allow_executed)
            else {
                continue;
            };
            for mid2 in &self.currencies {
                let m2 = mid2.as_str();
                if m2 == from || m2 == to || m2 == m1 {
                    continue;
                }
                let (Some((h2, d2, s2)), Some((h3, d3, s3))) = (
                    self.find_best_hop(m1, m2, cutoff, pref, allow_executed),
                    self.find_best_hop(m2, to, cutoff, pref, allow_executed),
                ) else {
                    continue;
                };
                let min_date = d1.min(d2).min(d3);
                let min_score = s1.min(s2).min(s3);
                let replace = match best_three_hop {
                    None => true,
                    Some((best_date, best_score, _, _, _)) => match min_date.cmp(best_date) {
                        Ordering::Greater => true,
                        Ordering::Equal => min_score > best_score,
                        Ordering::Less => false,
                    },
                };
                if replace {
                    best_three_hop = Some((min_date, min_score, h1, h2, h3));
                }
            }
        }

        best_three_hop.map(|(_, _, h1, h2, h3)| vec![h1, h2, h3])
    }
}

const fn score_rate_type(rate_type: Option<FxRateType>, pref: FxRatePreference) -> u8 {
    match (pref, rate_type) {
        (FxRatePreference::Closing, Some(FxRateType::Closing))
        | (FxRatePreference::Average, Some(FxRateType::Average))
        | (FxRatePreference::Spot, Some(FxRateType::Spot)) => 4,
        (FxRatePreference::Closing | FxRatePreference::Average, Some(FxRateType::Spot))
        | (FxRatePreference::Spot, Some(FxRateType::Closing)) => 3,
        (_, Some(FxRateType::Closing | FxRateType::Average)) => 2,
        (_, None) => 1,
        (_, Some(FxRateType::Executed)) => 0,
    }
}

/// Converts `amount_minor` from `from_ccy` (`from_exp`) to `to_ccy` (`to_exp`) strictly on or
/// before `as_of_date`, using [`FxRatePreference::Spot`] ordering.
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
    FxGraph::new(rates).resolve_conversion(
        amount_minor,
        from_ccy,
        from_exp,
        to_ccy,
        to_exp,
        as_of_date,
        pivot_ccy,
        FxRatePreference::Spot,
    )
}

/// Converts `amount_minor` strictly on or before `as_of_date` honoring statement [`FxRatePreference`].
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn resolve_fx_conversion_with_pref(
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    to_ccy: &str,
    to_exp: u8,
    as_of_date: &str,
    rates: &[FxRatePoint],
    pivot_ccy: &str,
    pref: FxRatePreference,
) -> Option<i64> {
    FxGraph::new(rates).resolve_conversion(
        amount_minor,
        from_ccy,
        from_exp,
        to_ccy,
        to_exp,
        as_of_date,
        pivot_ccy,
        pref,
    )
}

/// Resolves the effective `Decimal` rate (`1 from_ccy = rate to_ccy`) strictly on or before `as_of_date`.
#[must_use]
pub fn resolve_fx_rate_decimal(
    from_ccy: &str,
    to_ccy: &str,
    as_of_date: &str,
    rates: &[FxRatePoint],
    pivot_ccy: &str,
) -> Option<Decimal> {
    FxGraph::new(rates).resolve_rate_decimal(
        from_ccy,
        to_ccy,
        as_of_date,
        pivot_ccy,
        FxRatePreference::Spot,
    )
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

fn apply_hops_to_decimal(from_major: Decimal, hops: &[RateHop]) -> Option<Decimal> {
    match hops {
        [first] => apply_path_to_decimal(from_major, *first, None),
        [first, second] => apply_path_to_decimal(from_major, *first, Some(*second)),
        _ => {
            let mut acc = from_major;
            for hop in hops {
                acc = match *hop {
                    RateHop::Direct(rate) => acc.checked_mul(rate)?,
                    RateHop::Inverse(rate) => acc.checked_div(rate)?,
                };
            }
            Some(acc)
        }
    }
}

fn decimal_to_minor_direct(rounded: Decimal, exponent: u8) -> Option<i64> {
    let target_scale = u32::from(exponent);
    let current_scale = rounded.scale();
    if current_scale > target_scale {
        return None;
    }
    let scale_diff = target_scale - current_scale;
    let multiplier = 10_i128.checked_pow(scale_diff)?;
    let minor_i128 = rounded.mantissa().checked_mul(multiplier)?;
    i64::try_from(minor_i128).ok()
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
    use crate::accounting::FxRateType;

    use super::{
        FxGraph, FxRatePoint, FxRatePreference, compute_delta_pct, compute_savings_rate_pct,
        fiscal_year_start_date, path_group_prefix, resolve_fx_conversion, resolve_fx_rate_decimal,
    };

    #[cfg(feature = "specta")]
    fn assert_specta_type<T: specta::Type>() {}

    fn rate(from: &str, to: &str, val: &str, observed_at: &str) -> FxRatePoint {
        FxRatePoint {
            from_currency: from.to_string(),
            to_currency: to.to_string(),
            rate_decimal: val.to_string(),
            observed_at: observed_at.to_string(),
            rate_type: None,
        }
    }

    #[test]
    fn fx_resolver_handles_direct_exact_inverse_triangulation_and_dates() {
        #[cfg(feature = "specta")]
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

        // Strict historical boundary: rates observed after as_of_date must never leak backward
        assert_eq!(
            resolve_fx_conversion(10_000, "USD", 2, "IDR", 0, "2025-12-01", &rates, "USD"),
            None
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
    fn fx_graph_honors_rate_type_preferences() {
        let typed_rates = vec![
            FxRatePoint {
                rate_type: Some(FxRateType::Average),
                ..rate("USD", "IDR", "15500", "2026-04-01")
            },
            FxRatePoint {
                rate_type: Some(FxRateType::Closing),
                ..rate("USD", "IDR", "16200", "2026-04-01")
            },
            FxRatePoint {
                rate_type: Some(FxRateType::Executed),
                ..rate("USD", "IDR", "16900", "2026-04-05")
            },
        ];
        let graph = FxGraph::new(&typed_rates);
        assert_eq!(
            graph.resolve_conversion(
                100,
                "USD",
                2,
                "IDR",
                0,
                "2026-04-10",
                "USD",
                FxRatePreference::Closing
            ),
            Some(16_200)
        );
        assert_eq!(
            graph.resolve_conversion(
                100,
                "USD",
                2,
                "IDR",
                0,
                "2026-04-10",
                "USD",
                FxRatePreference::Average
            ),
            Some(15_500)
        );
    }

    #[test]
    fn fx_preference_uses_latest_rate_and_breaks_same_date_ties_by_type() {
        // A stale Average observation must never override fresher Spot data.
        let stale_average = vec![
            FxRatePoint {
                rate_type: Some(FxRateType::Average),
                ..rate("USD", "IDR", "15500", "2026-04-01")
            },
            FxRatePoint {
                rate_type: Some(FxRateType::Spot),
                ..rate("USD", "IDR", "15800", "2026-04-10")
            },
        ];
        let graph = FxGraph::new(&stale_average);
        let convert =
            |pref| graph.resolve_conversion(100, "USD", 2, "IDR", 0, "2026-04-30", "USD", pref);
        assert_eq!(convert(FxRatePreference::Average), Some(15_800));
        assert_eq!(convert(FxRatePreference::Spot), Some(15_800));

        // On the same observation date the requested rate type wins.
        let same_date = vec![
            FxRatePoint {
                rate_type: Some(FxRateType::Spot),
                ..rate("USD", "IDR", "15800", "2026-04-10")
            },
            FxRatePoint {
                rate_type: Some(FxRateType::Average),
                ..rate("USD", "IDR", "15700", "2026-04-10")
            },
        ];
        let same_date_graph = FxGraph::new(&same_date);
        assert_eq!(
            same_date_graph.resolve_conversion(
                100,
                "USD",
                2,
                "IDR",
                0,
                "2026-04-30",
                "USD",
                FxRatePreference::Average
            ),
            Some(15_700)
        );
        assert_eq!(
            same_date_graph.resolve_conversion(
                100,
                "USD",
                2,
                "IDR",
                0,
                "2026-04-30",
                "USD",
                FxRatePreference::Spot
            ),
            Some(15_800)
        );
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

    #[test]
    fn fx_graph_prefers_fresher_triangulation_over_stale_pivot_and_supports_3_hops() {
        let rates = vec![
            // Stale 2021 pivot path: EUR -> USD -> JPY
            rate("EUR", "USD", "1.20", "2021-01-01"),
            rate("USD", "JPY", "100", "2021-01-01"),
            // Fresh 2026 triangulation: EUR -> GBP -> JPY
            rate("EUR", "GBP", "0.85", "2026-04-01"),
            rate("GBP", "JPY", "200", "2026-04-01"),
            // 3-hop chain: AUD -> NZD -> SGD -> IDR
            rate("AUD", "NZD", "1.10", "2026-04-01"),
            rate("NZD", "SGD", "0.80", "2026-04-01"),
            rate("SGD", "IDR", "12000", "2026-04-01"),
        ];
        let graph = FxGraph::new(&rates);

        // Fresh 2026 EUR -> GBP -> JPY (0.85 * 200 = 170) beats stale 2021 USD pivot (120)
        assert_eq!(
            graph.resolve_conversion(
                100,
                "EUR",
                2,
                "JPY",
                0,
                "2026-04-10",
                "USD",
                FxRatePreference::Spot
            ),
            Some(170)
        );

        // 3-hop AUD -> NZD -> SGD -> IDR: 1.00 * 1.10 * 0.80 * 12000 = 10560
        assert_eq!(
            graph.resolve_conversion(
                100,
                "AUD",
                2,
                "IDR",
                0,
                "2026-04-10",
                "USD",
                FxRatePreference::Spot
            ),
            Some(10_560)
        );
    }
}

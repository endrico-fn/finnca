//! ISO-4217 currency catalog and exact integer minor-unit arithmetic.

use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::error::FinncaError;

/// Maximum supported decimal places for custom currencies (`0..=8`).
pub const MAX_CUSTOM_EXPONENT: u8 = 8;

/// Largest magnitude guaranteed lossless across IEEE-754 double / JSON IPC (`2^53 - 1`).
pub const MAX_SAFE_JS_MINOR: i64 = (1_i64 << 53) - 1;

/// Definition of a standard ISO-4217 or user-defined currency.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CurrencyDef {
    /// Three-letter or custom currency code (e.g. `USD`, `IDR`).
    pub code: String,
    /// English display name of the currency.
    pub name: String,
    /// Display symbol (e.g. `$`, `Rp`).
    pub symbol: String,
    /// Number of decimal places for minor units (`0..=8`).
    pub exponent: u8,
    /// Whether this currency was created by the user rather than ISO-4217.
    pub is_custom: bool,
}

const ISO4217_ENTRIES: &[(&str, &str, &str, u8)] = &[
    ("IDR", "Indonesian Rupiah", "Rp", 0),
    ("USD", "US Dollar", "$", 2),
    ("EUR", "Euro", "€", 2),
    ("GBP", "Pound Sterling", "£", 2),
    ("JPY", "Japanese Yen", "¥", 0),
    ("SGD", "Singapore Dollar", "S$", 2),
    ("MYR", "Malaysian Ringgit", "RM", 2),
    ("AUD", "Australian Dollar", "A$", 2),
    ("CAD", "Canadian Dollar", "C$", 2),
    ("CHF", "Swiss Franc", "CHF", 2),
    ("CNY", "Chinese Yuan", "¥", 2),
    ("HKD", "Hong Kong Dollar", "HK$", 2),
    ("KRW", "South Korean Won", "₩", 0),
    ("THB", "Thai Baht", "฿", 2),
    ("VND", "Vietnamese Dong", "₫", 0),
    ("PHP", "Philippine Peso", "₱", 2),
    ("INR", "Indian Rupee", "₹", 2),
    ("AED", "UAE Dirham", "AED", 2),
    ("SAR", "Saudi Riyal", "SAR", 2),
    ("KWD", "Kuwaiti Dinar", "KWD", 3),
    ("BHD", "Bahraini Dinar", "BHD", 3),
    ("OMR", "Omani Rial", "OMR", 3),
    ("NZD", "New Zealand Dollar", "NZ$", 2),
    ("SEK", "Swedish Krona", "kr", 2),
    ("NOK", "Norwegian Krone", "kr", 2),
    ("DKK", "Danish Krone", "kr", 2),
    ("PLN", "Polish Zloty", "zł", 2),
    ("CZK", "Czech Koruna", "Kč", 2),
    ("BRL", "Brazilian Real", "R$", 2),
    ("MXN", "Mexican Peso", "MX$", 2),
    ("ZAR", "South African Rand", "R", 2),
    ("TRY", "Turkish Lira", "₺", 2),
    ("TWD", "New Taiwan Dollar", "NT$", 2),
    ("ILS", "Israeli New Shekel", "₪", 2),
    ("CLP", "Chilean Peso", "CLP$", 0),
    ("COP", "Colombian Peso", "COP$", 2),
    ("PEN", "Peruvian Sol", "S/", 2),
    ("ARS", "Argentine Peso", "ARS$", 2),
    ("HUF", "Hungarian Forint", "Ft", 2),
    ("RON", "Romanian Leu", "lei", 2),
    ("ISK", "Icelandic Króna", "kr", 0),
    ("QAR", "Qatari Riyal", "QAR", 2),
    ("JOD", "Jordanian Dinar", "JOD", 3),
    ("TND", "Tunisian Dinar", "TND", 3),
    ("EGP", "Egyptian Pound", "E£", 2),
    ("NGN", "Nigerian Naira", "₦", 2),
    ("KES", "Kenyan Shilling", "KSh", 2),
    ("PKR", "Pakistani Rupee", "Rs", 2),
    ("BDT", "Bangladeshi Taka", "৳", 2),
    ("LKR", "Sri Lankan Rupee", "Rs", 2),
    ("BND", "Brunei Dollar", "B$", 2),
    ("KHR", "Cambodian Riel", "៛", 2),
    ("RUB", "Russian Ruble", "₽", 2),
    ("UAH", "Ukrainian Hryvnia", "₴", 2),
    ("MAD", "Moroccan Dirham", "MAD", 2),
    ("PYG", "Paraguayan Guarani", "₲", 0),
    ("UYU", "Uruguayan Peso", "$U", 2),
];

fn entry_to_currency_def(entry: &(&str, &str, &str, u8)) -> CurrencyDef {
    CurrencyDef {
        code: entry.0.to_string(),
        name: entry.1.to_string(),
        symbol: entry.2.to_string(),
        exponent: entry.3,
        is_custom: false,
    }
}

/// Returns the built-in ISO-4217 reference catalog.
#[must_use]
pub fn iso4217_catalog() -> Vec<CurrencyDef> {
    ISO4217_ENTRIES.iter().map(entry_to_currency_def).collect()
}

/// Looks up a standard ISO-4217 currency by code (case-insensitive).
#[must_use]
pub fn find_iso4217(code: &str) -> Option<CurrencyDef> {
    let normalized = code.trim().to_ascii_uppercase();
    ISO4217_ENTRIES
        .iter()
        .find(|entry| entry.0 == normalized)
        .map(entry_to_currency_def)
}

/// Validates that a custom currency exponent is within `0..=8`.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`] if `exponent` exceeds `8`.
pub fn validate_custom_exponent(exponent: u8) -> Result<(), FinncaError> {
    if exponent > MAX_CUSTOM_EXPONENT {
        return Err(FinncaError::InvalidAmount {
            input: exponent.to_string(),
            reason: format!("currency exponent must be between 0 and {MAX_CUSTOM_EXPONENT}"),
        });
    }
    Ok(())
}

/// Validates that `amount_minor` stays within lossless IEEE-754 / JSON IPC precision (`|n| <= 2^53 - 1`).
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`] if `amount_minor` exceeds safe JavaScript integer bounds.
pub fn validate_safe_js_minor(amount_minor: i64, label: &str) -> Result<i64, FinncaError> {
    if amount_minor
        .checked_abs()
        .is_none_or(|mag| mag > MAX_SAFE_JS_MINOR)
    {
        return Err(FinncaError::InvalidAmount {
            input: label.to_string(),
            reason: format!(
                "amount exceeds maximum safe precision bound ({MAX_SAFE_JS_MINOR} minor units)"
            ),
        });
    }
    Ok(amount_minor)
}

/// Parses a decimal string into signed `i64` minor units for the given currency exponent.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`] if the string is malformed, has excess decimal
/// precision beyond `exponent`, overflows `i64`, or if `exponent > 8`.
pub fn parse_decimal_to_minor(input: &str, exponent: u8) -> Result<i64, FinncaError> {
    validate_custom_exponent(exponent)?;

    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::InvalidAmount {
            input: input.to_string(),
            reason: "amount cannot be empty".to_string(),
        });
    }
    if trimmed.contains('_') {
        return Err(FinncaError::InvalidAmount {
            input: input.to_string(),
            reason: "amount cannot contain underscores".to_string(),
        });
    }

    let parsed = Decimal::from_str_exact(trimmed).map_err(|err| FinncaError::InvalidAmount {
        input: input.to_string(),
        reason: err.to_string(),
    })?;

    let normalized = parsed.normalize();
    let max_scale = u32::from(exponent);
    if normalized.scale() > max_scale {
        return Err(FinncaError::InvalidAmount {
            input: input.to_string(),
            reason: format!(
                "decimal precision {} exceeds currency exponent {}",
                normalized.scale(),
                exponent
            ),
        });
    }

    let scale_delta = max_scale - normalized.scale();
    let factor = 10_i128.pow(scale_delta);
    let minor_i128 =
        normalized
            .mantissa()
            .checked_mul(factor)
            .ok_or_else(|| FinncaError::InvalidAmount {
                input: input.to_string(),
                reason: "amount overflows 64-bit minor units".to_string(),
            })?;

    i64::try_from(minor_i128).map_err(|_| FinncaError::InvalidAmount {
        input: input.to_string(),
        reason: "amount overflows 64-bit minor units".to_string(),
    })
}

/// Formats signed `i64` minor units as an exact decimal string without floating-point math.
#[must_use]
pub fn format_minor_to_decimal(amount_minor: i64, exponent: u8) -> String {
    if exponent == 0 {
        return amount_minor.to_string();
    }

    let prefix = if amount_minor < 0 { "-" } else { "" };
    let digits = i128::from(amount_minor).unsigned_abs().to_string();
    let exp = usize::from(exponent);

    if digits.len() <= exp {
        let padding = "0".repeat(exp - digits.len());
        format!("{prefix}0.{padding}{digits}")
    } else {
        let split_at = digits.len() - exp;
        let (whole, frac) = digits.split_at(split_at);
        format!("{prefix}{whole}.{frac}")
    }
}

/// Distributes `total_minor` across `weights` using largest-remainder integer allocation.
///
/// Preserves the exact total sum and distributes remainders symmetrically for negative totals.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAmount`] if `weights` is empty or the sum of weights is zero.
pub fn allocate_minor(total_minor: i64, weights: &[u64]) -> Result<Vec<i64>, FinncaError> {
    if weights.is_empty() {
        return Err(FinncaError::InvalidAmount {
            input: total_minor.to_string(),
            reason: "allocation weights cannot be empty".to_string(),
        });
    }

    let total_weight: u128 = weights.iter().copied().map(u128::from).sum();
    if total_weight == 0 {
        return Err(FinncaError::InvalidAmount {
            input: total_minor.to_string(),
            reason: "sum of allocation weights must be greater than zero".to_string(),
        });
    }

    let sign: i128 = if total_minor < 0 { -1 } else { 1 };
    let abs_total: u128 = i128::from(total_minor).unsigned_abs();

    let mut shares = Vec::with_capacity(weights.len());
    let mut remainders = Vec::with_capacity(weights.len());
    let mut allocated: u128 = 0;

    for (idx, &weight) in weights.iter().enumerate() {
        let numerator = abs_total.checked_mul(u128::from(weight)).ok_or_else(|| {
            FinncaError::InvalidAmount {
                input: total_minor.to_string(),
                reason: "allocation numerator overflow".to_string(),
            }
        })?;
        let base_share = numerator / total_weight;
        let remainder = numerator % total_weight;
        allocated =
            allocated
                .checked_add(base_share)
                .ok_or_else(|| FinncaError::InvalidAmount {
                    input: total_minor.to_string(),
                    reason: "allocation sum overflow".to_string(),
                })?;
        shares.push(base_share);
        remainders.push((remainder, idx));
    }

    let leftover = abs_total.saturating_sub(allocated);
    let leftover_count = usize::try_from(leftover).map_err(|_| FinncaError::InvalidAmount {
        input: total_minor.to_string(),
        reason: "allocation remainder overflow".to_string(),
    })?;

    remainders.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    for &(_, idx) in remainders.iter().take(leftover_count) {
        shares[idx] += 1;
    }

    shares
        .into_iter()
        .map(|share| {
            let signed = i128::try_from(share)
                .ok()
                .and_then(|val| val.checked_mul(sign))
                .ok_or_else(|| FinncaError::InvalidAmount {
                    input: total_minor.to_string(),
                    reason: "allocated share overflows 64-bit minor units".to_string(),
                })?;
            i64::try_from(signed).map_err(|_| FinncaError::InvalidAmount {
                input: total_minor.to_string(),
                reason: "allocated share overflows 64-bit minor units".to_string(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use crate::error::FinncaError;

    #[cfg(feature = "specta")]
    use super::CurrencyDef;
    use super::{
        allocate_minor, find_iso4217, format_minor_to_decimal, iso4217_catalog,
        parse_decimal_to_minor, validate_custom_exponent,
    };

    #[cfg(feature = "specta")]
    fn assert_specta_type<T: specta::Type>() {}

    #[test]
    fn parse_decimal_rejects_excess_precision() {
        assert!(matches!(
            parse_decimal_to_minor("12.345", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            parse_decimal_to_minor("100.5", 0),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert_eq!(parse_decimal_to_minor("25.30", 2), Ok(2530));
        assert_eq!(parse_decimal_to_minor("12", 2), Ok(1200));
        assert_eq!(parse_decimal_to_minor("12.300", 2), Ok(1230));
        assert_eq!(parse_decimal_to_minor("-150000", 0), Ok(-150_000));
        assert_eq!(format_minor_to_decimal(-5, 2), "-0.05");
        assert_eq!(format_minor_to_decimal(150_000, 0), "150000");
    }

    #[test]
    fn allocate_minor_preserves_exact_sum() {
        assert_eq!(
            allocate_minor(10_000, &[1, 1, 1]),
            Ok(vec![3334, 3333, 3333])
        );
        assert_eq!(
            allocate_minor(-10_000, &[1, 1, 1]),
            Ok(vec![-3334, -3333, -3333])
        );
        assert_eq!(allocate_minor(5, &[1, 0, 1]), Ok(vec![3, 0, 2]));
        assert_eq!(allocate_minor(0, &[1, 2, 3]), Ok(vec![0, 0, 0]));
        assert_eq!(allocate_minor(i64::MIN, &[1]), Ok(vec![i64::MIN]));
        assert!(matches!(
            allocate_minor(100, &[]),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            allocate_minor(100, &[0, 0]),
            Err(FinncaError::InvalidAmount { .. })
        ));
    }

    #[test]
    fn iso4217_catalog_has_unique_codes_and_standard_exponents() {
        #[cfg(feature = "specta")]
        assert_specta_type::<CurrencyDef>();

        let catalog = iso4217_catalog();
        assert!(catalog.len() >= 40);

        let mut seen = HashSet::new();
        for currency in &catalog {
            assert!(!currency.is_custom);
            assert!(
                seen.insert(currency.code.clone()),
                "duplicate ISO-4217 code: {}",
                currency.code
            );
        }

        let Some(idr) = find_iso4217("idr") else {
            panic!("IDR missing from catalog");
        };
        assert_eq!(idr.exponent, 0);

        let Some(usd) = find_iso4217("USD") else {
            panic!("USD missing from catalog");
        };
        assert_eq!(usd.exponent, 2);

        let Some(jpy) = find_iso4217("JPY") else {
            panic!("JPY missing from catalog");
        };
        assert_eq!(jpy.exponent, 0);

        let Some(kwd) = find_iso4217("KWD") else {
            panic!("KWD missing from catalog");
        };
        assert_eq!(kwd.exponent, 3);

        for (code, expected_exp) in [
            ("IDR", 0),
            ("USD", 2),
            ("EUR", 2),
            ("GBP", 2),
            ("JPY", 0),
            ("SGD", 2),
            ("MYR", 2),
            ("AUD", 2),
            ("CAD", 2),
            ("CHF", 2),
            ("CNY", 2),
            ("HKD", 2),
            ("KRW", 0),
            ("THB", 2),
            ("VND", 0),
            ("PHP", 2),
            ("INR", 2),
            ("AED", 2),
            ("SAR", 2),
            ("KWD", 3),
            ("BHD", 3),
            ("OMR", 3),
            ("NZD", 2),
            ("SEK", 2),
            ("NOK", 2),
            ("DKK", 2),
            ("PLN", 2),
            ("CZK", 2),
            ("BRL", 2),
            ("MXN", 2),
            ("ZAR", 2),
            ("TRY", 2),
            ("TWD", 2),
            ("ILS", 2),
            ("CLP", 0),
            ("COP", 2),
            ("PEN", 2),
            ("ARS", 2),
            ("HUF", 2),
            ("RON", 2),
            ("ISK", 0),
        ] {
            let Some(found) = find_iso4217(code) else {
                panic!("{code} missing from ISO-4217 catalog");
            };
            assert_eq!(
                found.exponent, expected_exp,
                "unexpected exponent for {code}"
            );
        }

        assert!(find_iso4217("ZZZ").is_none());
    }

    #[test]
    fn parse_decimal_handles_whitespace_overflow_and_invalid_inputs() {
        assert_eq!(parse_decimal_to_minor("  25.30  ", 2), Ok(2530));
        assert_eq!(parse_decimal_to_minor("-0.00", 2), Ok(0));
        assert_eq!(
            parse_decimal_to_minor("-92233720368547758.08", 2),
            Ok(i64::MIN)
        );
        assert!(matches!(
            parse_decimal_to_minor("92233720368547758.08", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            parse_decimal_to_minor("", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            parse_decimal_to_minor("1_000", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            parse_decimal_to_minor("1e2", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            parse_decimal_to_minor("0.00000000000000000000000000001", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            parse_decimal_to_minor("abc", 2),
            Err(FinncaError::InvalidAmount { .. })
        ));
        assert!(matches!(
            parse_decimal_to_minor("10", 9),
            Err(FinncaError::InvalidAmount { .. })
        ));
    }

    #[test]
    fn format_minor_handles_i64_min_zero_and_padding() {
        assert_eq!(format_minor_to_decimal(2530, 2), "25.30");
        assert_eq!(format_minor_to_decimal(-2530, 2), "-25.30");
        assert_eq!(format_minor_to_decimal(0, 2), "0.00");
        assert_eq!(format_minor_to_decimal(0, 0), "0");
        assert_eq!(format_minor_to_decimal(5, 3), "0.005");
        assert_eq!(
            format_minor_to_decimal(i64::MIN, 2),
            "-92233720368547758.08"
        );
        assert_eq!(format_minor_to_decimal(i64::MIN, 0), "-9223372036854775808");
    }

    #[test]
    fn validate_custom_exponent_enforces_range() {
        for exp in 0..=8 {
            assert_eq!(validate_custom_exponent(exp), Ok(()));
        }
        assert!(matches!(
            validate_custom_exponent(9),
            Err(FinncaError::InvalidAmount { .. })
        ));
    }
}

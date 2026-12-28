//! Two-account quick-entry compiler and 4-leg Selinger FX clearing builder.

use rust_decimal::{Decimal, RoundingStrategy};

use crate::currency::{parse_decimal_to_minor, validate_custom_exponent, validate_safe_js_minor};
use crate::error::FinncaError;
use crate::expression::evaluate_expression;

use super::split::{checked_neg_minor, validate_account_currency, verify_compiled_zero_sum};
use super::{
    CompiledJournal, CompiledPosting, FxRateDraft, FxRateType, QuickAccountRef, QuickCompileInput,
};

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

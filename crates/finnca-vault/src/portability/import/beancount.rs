//! Beancount double-entry directive lexer, posting resolver, and multi-currency FX balancer.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use finnca_core::{
    AccountPath, AccountType, FinncaError, parse_decimal_to_minor, validate_iso_date,
};
use rusqlite::Connection;
use rust_decimal::Decimal;

use crate::repositories::{CurrencyMeta, lookup_currency};

use super::{
    BeancountPosting, ParsedCandidate, ParsedDocument, lookup_currency_cached, parse_import_amount,
};

pub(super) fn parse_beancount_file(
    conn: &Connection,
    path: &Path,
    default_currency: &str,
) -> Result<ParsedDocument, FinncaError> {
    let raw = std::fs::read_to_string(path).map_err(|err| FinncaError::StorageError {
        message: format!("failed to read Beancount file {}: {err}", path.display()),
    })?;

    let lines: Vec<&str> = raw.lines().collect();
    let mut candidates = Vec::new();
    let mut warnings = Vec::new();
    let mut opened_accounts: HashMap<String, Option<String>> = HashMap::new();
    let mut currency_cache: HashMap<String, CurrencyMeta> = HashMap::new();

    let mut idx = 0_usize;
    while idx < lines.len() {
        let line_no = idx + 1;
        let trimmed = strip_beancount_comment(lines[idx]).trim();
        if is_ignored_beancount_directive(trimmed) {
            idx += 1;
            continue;
        }

        if let Some((date_str, rest)) = split_leading_iso_date(trimmed) {
            if let Some(open_rest) = rest.strip_prefix("open ") {
                parse_beancount_open(open_rest, &mut opened_accounts);
                idx += 1;
                continue;
            }
            if rest.starts_with("pad ") {
                warnings.push(format!(
                    "Line {line_no}: skipped unsupported 'pad' directive"
                ));
                idx += 1;
                continue;
            }
            if let Some((flag, header_rest)) = parse_beancount_txn_header(rest) {
                idx += 1;
                let (next_idx, posting_lines) = collect_beancount_posting_lines(&lines, idx);
                idx = next_idx;
                if let Some(candidate) = parse_beancount_txn_block(
                    conn,
                    &mut currency_cache,
                    &mut warnings,
                    &BeancountTxnBlock {
                        line_no,
                        date_str,
                        flag,
                        header_rest,
                        posting_lines: &posting_lines,
                        default_currency,
                    },
                ) {
                    candidates.push(candidate);
                }
                continue;
            }
        }

        idx += 1;
    }

    Ok(ParsedDocument {
        headers: vec![
            "Date".to_string(),
            "Payee".to_string(),
            "Description".to_string(),
            "Amount".to_string(),
            "Currency".to_string(),
        ],
        candidates,
        warnings,
        opened_accounts,
    })
}

pub(super) fn is_ignored_beancount_directive(trimmed: &str) -> bool {
    trimmed.is_empty()
        || trimmed.starts_with("option ")
        || trimmed.starts_with("plugin ")
        || trimmed.starts_with("include ")
        || trimmed.starts_with("pushtag ")
        || trimmed.starts_with("poptag ")
}

pub(super) fn collect_beancount_posting_lines<'a>(
    lines: &[&'a str],
    mut idx: usize,
) -> (usize, Vec<(usize, &'a str)>) {
    let mut posting_lines = Vec::new();
    while idx < lines.len() {
        let next_line = lines[idx];
        let is_indented = next_line.starts_with(' ') || next_line.starts_with('\t');
        if !is_indented {
            break;
        }
        let stripped = strip_beancount_comment(next_line).trim();
        if !stripped.is_empty() && !is_beancount_metadata_line(stripped) {
            posting_lines.push((idx + 1, next_line));
        }
        idx += 1;
    }
    (idx, posting_lines)
}

pub(super) struct BeancountTxnBlock<'a> {
    pub(super) line_no: usize,
    pub(super) date_str: &'a str,
    pub(super) flag: char,
    pub(super) header_rest: &'a str,
    pub(super) posting_lines: &'a [(usize, &'a str)],
    pub(super) default_currency: &'a str,
}

pub(super) fn parse_beancount_txn_block(
    conn: &Connection,
    currency_cache: &mut HashMap<String, CurrencyMeta>,
    warnings: &mut Vec<String>,
    block: &BeancountTxnBlock<'_>,
) -> Option<ParsedCandidate> {
    if block
        .posting_lines
        .iter()
        .any(|(_, p_line)| has_cost_basis_lot(strip_beancount_comment(p_line)))
    {
        warnings.push(format!(
            "Line {}: skipped transaction with unsupported cost-basis '{{lot}}' position",
            block.line_no
        ));
        return None;
    }

    let (payee, description, tags) = parse_beancount_header_strings(block.header_rest);
    let mut parsed_postings = Vec::with_capacity(block.posting_lines.len());
    for &(p_line_no, raw_p_line) in block.posting_lines {
        let comment_part = raw_p_line
            .split_once(';')
            .map_or_default(|(_, c)| c.trim().to_string());
        let body = strip_beancount_comment(raw_p_line).trim();
        match parse_beancount_posting_line(
            conn,
            currency_cache,
            body,
            comment_part,
            block.default_currency,
        ) {
            Ok(p) => parsed_postings.push(p),
            Err(err) => {
                warnings.push(format!(
                    "Line {p_line_no}: skipped transaction due to invalid posting ({err})"
                ));
                return None;
            }
        }
    }
    if parsed_postings.len() < 2 {
        return None;
    }

    let resolved = match resolve_beancount_postings_amounts(conn, &parsed_postings) {
        Ok(res) => res,
        Err(err) => {
            warnings.push(format!(
                "Line {}: skipped unbalanced or invalid transaction ({err})",
                block.line_no
            ));
            return None;
        }
    };

    let primary = resolved
        .iter()
        .find(|(path, _, _, _)| {
            AccountPath::parse(path).is_ok_and(|p| {
                matches!(
                    p.account_type(),
                    AccountType::Asset | AccountType::Liability
                )
            })
        })
        .unwrap_or(&resolved[0]);

    Some(ParsedCandidate {
        entry_date: block.date_str.to_string(),
        payee,
        description,
        reference_no: String::new(),
        amount_minor: primary.2,
        currency_code: primary.1.clone(),
        tags,
        save_as_draft: block.flag == '!',
        beancount_postings: Some(parsed_postings),
    })
}

pub(super) fn parse_beancount_open(raw: &str, opened: &mut HashMap<String, Option<String>>) {
    let mut parts = raw.split_whitespace();
    let Some(path) = parts.next() else {
        return;
    };
    let ccy = parts.next().map(|c| c.trim().to_ascii_uppercase());
    if let Ok(parsed) = AccountPath::parse(path) {
        opened.insert(parsed.canonical_key(), ccy);
    }
}

pub(super) fn split_leading_iso_date(trimmed: &str) -> Option<(&str, &str)> {
    if trimmed.len() < 11 {
        return None;
    }
    let date_part = &trimmed[0..10];
    if !trimmed[10..].starts_with(' ') || validate_iso_date(date_part).is_err() {
        return None;
    }
    Some((date_part, trimmed[11..].trim_start()))
}

pub(super) fn parse_beancount_txn_header(rest: &str) -> Option<(char, &str)> {
    if let Some(after) = rest.strip_prefix("* ") {
        return Some(('*', after.trim_start()));
    }
    if rest == "*" {
        return Some(('*', ""));
    }
    if let Some(after) = rest.strip_prefix("! ") {
        return Some(('!', after.trim_start()));
    }
    if rest == "!" {
        return Some(('!', ""));
    }
    if let Some(after) = rest.strip_prefix("txn ") {
        return Some(('*', after.trim_start()));
    }
    None
}

pub(super) fn parse_beancount_header_strings(raw: &str) -> (String, String, Vec<String>) {
    let mut strings = Vec::new();
    let mut tags = Vec::new();
    let mut chars = raw.char_indices().peekable();

    while let Some(&(idx, ch)) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
        }
        if ch == '"' {
            chars.next();
            let mut val = String::new();
            let mut escaped = false;
            for (_, inner) in chars.by_ref() {
                if escaped {
                    val.push(inner);
                    escaped = false;
                } else if inner == '\\' {
                    escaped = true;
                } else if inner == '"' {
                    break;
                } else {
                    val.push(inner);
                }
            }
            strings.push(val);
        } else if ch == '#' {
            chars.next();
            let start = idx + 1;
            let mut end = start;
            while let Some(&(next_idx, next_ch)) = chars.peek() {
                if next_ch.is_whitespace() {
                    break;
                }
                end = next_idx + next_ch.len_utf8();
                chars.next();
            }
            let tag = raw[start..end].trim();
            if !tag.is_empty() {
                tags.push(tag.to_string());
            }
        } else {
            chars.next();
        }
    }

    match strings.len() {
        0 => (String::new(), String::new(), tags),
        1 => (String::new(), strings[0].clone(), tags),
        _ => (strings[0].clone(), strings[1].clone(), tags),
    }
}

pub(super) fn is_beancount_metadata_line(trimmed: &str) -> bool {
    if let Some((key, _)) = trimmed.split_once(':') {
        !key.is_empty()
            && key
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    } else {
        false
    }
}

pub(super) fn strip_beancount_comment(line: &str) -> &str {
    let mut in_quotes = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quotes {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == ';' && !in_quotes {
            return &line[..idx];
        }
    }
    line
}

pub(super) fn has_cost_basis_lot(body: &str) -> bool {
    body.contains('{') && body.contains('}')
}

pub(super) fn parse_beancount_posting_line(
    conn: &Connection,
    currency_cache: &mut HashMap<String, CurrencyMeta>,
    body: &str,
    memo: String,
    default_currency: &str,
) -> Result<BeancountPosting, FinncaError> {
    let mut parts = body.split_whitespace();
    let Some(account_raw) = parts.next() else {
        return Err(FinncaError::InvalidAccountPath {
            path: String::new(),
            reason: "empty Beancount posting".to_string(),
        });
    };
    let parsed_path = AccountPath::parse(account_raw)?;
    let remaining: Vec<&str> = parts.collect();

    if remaining.is_empty() {
        return Ok(BeancountPosting {
            account_path: parsed_path.as_str().to_string(),
            amount_minor: None,
            currency_code: None,
            price_per_unit: None,
            price_total: None,
            memo,
        });
    }

    if remaining.len() < 2 {
        return Err(FinncaError::InvalidAmount {
            input: body.to_string(),
            reason: "Beancount posting must specify both amount and currency".to_string(),
        });
    }

    let ccy_meta = lookup_currency_cached(conn, currency_cache, remaining[1])?;
    let amount_minor = parse_import_amount(remaining[0], ccy_meta.exponent, None)?;
    if amount_minor == 0 {
        return Err(FinncaError::InvalidAmount {
            input: remaining[0].to_string(),
            reason: "posting amount cannot be zero".to_string(),
        });
    }

    let mut price_per_unit = None;
    let mut price_total = None;

    if remaining.len() > 2 {
        let marker = remaining[2];
        if (marker == "@" || marker == "@@") && remaining.len() >= 5 {
            let price_ccy = lookup_currency_cached(conn, currency_cache, remaining[4])?;
            let rate_clean = remaining[3].trim().replace(',', "");
            let parsed_rate =
                Decimal::from_str_exact(&rate_clean).map_err(|err| FinncaError::InvalidFxRate {
                    reason: format!("invalid Beancount price '{}': {err}", remaining[3]),
                })?;
            if parsed_rate <= Decimal::ZERO {
                return Err(FinncaError::InvalidFxRate {
                    reason: "Beancount FX price must be positive".to_string(),
                });
            }
            if marker == "@" {
                price_per_unit = Some((parsed_rate.normalize().to_string(), price_ccy.code));
            } else {
                let total_minor = parse_decimal_to_minor(&rate_clean, price_ccy.exponent)?;
                price_total = Some((total_minor, price_ccy.code));
            }
        }
    }

    let _ = default_currency;
    Ok(BeancountPosting {
        account_path: parsed_path.as_str().to_string(),
        amount_minor: Some(amount_minor),
        currency_code: Some(ccy_meta.code),
        price_per_unit,
        price_total,
        memo,
    })
}

pub(super) fn resolve_beancount_postings_amounts(
    conn: &Connection,
    postings: &[BeancountPosting],
) -> Result<Vec<(String, String, i64, String)>, FinncaError> {
    let elided_indices: Vec<usize> = postings
        .iter()
        .enumerate()
        .filter_map(|(i, p)| p.amount_minor.is_none().then_some(i))
        .collect();

    if elided_indices.len() > 1 {
        return Err(FinncaError::InvalidAmount {
            input: "multiple elided postings".to_string(),
            reason: "at most one Beancount posting may omit an explicit amount".to_string(),
        });
    }

    let mut resolved = if let Some(&elided_idx) = elided_indices.first() {
        resolve_elided_beancount_posting(conn, postings, elided_idx)?
    } else {
        let mut out = Vec::with_capacity(postings.len());
        for p in postings {
            let ccy = p
                .currency_code
                .clone()
                .ok_or_else(|| FinncaError::StorageError {
                    message: "missing Beancount posting currency".to_string(),
                })?;
            let amt = p.amount_minor.ok_or_else(|| FinncaError::StorageError {
                message: "missing Beancount posting amount".to_string(),
            })?;
            out.push((p.account_path.clone(), ccy, amt, p.memo.clone()));
        }
        out
    };

    if elided_indices.is_empty() && postings.len() >= 3 {
        maybe_insert_beancount_trading_fx_legs(conn, postings, &mut resolved)?;
    }

    validate_resolved_beancount_balance(&resolved)?;
    Ok(resolved)
}

pub(super) fn validate_resolved_beancount_balance(
    resolved: &[(String, String, i64, String)],
) -> Result<(), FinncaError> {
    if resolved.len() < 2 {
        return Err(FinncaError::InvalidAmount {
            input: format!("{} posting(s)", resolved.len()),
            reason: "beancount transaction must contain at least 2 postings".to_string(),
        });
    }

    let mut sums_by_ccy: BTreeMap<&str, i128> = BTreeMap::new();
    for (_, ccy, amount_minor, _) in resolved {
        if *amount_minor == 0 {
            return Err(FinncaError::InvalidAmount {
                input: "0".to_string(),
                reason: "beancount posting amount cannot be zero".to_string(),
            });
        }
        *sums_by_ccy.entry(ccy.as_str()).or_insert(0) += i128::from(*amount_minor);
    }

    if resolved.len() == 2 && sums_by_ccy.len() == 2 {
        let (a0, a1) = (resolved[0].2, resolved[1].2);
        if (a0 < 0 && a1 > 0) || (a1 < 0 && a0 > 0) {
            return Ok(());
        }
        return Err(FinncaError::UnbalancedJournal {
            currency: resolved[0].1.clone(),
            delta_minor: a0,
        });
    }

    for (ccy, sum) in sums_by_ccy {
        if sum != 0 {
            let delta_minor =
                i64::try_from(sum).unwrap_or(if sum < 0 { i64::MIN } else { i64::MAX });
            return Err(FinncaError::UnbalancedJournal {
                currency: ccy.to_string(),
                delta_minor,
            });
        }
    }

    Ok(())
}

pub(super) fn resolve_elided_beancount_posting(
    conn: &Connection,
    postings: &[BeancountPosting],
    elided_idx: usize,
) -> Result<Vec<(String, String, i64, String)>, FinncaError> {
    if postings.len() == 2 {
        let other = &postings[1 - elided_idx];
        if let Some((amt, ccy)) = resolve_priced_counterparty(conn, other)? {
            return Ok(build_elided_output(postings, elided_idx, &ccy, amt));
        }
    }

    let mut sums_by_ccy: HashMap<String, i128> = HashMap::new();
    for (i, p) in postings.iter().enumerate() {
        if i == elided_idx {
            continue;
        }
        let ccy = p
            .currency_code
            .clone()
            .ok_or_else(|| FinncaError::StorageError {
                message: "missing currency on explicit Beancount posting".to_string(),
            })?;
        let amt = p.amount_minor.ok_or_else(|| FinncaError::StorageError {
            message: "missing amount on explicit Beancount posting".to_string(),
        })?;
        *sums_by_ccy.entry(ccy).or_insert(0) += i128::from(amt);
    }

    if sums_by_ccy.len() != 1 {
        return Err(FinncaError::UnbalancedJournal {
            currency: "MULTI".to_string(),
            delta_minor: 0,
        });
    }

    let (elided_ccy, sum_val) =
        sums_by_ccy
            .into_iter()
            .next()
            .ok_or_else(|| FinncaError::StorageError {
                message: "unexpected empty currency map".to_string(),
            })?;
    let neg_minor = i64::try_from(-sum_val).map_err(|_| FinncaError::InvalidAmount {
        input: sum_val.to_string(),
        reason: "elided Beancount balancing amount overflows i64".to_string(),
    })?;
    if neg_minor == 0 {
        return Err(FinncaError::InvalidAmount {
            input: "0".to_string(),
            reason: "elided Beancount posting resolved to zero".to_string(),
        });
    }

    Ok(build_elided_output(
        postings,
        elided_idx,
        &elided_ccy,
        neg_minor,
    ))
}

pub(super) fn build_elided_output(
    postings: &[BeancountPosting],
    elided_idx: usize,
    elided_ccy: &str,
    elided_minor: i64,
) -> Vec<(String, String, i64, String)> {
    postings
        .iter()
        .enumerate()
        .map(|(i, p)| {
            if i == elided_idx {
                (
                    p.account_path.clone(),
                    elided_ccy.to_string(),
                    elided_minor,
                    p.memo.clone(),
                )
            } else {
                (
                    p.account_path.clone(),
                    p.currency_code.clone().unwrap_or_default(),
                    p.amount_minor.unwrap_or(0),
                    p.memo.clone(),
                )
            }
        })
        .collect()
}

pub(super) fn resolve_priced_counterparty(
    conn: &Connection,
    other: &BeancountPosting,
) -> Result<Option<(i64, String)>, FinncaError> {
    let Some(src_minor) = other.amount_minor else {
        return Ok(None);
    };
    let Some(ref src_ccy) = other.currency_code else {
        return Ok(None);
    };
    if let Some((total_minor, ref target_ccy)) = other.price_total {
        let signed = if src_minor < 0 {
            total_minor
        } else {
            -total_minor
        };
        return Ok(Some((signed, target_ccy.clone())));
    }
    if let Some((ref unit_rate_str, ref target_ccy)) = other.price_per_unit {
        let src_meta = lookup_currency(conn, src_ccy)?;
        let dst_meta = lookup_currency(conn, target_ccy)?;
        let src_major = Decimal::new(src_minor.abs(), u32::from(src_meta.exponent));
        let rate =
            Decimal::from_str_exact(unit_rate_str).map_err(|err| FinncaError::InvalidFxRate {
                reason: format!("invalid unit price '{unit_rate_str}': {err}"),
            })?;
        let dst_major = src_major
            .checked_mul(rate)
            .ok_or_else(|| FinncaError::InvalidAmount {
                input: unit_rate_str.clone(),
                reason: "Beancount FX multiplication overflow".to_string(),
            })?;
        let rounded = dst_major.round_dp_with_strategy(
            u32::from(dst_meta.exponent),
            rust_decimal::RoundingStrategy::MidpointAwayFromZero,
        );
        let minor = parse_decimal_to_minor(&rounded.to_string(), dst_meta.exponent)?;
        let signed = if src_minor < 0 { minor } else { -minor };
        return Ok(Some((signed, dst_meta.code)));
    }
    Ok(None)
}

fn maybe_insert_beancount_trading_fx_legs(
    conn: &Connection,
    postings: &[BeancountPosting],
    resolved: &mut Vec<(String, String, i64, String)>,
) -> Result<(), FinncaError> {
    if resolved
        .iter()
        .any(|(path, _, _, _)| path.starts_with("Trading:FX:"))
    {
        return Ok(());
    }
    let mut sums_by_ccy: BTreeMap<String, i128> = BTreeMap::new();
    for (_, ccy, amt, _) in resolved.iter() {
        *sums_by_ccy.entry(ccy.clone()).or_insert(0) += i128::from(*amt);
    }
    if sums_by_ccy.len() < 2 || sums_by_ccy.values().all(|&s| s == 0) {
        return Ok(());
    }

    let mut target_ccy_opt: Option<String> = None;
    for p in postings {
        let price_ccy = p
            .price_total
            .as_ref()
            .map(|(_, c)| c)
            .or_else(|| p.price_per_unit.as_ref().map(|(_, c)| c));
        if let Some(c) = price_ccy {
            match &target_ccy_opt {
                None => target_ccy_opt = Some(c.clone()),
                Some(existing) if existing != c => return Ok(()),
                _ => {}
            }
        }
    }
    let Some(target_ccy) = target_ccy_opt else {
        return Ok(());
    };

    let mut converted_sum = 0_i128;
    for (p, (_, ccy, amt, _)) in postings.iter().zip(resolved.iter()) {
        if p.price_total.is_some() || p.price_per_unit.is_some() {
            let Some((mut cost_minor, cost_ccy)) = resolve_priced_counterparty(conn, p)? else {
                return Ok(());
            };
            if cost_ccy != target_ccy {
                return Ok(());
            }
            // `resolve_priced_counterparty` returns counterparty-negated sign; flip back to leg sign.
            cost_minor = -cost_minor;
            converted_sum += i128::from(cost_minor);
        } else if *ccy == target_ccy {
            converted_sum += i128::from(*amt);
        } else {
            return Ok(());
        }
    }

    if converted_sum != 0 {
        return Ok(());
    }

    for (ccy, sum) in sums_by_ccy {
        if sum != 0 {
            let offset = i64::try_from(-sum).map_err(|_| FinncaError::InvalidAmount {
                input: sum.to_string(),
                reason: "Beancount FX offset overflows i64".to_string(),
            })?;
            resolved.push((format!("Trading:FX:{ccy}"), ccy, offset, String::new()));
        }
    }
    Ok(())
}

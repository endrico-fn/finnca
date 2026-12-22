//! Streaming CSV, OFX/QFX, and Beancount import preview and transactional persistence.

mod beancount;
mod parsers;

use std::collections::{HashMap, HashSet};
use std::path::Path;

use chrono::{NaiveDate, Utc};
use finnca_core::{
    AccountPath, AccountType, FinncaError, QuickCompileInput, QuickEntryKind, compile_quick_entry,
    format_minor_to_decimal, parse_decimal_to_minor, validate_iso_date, validate_safe_js_minor,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use uuid::Uuid;

use crate::repositories::ledger::{
    CreateQuickEntryInput, CreateSplitEntryInput, PersistQuickEntryMeta, SplitLineInput,
    create_quick_entry_in_tx, create_split_entry_in_tx, load_quick_account_ref,
    persist_compiled_quick_entry_in_tx,
};
use crate::repositories::rules::{AutomationRuleItem, CompiledRuleMatcher, list_rules};
use crate::repositories::{
    CurrencyMeta, account_type_from_str, account_type_to_str, ensure_trading_fx_account,
    lookup_currency, map_sqlite_error, normalize_optional,
};
use crate::settings::load_settings;

use super::{
    CsvColumnMapping, ExecuteImportInput, ImportFormat, ImportPreviewResult, ImportPreviewRow,
    ImportProgress, ImportSummary, PreviewImportInput,
};

#[derive(Debug, Clone)]
pub(super) struct BeancountPosting {
    pub(super) account_path: String,
    pub(super) amount_minor: Option<i64>,
    pub(super) currency_code: Option<String>,
    pub(super) price_per_unit: Option<(String, String)>,
    pub(super) price_total: Option<(i64, String)>,
    pub(super) memo: String,
}

#[derive(Debug, Clone)]
pub(super) struct ParsedCandidate {
    pub(super) entry_date: String,
    pub(super) payee: String,
    pub(super) description: String,
    pub(super) reference_no: String,
    pub(super) amount_minor: i64,
    pub(super) currency_code: String,
    pub(super) tags: Vec<String>,
    pub(super) save_as_draft: bool,
    pub(super) beancount_postings: Option<Vec<BeancountPosting>>,
}

pub(super) struct ParsedDocument {
    pub(super) headers: Vec<String>,
    pub(super) candidates: Vec<ParsedCandidate>,
    pub(super) warnings: Vec<String>,
    pub(super) opened_accounts: HashMap<String, Option<String>>,
}

#[derive(Clone)]
pub(super) struct DeduplicationIndex {
    pub(super) source_all_entries: HashSet<(String, DedupeKey)>,
    pub(super) source_unkeyed_entries: HashSet<(String, DedupeKey)>,
    pub(super) vault_entries: HashSet<DedupeKey>,
    pub(super) reference_keys: HashSet<(String, String)>,
}

#[derive(Clone, Hash, PartialEq, Eq)]
pub(super) struct DedupeKey {
    pub(super) entry_date: String,
    pub(super) currency_code: String,
    pub(super) amount_minor: i64,
    pub(super) payee_lower: String,
    pub(super) description_lower: String,
}

#[derive(Clone)]
pub(super) struct AccountInfo {
    pub(super) id: String,
    pub(super) path: String,
    pub(super) account_type: AccountType,
    pub(super) currency_code: Option<String>,
    pub(super) is_system: bool,
    pub(super) is_placeholder: bool,
    pub(super) is_archived: bool,
}

/// Parses an import file (`CSV`, `OFX/QFX`, or `.beancount`), applies rule previews and
/// duplicate checks, and returns candidate rows without mutating the database.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `source_account_id` is specified and missing,
/// [`FinncaError::CurrencyNotFound`] if an expected currency is unknown, or
/// [`FinncaError::StorageError`] on file I/O or malformed file structure errors.
pub fn preview_import(
    conn: &Connection,
    input: &PreviewImportInput,
) -> Result<ImportPreviewResult, FinncaError> {
    let settings = load_settings(conn)?;
    let normalized_source_id = normalize_optional(input.source_account_id.as_deref());
    let default_currency = match normalized_source_id {
        Some(acct_id) => {
            let acct = load_account_info(conn, acct_id)?;
            acct.currency_code
                .unwrap_or_else(|| settings.base_currency.clone())
        }
        None => settings.base_currency,
    };

    let doc = parse_import_file(
        conn,
        input.format,
        Path::new(&input.file_path),
        &default_currency,
        input.csv_mapping.as_ref(),
    )?;

    let rules = list_rules(conn)?;
    let rule_matcher = CompiledRuleMatcher::compile(&rules);
    let mut dedupe = build_dedupe_index(conn, normalized_source_id)?;
    let check_source = input.format != ImportFormat::Beancount && normalized_source_id.is_some();

    let mut rows = Vec::with_capacity(doc.candidates.len());
    let mut duplicate_count = 0_u32;

    for (idx, candidate) in doc.candidates.iter().enumerate() {
        let row_index = u32::try_from(idx).map_err(|err| FinncaError::StorageError {
            message: format!("import row index exceeds u32: {err}"),
        })?;
        let is_duplicate = dedupe.is_duplicate(candidate, check_source, normalized_source_id);
        if is_duplicate {
            duplicate_count += 1;
        } else {
            dedupe.record_seen(candidate, check_source, normalized_source_id);
        }

        let matched = rule_matcher.match_text(&candidate.payee, &candidate.description);
        let suggested_tags = resolve_suggested_tags(candidate, matched);

        rows.push(ImportPreviewRow {
            row_index,
            entry_date: candidate.entry_date.clone(),
            payee: candidate.payee.clone(),
            description: candidate.description.clone(),
            amount_minor: candidate.amount_minor,
            currency_code: candidate.currency_code.clone(),
            suggested_account_id: matched.map(|r| r.target_account_id.clone()),
            suggested_account_path: matched.map(|r| r.target_account_path.clone()),
            suggested_tags,
            is_duplicate,
            matched_rule_name: matched.map(|r| r.name.clone()),
        });
    }

    let total_rows = u32::try_from(rows.len()).map_err(|err| FinncaError::StorageError {
        message: format!("total import row count exceeds u32: {err}"),
    })?;

    Ok(ImportPreviewResult {
        format: input.format,
        headers: doc.headers,
        total_rows,
        duplicate_count,
        rows,
        warnings: doc.warnings,
    })
}

/// Imports candidate rows from `CSV`, `OFX/QFX`, or `.beancount` inside an atomic transaction,
/// streaming ordered [`ImportProgress`] updates via `on_progress`.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] / [`FinncaError::AccountArchived`],
/// [`FinncaError::CurrencyNotFound`] / [`FinncaError::CurrencyMismatch`],
/// [`FinncaError::LockedPeriod`], or [`FinncaError::StorageError`] if validation or persistence fails.
pub fn execute_import<F>(
    conn: &mut Connection,
    input: &ExecuteImportInput,
    mut on_progress: F,
) -> Result<ImportSummary, FinncaError>
where
    F: FnMut(ImportProgress),
{
    let settings = load_settings(conn)?;
    let source_acct = load_account_info(conn, &input.source_account_id)?;
    ensure_import_account_usable(&source_acct)?;
    let fallback_exp = load_account_info(conn, &input.fallback_expense_account_id)?;
    ensure_import_account_usable(&fallback_exp)?;
    let fallback_inc = load_account_info(conn, &input.fallback_income_account_id)?;
    ensure_import_account_usable(&fallback_inc)?;

    let default_currency = source_acct
        .currency_code
        .clone()
        .unwrap_or(settings.base_currency);

    let doc = parse_import_file(
        conn,
        input.format,
        Path::new(&input.file_path),
        &default_currency,
        input.csv_mapping.as_ref(),
    )?;

    let rules = if input.apply_rules {
        list_rules(conn)?
    } else {
        Vec::new()
    };
    let rule_matcher = CompiledRuleMatcher::compile(&rules);
    let mut dedupe = build_dedupe_index(conn, Some(&input.source_account_id))?;

    let total = u32::try_from(doc.candidates.len()).map_err(|err| FinncaError::StorageError {
        message: format!("total import count exceeds u32: {err}"),
    })?;

    on_progress(ImportProgress {
        processed: 0,
        total,
        imported: 0,
        skipped_duplicates: 0,
    });

    let mut imported = 0_u32;
    let mut skipped_duplicates = 0_u32;

    if total > 0 {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start execute_import transaction", &err))?;

        let (imp, skipped) = apply_import_candidates_in_tx(
            &tx,
            &mut ImportExecutionContext {
                input,
                source_acct: &source_acct,
                fallback_exp: &fallback_exp,
                fallback_inc: &fallback_inc,
                rule_matcher: &rule_matcher,
                dedupe: &mut dedupe,
                opened_accounts: &doc.opened_accounts,
                total,
            },
            doc.candidates,
            &mut on_progress,
        )?;
        imported = imp;
        skipped_duplicates = skipped;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit execute_import transaction", &err))?;
    }

    on_progress(ImportProgress {
        processed: total,
        total,
        imported,
        skipped_duplicates,
    });

    Ok(ImportSummary {
        imported,
        skipped_duplicates,
        warnings: doc.warnings,
    })
}

struct ImportExecutionContext<'a> {
    input: &'a ExecuteImportInput,
    source_acct: &'a AccountInfo,
    fallback_exp: &'a AccountInfo,
    fallback_inc: &'a AccountInfo,
    rule_matcher: &'a CompiledRuleMatcher<'a>,
    dedupe: &'a mut DeduplicationIndex,
    opened_accounts: &'a HashMap<String, Option<String>>,
    total: u32,
}

fn apply_import_candidates_in_tx<F>(
    tx: &Transaction<'_>,
    ctx: &mut ImportExecutionContext<'_>,
    candidates: Vec<ParsedCandidate>,
    on_progress: &mut F,
) -> Result<(u32, u32), FinncaError>
where
    F: FnMut(ImportProgress),
{
    let mut account_cache = load_account_path_cache(tx)?;
    let progress_step = compute_progress_step(ctx.total);
    let mut imported = 0_u32;
    let mut skipped_duplicates = 0_u32;

    for (idx, candidate) in candidates.into_iter().enumerate() {
        let processed = u32::try_from(idx + 1).map_err(|err| FinncaError::StorageError {
            message: format!("processed import count exceeds u32: {err}"),
        })?;

        let check_source = ctx.input.format != ImportFormat::Beancount;
        if ctx.input.skip_duplicates
            && ctx
                .dedupe
                .is_duplicate(&candidate, check_source, Some(&ctx.input.source_account_id))
        {
            skipped_duplicates += 1;
        } else {
            ctx.dedupe
                .record_seen(&candidate, check_source, Some(&ctx.input.source_account_id));
            let matched_rule = if ctx.input.apply_rules {
                ctx.rule_matcher
                    .match_text(&candidate.payee, &candidate.description)
            } else {
                None
            };

            if let Some(postings) = candidate.beancount_postings {
                persist_beancount_entry(
                    tx,
                    &mut BeancountPersistInput {
                        entry_date: &candidate.entry_date,
                        payee: &candidate.payee,
                        description: &candidate.description,
                        tags: &candidate.tags,
                        save_as_draft: candidate.save_as_draft,
                        postings: &postings,
                        opened_accounts: ctx.opened_accounts,
                        account_cache: &mut account_cache,
                    },
                )?;
            } else {
                persist_cash_flow_entry(
                    tx,
                    ctx.source_acct,
                    ctx.fallback_exp,
                    ctx.fallback_inc,
                    matched_rule,
                    &candidate,
                )?;
            }
            imported += 1;
        }

        if processed < ctx.total && processed.is_multiple_of(progress_step) {
            on_progress(ImportProgress {
                processed,
                total: ctx.total,
                imported,
                skipped_duplicates,
            });
        }
    }

    Ok((imported, skipped_duplicates))
}

fn compute_progress_step(total: u32) -> u32 {
    if total <= 250 { 1 } else { (total / 50).max(1) }
}

fn resolve_suggested_tags(
    candidate: &ParsedCandidate,
    matched: Option<&AutomationRuleItem>,
) -> Vec<String> {
    let mut tags = candidate.tags.clone();
    if let Some(rule) = matched {
        for tag in &rule.tag_names {
            if !tags
                .iter()
                .any(|existing| existing.eq_ignore_ascii_case(tag))
            {
                tags.push(tag.clone());
            }
        }
    }
    tags
}

fn ensure_import_account_usable(acct: &AccountInfo) -> Result<(), FinncaError> {
    if acct.is_system {
        return Err(FinncaError::InvalidAccountPath {
            path: acct.path.clone(),
            reason: "system accounts cannot be import targets".to_string(),
        });
    }
    if acct.is_placeholder {
        return Err(FinncaError::InvalidAccountPath {
            path: acct.path.clone(),
            reason: "placeholder group accounts cannot be import targets".to_string(),
        });
    }
    if acct.is_archived {
        return Err(FinncaError::AccountArchived {
            path: acct.path.clone(),
        });
    }
    Ok(())
}

fn persist_cash_flow_entry(
    tx: &Transaction<'_>,
    source_acct: &AccountInfo,
    fallback_exp: &AccountInfo,
    fallback_inc: &AccountInfo,
    matched_rule: Option<&AutomationRuleItem>,
    candidate: &ParsedCandidate,
) -> Result<(), FinncaError> {
    let ccy_meta = lookup_currency(tx, &candidate.currency_code)?;
    if let Some(ref acct_ccy) = source_acct.currency_code
        && acct_ccy != &ccy_meta.code
    {
        return Err(FinncaError::CurrencyMismatch {
            account_path: source_acct.path.clone(),
            expected: acct_ccy.clone(),
            actual: ccy_meta.code,
        });
    }

    let abs_minor =
        candidate
            .amount_minor
            .checked_abs()
            .ok_or_else(|| FinncaError::InvalidAmount {
                input: candidate.amount_minor.to_string(),
                reason: "imported amount overflows signed 64-bit absolute value".to_string(),
            })?;
    let amount_expression = format_minor_to_decimal(abs_minor, ccy_meta.exponent);

    let rule_target_usable = matched_rule.and_then(|rule| {
        if rule.target_account_id == source_acct.id {
            return None;
        }
        load_account_info(tx, &rule.target_account_id)
            .ok()
            .filter(|a| {
                !a.is_system
                    && !a.is_placeholder
                    && !a.is_archived
                    && a.currency_code
                        .as_deref()
                        .is_none_or(|target_ccy| target_ccy == ccy_meta.code)
            })
    });

    let kind_for = |target_type: AccountType| match target_type {
        AccountType::Expense => QuickEntryKind::Expense,
        AccountType::Income => QuickEntryKind::Income,
        _ => QuickEntryKind::Transfer,
    };
    let (kind, from_account_id, to_account_id) = if candidate.amount_minor < 0 {
        let target = rule_target_usable.unwrap_or_else(|| fallback_exp.clone());
        (
            kind_for(target.account_type),
            source_acct.id.clone(),
            target.id,
        )
    } else {
        let target = rule_target_usable.unwrap_or_else(|| fallback_inc.clone());
        (
            kind_for(target.account_type),
            target.id,
            source_acct.id.clone(),
        )
    };

    let tags = resolve_suggested_tags(candidate, matched_rule);
    let reference_no = normalize_optional(Some(&candidate.reference_no)).map(str::to_string);

    let _ = create_quick_entry_in_tx(
        tx,
        CreateQuickEntryInput {
            kind,
            entry_date: candidate.entry_date.clone(),
            description: candidate.description.clone(),
            payee: candidate.payee.clone(),
            from_account_id,
            to_account_id,
            amount_expression,
            currency_code: Some(ccy_meta.code),
            target_amount_expression: None,
            fx_rate_decimal: None,
            tags,
            save_as_draft: candidate.save_as_draft,
            reference_no,
            idempotency_key: None,
        },
    )?;

    Ok(())
}

struct BeancountPersistInput<'a> {
    entry_date: &'a str,
    payee: &'a str,
    description: &'a str,
    tags: &'a [String],
    save_as_draft: bool,
    postings: &'a [BeancountPosting],
    opened_accounts: &'a HashMap<String, Option<String>>,
    account_cache: &'a mut HashMap<String, String>,
}

fn persist_beancount_entry(
    tx: &Transaction<'_>,
    input: &mut BeancountPersistInput<'_>,
) -> Result<(), FinncaError> {
    if input.postings.len() < 2 {
        return Err(FinncaError::InvalidAmount {
            input: format!("{} posting(s)", input.postings.len()),
            reason: "beancount transaction must contain at least 2 postings".to_string(),
        });
    }

    let resolved_postings = beancount::resolve_beancount_postings_amounts(tx, input.postings)?;
    let distinct_currencies: HashSet<&str> = resolved_postings
        .iter()
        .map(|(_, ccy, _, _)| ccy.as_str())
        .collect();

    // Two-leg cross-currency Beancount transaction -> Selinger 4-leg Quick Entry.
    if resolved_postings.len() == 2 && distinct_currencies.len() == 2 {
        return persist_beancount_cross_currency_pair(
            tx,
            input,
            &resolved_postings[0],
            &resolved_postings[1],
        );
    }

    let mut lines = Vec::with_capacity(resolved_postings.len());
    for (path, ccy, amount_minor, memo) in resolved_postings {
        let account_id = ensure_beancount_account(
            tx,
            &path,
            Some(&ccy),
            input.opened_accounts,
            input.account_cache,
        )?;
        let meta = lookup_currency(tx, &ccy)?;
        let abs_minor = amount_minor
            .checked_abs()
            .ok_or_else(|| FinncaError::InvalidAmount {
                input: amount_minor.to_string(),
                reason: "Beancount posting amount overflows signed 64-bit absolute value"
                    .to_string(),
            })?;
        let abs_str = format_minor_to_decimal(abs_minor, meta.exponent);
        let (debit_expression, credit_expression) = if amount_minor > 0 {
            (Some(abs_str), None)
        } else {
            (None, Some(abs_str))
        };
        lines.push(SplitLineInput {
            account_id,
            currency_code: meta.code,
            debit_expression,
            credit_expression,
            memo,
        });
    }

    let _ = create_split_entry_in_tx(
        tx,
        CreateSplitEntryInput {
            entry_date: input.entry_date.to_string(),
            description: input.description.to_string(),
            payee: input.payee.to_string(),
            lines,
            tags: input.tags.to_vec(),
            save_as_draft: input.save_as_draft,
            reference_no: None,
            idempotency_key: None,
        },
    )?;

    Ok(())
}

fn persist_beancount_cross_currency_pair(
    tx: &Transaction<'_>,
    input: &mut BeancountPersistInput<'_>,
    p0: &(String, String, i64, String),
    p1: &(String, String, i64, String),
) -> Result<(), FinncaError> {
    let (from_p, to_p) = if p0.2 < 0 && p1.2 > 0 {
        (p0, p1)
    } else if p1.2 < 0 && p0.2 > 0 {
        (p1, p0)
    } else {
        return Err(FinncaError::UnbalancedJournal {
            currency: p0.1.clone(),
            delta_minor: p0.2,
        });
    };

    let from_id = ensure_beancount_account(
        tx,
        &from_p.0,
        Some(&from_p.1),
        input.opened_accounts,
        input.account_cache,
    )?;
    let to_id = ensure_beancount_account(
        tx,
        &to_p.0,
        Some(&to_p.1),
        input.opened_accounts,
        input.account_cache,
    )?;
    let from_meta = lookup_currency(tx, &from_p.1)?;
    let to_meta = lookup_currency(tx, &to_p.1)?;

    let from_abs = from_p
        .2
        .checked_abs()
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: from_p.2.to_string(),
            reason: "Beancount source amount overflows signed 64-bit absolute value".to_string(),
        })?;
    let to_abs = to_p
        .2
        .checked_abs()
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: to_p.2.to_string(),
            reason: "Beancount target amount overflows signed 64-bit absolute value".to_string(),
        })?;

    let src_expr = format_minor_to_decimal(from_abs, from_meta.exponent);
    let dst_expr = format_minor_to_decimal(to_abs, to_meta.exponent);

    let from_account = load_quick_account_ref(tx, &from_id)?;
    let to_account = load_quick_account_ref(tx, &to_id)?;
    let mut compiled = compile_quick_entry(QuickCompileInput {
        from_account,
        to_account,
        amount_expression: src_expr,
        source_currency: from_meta.code,
        source_exponent: from_meta.exponent,
        target_currency: to_meta.code,
        target_exponent: to_meta.exponent,
        target_amount_expression: Some(dst_expr),
        fx_rate_decimal: None,
        memo: String::new(),
    })?;
    if let Some(first) = compiled.postings.first_mut() {
        first.memo.clone_from(&from_p.3);
    }
    if let Some(last) = compiled.postings.last_mut() {
        last.memo.clone_from(&to_p.3);
    }

    let _ = persist_compiled_quick_entry_in_tx(
        tx,
        &compiled,
        &PersistQuickEntryMeta {
            entry_date: input.entry_date,
            description: input.description,
            payee: input.payee,
            tags: input.tags,
            save_as_draft: input.save_as_draft,
            reference_no: None,
            idempotency_key: None,
            request_fingerprint: None,
        },
    )?;
    Ok(())
}

fn ensure_beancount_account(
    tx: &Transaction<'_>,
    path: &str,
    posting_currency: Option<&str>,
    opened_accounts: &HashMap<String, Option<String>>,
    cache: &mut HashMap<String, String>,
) -> Result<String, FinncaError> {
    let parsed = AccountPath::parse(path)?;
    let canonical = parsed.canonical_key();
    if let Some(existing_id) = cache.get(&canonical) {
        return Ok(existing_id.clone());
    }

    if parsed.account_type() == AccountType::Trading {
        if let Some(ccy) = path.strip_prefix("Trading:FX:") {
            let id = ensure_trading_fx_account(tx, ccy)?;
            cache.insert(canonical, id.clone());
            return Ok(id);
        }
        return Err(FinncaError::InvalidAccountPath {
            path: path.to_string(),
            reason: "Trading accounts cannot be created directly outside Trading:FX:<CCY>"
                .to_string(),
        });
    }

    let pinned_ccy = if parsed.account_type().is_single_currency_required() {
        let hint = opened_accounts
            .get(&canonical)
            .and_then(|c| c.as_deref())
            .or(posting_currency)
            .ok_or_else(|| FinncaError::CurrencyMismatch {
                account_path: path.to_string(),
                expected: "currency on Asset/Liability account".to_string(),
                actual: "none".to_string(),
            })?;
        Some(lookup_currency(tx, hint)?.code)
    } else {
        None
    };

    let new_id = Uuid::now_v7().to_string();
    let now_iso = Utc::now().to_rfc3339();
    let classification = parsed.account_type().infer_classification(parsed.as_str());
    tx.execute(
        "INSERT INTO accounts
            (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at, cash_flow_activity, is_cash_equivalent)
         VALUES (?1, ?2, ?3, ?4, ?5, 'Imported from Beancount', 0, 0, ?6, ?7, ?8)",
        params![
            new_id,
            parsed.as_str(),
            canonical,
            account_type_to_str(parsed.account_type()),
            pinned_ccy.as_deref(),
            now_iso,
            classification.cash_flow_activity.as_str(),
            i64::from(classification.is_cash_equivalent),
        ],
    )
    .map_err(|err| map_sqlite_error("failed to create account during Beancount import", &err))?;

    cache.insert(canonical, new_id.clone());
    Ok(new_id)
}

fn parse_import_file(
    conn: &Connection,
    format: ImportFormat,
    path: &Path,
    default_currency: &str,
    csv_mapping: Option<&CsvColumnMapping>,
) -> Result<ParsedDocument, FinncaError> {
    if !path.is_file() {
        return Err(FinncaError::StorageError {
            message: format!("Import file not found: {}", path.display()),
        });
    }

    match format {
        ImportFormat::Csv => parsers::parse_csv_file(conn, path, default_currency, csv_mapping),
        ImportFormat::Ofx => parsers::parse_ofx_file(conn, path, default_currency),
        ImportFormat::Beancount => beancount::parse_beancount_file(conn, path, default_currency),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ImportDateOrder {
    Auto,
    MonthFirst,
    DayFirst,
}

pub(super) fn resolve_csv_date_order<'a, I>(explicit: Option<&str>, samples: I) -> ImportDateOrder
where
    I: Iterator<Item = &'a str>,
{
    if let Some(pref) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        let upper = pref.to_ascii_uppercase();
        if upper.contains("DD/MM") || upper.contains("DD.MM") || upper == "DMY" {
            return ImportDateOrder::DayFirst;
        }
        if upper.contains("MM/DD") || upper == "MDY" {
            return ImportDateOrder::MonthFirst;
        }
    }
    let mut saw_dmy = false;
    let mut saw_mdy = false;
    for raw in samples {
        let parts: Vec<&str> = raw.trim().split('/').collect();
        if parts.len() == 3
            && parts[0].len() <= 2
            && parts[1].len() <= 2
            && let (Ok(first), Ok(second)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>())
        {
            if first > 12 {
                saw_dmy = true;
            }
            if second > 12 {
                saw_mdy = true;
            }
        }
    }
    if saw_dmy && !saw_mdy {
        ImportDateOrder::DayFirst
    } else if saw_mdy && !saw_dmy {
        ImportDateOrder::MonthFirst
    } else {
        ImportDateOrder::Auto
    }
}

pub(super) fn resolve_decimal_separator_pref(
    raw: Option<&str>,
) -> Result<Option<char>, FinncaError> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match val {
        "." => Ok(Some('.')),
        "," => Ok(Some(',')),
        other => Err(FinncaError::StorageError {
            message: format!("CSV decimal separator must be '.' or ',', got '{other}'"),
        }),
    }
}

pub(super) fn normalize_import_date(
    raw: &str,
    order: ImportDateOrder,
) -> Result<String, FinncaError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::StorageError {
            message: "empty date".to_string(),
        });
    }
    if trimmed.len() == 10 && validate_iso_date(trimmed).is_ok() {
        return Ok(trimmed.to_string());
    }
    let formats: &[&str] = match order {
        ImportDateOrder::DayFirst => &["%Y/%m/%d", "%Y%m%d", "%d.%m.%Y", "%d/%m/%Y", "%m/%d/%Y"],
        ImportDateOrder::MonthFirst | ImportDateOrder::Auto => {
            &["%Y/%m/%d", "%Y%m%d", "%d.%m.%Y", "%m/%d/%Y", "%d/%m/%Y"]
        }
    };
    for fmt in formats {
        if let Ok(parsed) = NaiveDate::parse_from_str(trimmed, fmt) {
            return Ok(parsed.format("%Y-%m-%d").to_string());
        }
    }
    Err(FinncaError::StorageError {
        message: format!("unrecognized date format '{trimmed}'"),
    })
}

pub(super) fn parse_import_amount(
    raw: &str,
    exponent: u8,
    decimal_sep: Option<char>,
) -> Result<i64, FinncaError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::InvalidAmount {
            input: raw.to_string(),
            reason: "empty amount".to_string(),
        });
    }

    let is_paren_neg = trimmed.starts_with('(') && trimmed.ends_with(')') && trimmed.len() > 2;
    let inner = if is_paren_neg {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    };

    let has_minus = inner.starts_with('-') || inner.ends_with('-');
    let negative = is_paren_neg || has_minus;

    let mut raw_num = String::with_capacity(inner.len());
    for ch in inner.chars() {
        if ch.is_ascii_digit() || ch == '.' || ch == ',' {
            raw_num.push(ch);
        }
    }
    if !raw_num.chars().any(|c| c.is_ascii_digit()) {
        return Err(FinncaError::InvalidAmount {
            input: raw.to_string(),
            reason: "no numeric digits in amount".to_string(),
        });
    }

    let normalized = normalize_decimal_separators(&raw_num, exponent, decimal_sep);
    let mut final_str = if negative {
        format!("-{normalized}")
    } else {
        normalized
    };
    if final_str == "-" {
        final_str = "0".to_string();
    }

    let minor = parse_decimal_to_minor(&final_str, exponent)?;
    validate_safe_js_minor(minor, raw)
}

pub(super) fn normalize_decimal_separators(
    raw_num: &str,
    exponent: u8,
    explicit_sep: Option<char>,
) -> String {
    if let Some(sep) = explicit_sep {
        let thousands = if sep == ',' { '.' } else { ',' };
        return raw_num
            .chars()
            .filter(|&c| c != thousands)
            .map(|c| if c == sep { '.' } else { c })
            .collect();
    }

    let dots = raw_num.matches('.').count();
    let commas = raw_num.matches(',').count();

    if dots > 0 && commas > 0 {
        let last_sep = raw_num
            .rfind(['.', ','])
            .map(|i| raw_num.as_bytes()[i] as char);
        return if last_sep == Some(',') {
            raw_num
                .chars()
                .filter(|&c| c != '.')
                .map(|c| if c == ',' { '.' } else { c })
                .collect()
        } else {
            raw_num.replace(',', "")
        };
    }

    if commas == 1 && dots == 0 {
        let after_len = raw_num.split_once(',').map_or(0, |(_, r)| r.len());
        if after_len != 3 || (exponent > 0 && after_len <= usize::from(exponent)) {
            return raw_num.replace(',', ".");
        }
        return raw_num.replace(',', "");
    }

    if commas > 1 && dots == 0 {
        return raw_num.replace(',', "");
    }

    if dots > 1 && commas == 0 {
        return raw_num.replace('.', "");
    }

    raw_num.to_string()
}

pub(super) fn build_dedupe_index(
    conn: &Connection,
    source_account_id: Option<&str>,
) -> Result<DeduplicationIndex, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT je.entry_date, je.description, je.payee, je.reference_no,
                    p.account_id, p.currency_code, p.amount_minor
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE je.status != 'Draft'",
        )
        .map_err(|err| map_sqlite_error("failed to prepare import deduplication query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute import deduplication query", &err))?;

    let mut source_all_entries = HashSet::new();
    let mut source_unkeyed_entries = HashSet::new();
    let mut vault_entries = HashSet::new();
    let mut reference_keys = HashSet::new();

    for row_res in rows {
        let (entry_date, description, payee, reference_no, account_id, currency_code, amount_minor) =
            row_res.map_err(|err| map_sqlite_error("failed to read deduplication row", &err))?;
        let key = DedupeKey {
            entry_date,
            currency_code,
            amount_minor,
            payee_lower: payee.trim().to_lowercase(),
            description_lower: description.trim().to_lowercase(),
        };
        let trimmed_ref = reference_no.trim().to_string();
        if source_account_id.is_some_and(|src| src == account_id) {
            if trimmed_ref.is_empty() {
                source_unkeyed_entries.insert((account_id.clone(), key.clone()));
            } else {
                reference_keys.insert((account_id.clone(), trimmed_ref));
            }
            source_all_entries.insert((account_id, key.clone()));
        }
        vault_entries.insert(key);
    }

    Ok(DeduplicationIndex {
        source_all_entries,
        source_unkeyed_entries,
        vault_entries,
        reference_keys,
    })
}

impl DeduplicationIndex {
    pub(super) fn candidate_key(candidate: &ParsedCandidate) -> DedupeKey {
        DedupeKey {
            entry_date: candidate.entry_date.clone(),
            currency_code: candidate.currency_code.clone(),
            amount_minor: candidate.amount_minor,
            payee_lower: candidate.payee.trim().to_lowercase(),
            description_lower: candidate.description.trim().to_lowercase(),
        }
    }

    pub(super) fn is_duplicate(
        &self,
        candidate: &ParsedCandidate,
        prefer_source: bool,
        source_account_id: Option<&str>,
    ) -> bool {
        let key = Self::candidate_key(candidate);
        if prefer_source && let Some(src) = source_account_id {
            let trimmed_ref = candidate.reference_no.trim();
            if !trimmed_ref.is_empty() {
                if self
                    .reference_keys
                    .contains(&(src.to_string(), trimmed_ref.to_string()))
                {
                    return true;
                }
                return self
                    .source_unkeyed_entries
                    .contains(&(src.to_string(), key));
            }
            return self.source_all_entries.contains(&(src.to_string(), key));
        }
        self.vault_entries.contains(&key)
    }

    pub(super) fn record_seen(
        &mut self,
        candidate: &ParsedCandidate,
        prefer_source: bool,
        source_account_id: Option<&str>,
    ) {
        let key = Self::candidate_key(candidate);
        self.vault_entries.insert(key.clone());
        if prefer_source && let Some(src) = source_account_id {
            let trimmed_ref = candidate.reference_no.trim();
            if trimmed_ref.is_empty() {
                self.source_unkeyed_entries
                    .insert((src.to_string(), key.clone()));
            } else {
                self.reference_keys
                    .insert((src.to_string(), trimmed_ref.to_string()));
            }
            self.source_all_entries.insert((src.to_string(), key));
        }
    }
}

type RawImportAccountRow = (String, String, String, Option<String>, i64, i64, i64);

pub(super) fn load_account_info(
    conn: &Connection,
    account_id: &str,
) -> Result<AccountInfo, FinncaError> {
    let row_opt: Option<RawImportAccountRow> = conn
        .query_row(
            "SELECT id, path, account_type, currency_code, is_system, is_placeholder, is_archived
             FROM accounts
             WHERE id = ?1",
            params![account_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load import account info", &err))?;

    let Some((
        id,
        path,
        type_raw,
        currency_code,
        is_system_i64,
        is_placeholder_i64,
        is_archived_i64,
    )) = row_opt
    else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };

    Ok(AccountInfo {
        id,
        path,
        account_type: account_type_from_str(&type_raw)?,
        currency_code,
        is_system: is_system_i64 != 0,
        is_placeholder: is_placeholder_i64 != 0,
        is_archived: is_archived_i64 != 0,
    })
}

pub(super) fn load_account_path_cache(
    conn: &Connection,
) -> Result<HashMap<String, String>, FinncaError> {
    let mut stmt = conn
        .prepare("SELECT canonical_path, id FROM accounts")
        .map_err(|err| map_sqlite_error("failed to prepare account path cache query", &err))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute account path cache query", &err))?;

    let mut cache = HashMap::new();
    for row_res in rows {
        let (canonical, id) = row_res
            .map_err(|err| map_sqlite_error("failed to read account path cache row", &err))?;
        cache.insert(canonical, id);
    }
    Ok(cache)
}

pub(super) fn lookup_currency_cached(
    conn: &Connection,
    cache: &mut HashMap<String, CurrencyMeta>,
    code: &str,
) -> Result<CurrencyMeta, FinncaError> {
    let normalized = code.trim().to_ascii_uppercase();
    if let Some(cached) = cache.get(&normalized) {
        return Ok(cached.clone());
    }
    let meta = lookup_currency(conn, &normalized)?;
    cache.insert(meta.code.clone(), meta.clone());
    Ok(meta)
}

//! Streaming CSV, OFX/QFX, and Beancount import preview and transactional persistence.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use chrono::{NaiveDate, Utc};
use finnca_core::{
    AccountPath, AccountType, FinncaError, QuickCompileInput, QuickEntryKind, compile_quick_entry,
    format_minor_to_decimal, parse_decimal_to_minor, validate_iso_date,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use rust_decimal::Decimal;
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
struct BeancountPosting {
    account_path: String,
    amount_minor: Option<i64>,
    currency_code: Option<String>,
    price_per_unit: Option<(String, String)>,
    price_total: Option<(i64, String)>,
    memo: String,
}

#[derive(Debug, Clone)]
struct ParsedCandidate {
    entry_date: String,
    payee: String,
    description: String,
    reference_no: String,
    amount_minor: i64,
    currency_code: String,
    tags: Vec<String>,
    save_as_draft: bool,
    beancount_postings: Option<Vec<BeancountPosting>>,
}

struct ParsedDocument {
    headers: Vec<String>,
    candidates: Vec<ParsedCandidate>,
    warnings: Vec<String>,
    opened_accounts: HashMap<String, Option<String>>,
}

struct DeduplicationIndex {
    source_entries: HashSet<DedupeKey>,
    vault_entries: HashSet<DedupeKey>,
    reference_keys: HashSet<(String, String)>,
}

#[derive(Hash, PartialEq, Eq)]
struct DedupeKey {
    entry_date: String,
    currency_code: String,
    amount_minor: i64,
    payee_lower: String,
    description_lower: String,
}

struct AccountInfo {
    id: String,
    path: String,
    account_type: AccountType,
    currency_code: Option<String>,
    is_system: bool,
    is_archived: bool,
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
    let dedupe = build_dedupe_index(conn, normalized_source_id)?;
    let check_source = input.format != ImportFormat::Beancount && normalized_source_id.is_some();

    let mut rows = Vec::with_capacity(doc.candidates.len());
    let mut duplicate_count = 0_u32;

    for (idx, candidate) in doc.candidates.iter().enumerate() {
        let row_index = u32::try_from(idx).map_err(|err| FinncaError::StorageError {
            message: format!("import row index exceeds u32: {err}"),
        })?;
        let is_duplicate = dedupe.is_duplicate(candidate, check_source);
        if is_duplicate {
            duplicate_count += 1;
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
    let dedupe = build_dedupe_index(conn, Some(&input.source_account_id))?;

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
            &ImportExecutionContext {
                input,
                source_acct: &source_acct,
                fallback_exp: &fallback_exp,
                fallback_inc: &fallback_inc,
                rule_matcher: &rule_matcher,
                dedupe: &dedupe,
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
    dedupe: &'a DeduplicationIndex,
    opened_accounts: &'a HashMap<String, Option<String>>,
    total: u32,
}

fn apply_import_candidates_in_tx<F>(
    tx: &Transaction<'_>,
    ctx: &ImportExecutionContext<'_>,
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
        if ctx.input.skip_duplicates && ctx.dedupe.is_duplicate(&candidate, check_source) {
            skipped_duplicates += 1;
        } else {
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
                    && !a.is_archived
                    && a.currency_code
                        .as_deref()
                        .is_none_or(|target_ccy| target_ccy == ccy_meta.code)
            })
    });

    let (kind, from_account_id, to_account_id) = if candidate.amount_minor < 0 {
        let target = rule_target_usable.unwrap_or_else(|| AccountInfo {
            id: fallback_exp.id.clone(),
            path: fallback_exp.path.clone(),
            account_type: fallback_exp.account_type,
            currency_code: fallback_exp.currency_code.clone(),
            is_system: fallback_exp.is_system,
            is_archived: fallback_exp.is_archived,
        });
        let kind = if target.account_type == AccountType::Expense {
            QuickEntryKind::Expense
        } else {
            QuickEntryKind::Transfer
        };
        (kind, source_acct.id.clone(), target.id)
    } else {
        let target = rule_target_usable.unwrap_or_else(|| AccountInfo {
            id: fallback_inc.id.clone(),
            path: fallback_inc.path.clone(),
            account_type: fallback_inc.account_type,
            currency_code: fallback_inc.currency_code.clone(),
            is_system: fallback_inc.is_system,
            is_archived: fallback_inc.is_archived,
        });
        let kind = if target.account_type == AccountType::Income {
            QuickEntryKind::Income
        } else {
            QuickEntryKind::Transfer
        };
        (kind, target.id, source_acct.id.clone())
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

    let resolved_postings = resolve_beancount_postings_amounts(tx, input.postings)?;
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
        let abs_str = format_minor_to_decimal(amount_minor.abs(), meta.exponent);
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
    tx.execute(
        "INSERT INTO accounts
            (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'Imported from Beancount', 0, 0, ?6)",
        params![
            new_id,
            parsed.as_str(),
            canonical,
            account_type_to_str(parsed.account_type()),
            pinned_ccy.as_deref(),
            now_iso,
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
        ImportFormat::Csv => parse_csv_file(conn, path, default_currency, csv_mapping),
        ImportFormat::Ofx => parse_ofx_file(conn, path, default_currency),
        ImportFormat::Beancount => parse_beancount_file(conn, path, default_currency),
    }
}

fn parse_csv_file(
    conn: &Connection,
    path: &Path,
    default_currency: &str,
    explicit_mapping: Option<&CsvColumnMapping>,
) -> Result<ParsedDocument, FinncaError> {
    let delimiter = resolve_csv_delimiter(explicit_mapping.and_then(|m| m.delimiter.as_deref()))?;
    let has_header = explicit_mapping.is_none_or(|m| m.has_header);

    let file = File::open(path).map_err(|err| FinncaError::StorageError {
        message: format!("failed to open CSV file {}: {err}", path.display()),
    })?;
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(has_header)
        .flexible(true)
        .from_reader(BufReader::new(file));

    let headers = if has_header {
        reader
            .headers()
            .map_err(|err| FinncaError::StorageError {
                message: format!("failed to read CSV headers: {err}"),
            })?
            .iter()
            .map(|h| h.trim().to_string())
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };

    let mapping = match explicit_mapping {
        Some(m) => m.clone(),
        None => infer_csv_mapping(&headers),
    };

    let mut currency_cache: HashMap<String, CurrencyMeta> = HashMap::new();
    let mut candidates = Vec::new();
    let mut warnings = Vec::new();

    for (idx, record_res) in reader.records().enumerate() {
        let row_num = idx + 1;
        let record = match record_res {
            Ok(rec) => rec,
            Err(err) => {
                warnings.push(format!("Row {row_num}: skipped malformed CSV row ({err})"));
                continue;
            }
        };

        let Some(raw_date) = record.get(mapping.date_col) else {
            warnings.push(format!("Row {row_num}: missing date column"));
            continue;
        };
        let entry_date = match normalize_import_date(raw_date) {
            Ok(date) => date,
            Err(err) => {
                warnings.push(format!("Row {row_num}: skipped ({err})"));
                continue;
            }
        };

        let Some(raw_amount) = record.get(mapping.amount_col) else {
            warnings.push(format!("Row {row_num}: missing amount column"));
            continue;
        };

        let row_ccy = mapping
            .currency_col
            .and_then(|col| record.get(col))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_currency);
        let ccy_meta = lookup_currency_cached(conn, &mut currency_cache, row_ccy)?;

        let amount_minor = match parse_import_amount(raw_amount, ccy_meta.exponent) {
            Ok(amt) => amt,
            Err(err) => {
                warnings.push(format!("Row {row_num}: skipped invalid amount ({err})"));
                continue;
            }
        };
        if amount_minor == 0 {
            warnings.push(format!("Row {row_num}: skipped zero-amount row"));
            continue;
        }

        let description = record
            .get(mapping.description_col)
            .map_or("", str::trim)
            .to_string();
        let payee = mapping
            .payee_col
            .and_then(|col| record.get(col))
            .map_or("", str::trim)
            .to_string();

        candidates.push(ParsedCandidate {
            entry_date,
            payee,
            description,
            reference_no: String::new(),
            amount_minor,
            currency_code: ccy_meta.code,
            tags: Vec::new(),
            save_as_draft: false,
            beancount_postings: None,
        });
    }

    Ok(ParsedDocument {
        headers,
        candidates,
        warnings,
        opened_accounts: HashMap::new(),
    })
}

fn resolve_csv_delimiter(raw: Option<&str>) -> Result<u8, FinncaError> {
    let Some(delim) = raw else {
        return Ok(b',');
    };
    if delim == "\\t" || delim == "\t" {
        return Ok(b'\t');
    }
    let bytes = delim.as_bytes();
    if bytes.len() != 1 || !bytes[0].is_ascii() {
        return Err(FinncaError::StorageError {
            message: format!("CSV delimiter must be a single ASCII character, got '{delim}'"),
        });
    }
    Ok(bytes[0])
}

fn infer_csv_mapping(headers: &[String]) -> CsvColumnMapping {
    let mut date_col = None;
    let mut description_col = None;
    let mut payee_col = None;
    let mut amount_col = None;
    let mut currency_col = None;

    for (idx, h) in headers.iter().enumerate() {
        let lower = h.trim().to_ascii_lowercase();
        if date_col.is_none() && (lower.contains("date") || lower == "posted") {
            date_col = Some(idx);
        } else if payee_col.is_none()
            && (lower.contains("payee") || lower.contains("merchant") || lower == "name")
        {
            payee_col = Some(idx);
        } else if description_col.is_none()
            && (lower.contains("desc") || lower.contains("memo") || lower.contains("narr"))
        {
            description_col = Some(idx);
        } else if amount_col.is_none() && (lower.contains("amount") || lower == "value") {
            amount_col = Some(idx);
        } else if currency_col.is_none() && (lower.contains("curr") || lower == "ccy") {
            currency_col = Some(idx);
        }
    }

    CsvColumnMapping {
        date_col: date_col.unwrap_or(0),
        description_col: description_col.unwrap_or(1),
        payee_col,
        amount_col: amount_col.unwrap_or(2),
        currency_col,
        has_header: true,
        delimiter: None,
    }
}

fn parse_ofx_file(
    conn: &Connection,
    path: &Path,
    default_currency: &str,
) -> Result<ParsedDocument, FinncaError> {
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|mut f| f.read_to_end(&mut bytes))
        .map_err(|err| FinncaError::StorageError {
            message: format!("failed to read OFX file {}: {err}", path.display()),
        })?;
    let content = String::from_utf8_lossy(&bytes);
    let upper = content.to_ascii_uppercase();

    let statement_ccy = extract_ofx_tag(&content, &upper, "CURDEF")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_currency.to_string());
    let ccy_meta = lookup_currency(conn, &statement_ccy)?;

    let mut candidates = Vec::new();
    let mut warnings = Vec::new();
    let mut cursor = 0_usize;
    let mut block_idx = 0_usize;

    while let Some(rel_start) = upper[cursor..].find("<STMTTRN>") {
        block_idx += 1;
        let block_start = cursor + rel_start + "<STMTTRN>".len();
        let rest_upper = &upper[block_start..];
        let block_end_rel = rest_upper
            .find("</STMTTRN>")
            .or_else(|| rest_upper.find("<STMTTRN>"))
            .or_else(|| rest_upper.find("</BANKTRANLIST>"))
            .unwrap_or(rest_upper.len());
        let block = &content[block_start..block_start + block_end_rel];
        let block_upper = &upper[block_start..block_start + block_end_rel];
        cursor = block_start + block_end_rel;

        let Some(raw_dt) = extract_ofx_tag(block, block_upper, "DTPOSTED") else {
            warnings.push(format!("OFX transaction #{block_idx}: missing <DTPOSTED>"));
            continue;
        };
        let digits: String = raw_dt
            .chars()
            .take_while(char::is_ascii_digit)
            .take(8)
            .collect();
        let entry_date = match normalize_import_date(&digits) {
            Ok(d) => d,
            Err(err) => {
                warnings.push(format!("OFX transaction #{block_idx}: skipped ({err})"));
                continue;
            }
        };

        let Some(raw_amt) = extract_ofx_tag(block, block_upper, "TRNAMT") else {
            warnings.push(format!("OFX transaction #{block_idx}: missing <TRNAMT>"));
            continue;
        };
        let amount_minor = match parse_import_amount(&raw_amt, ccy_meta.exponent) {
            Ok(amt) => amt,
            Err(err) => {
                warnings.push(format!("OFX transaction #{block_idx}: skipped ({err})"));
                continue;
            }
        };
        if amount_minor == 0 {
            warnings.push(format!(
                "OFX transaction #{block_idx}: skipped zero-amount entry"
            ));
            continue;
        }

        let name = extract_ofx_tag(block, block_upper, "NAME").unwrap_or_default();
        let memo = extract_ofx_tag(block, block_upper, "MEMO").unwrap_or_default();
        let fitid = extract_ofx_tag(block, block_upper, "FITID").unwrap_or_default();
        let (payee, description) = if !name.is_empty() && !memo.is_empty() {
            (name, memo)
        } else if !name.is_empty() {
            (name.clone(), name)
        } else {
            (String::new(), memo)
        };

        candidates.push(ParsedCandidate {
            entry_date,
            payee,
            description,
            reference_no: fitid,
            amount_minor,
            currency_code: ccy_meta.code.clone(),
            tags: Vec::new(),
            save_as_draft: false,
            beancount_postings: None,
        });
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
        opened_accounts: HashMap::new(),
    })
}

fn extract_ofx_tag(block: &str, block_upper: &str, tag_name: &str) -> Option<String> {
    let open_tag = format!("<{}>", tag_name.to_ascii_uppercase());
    let close_tag = format!("</{}>", tag_name.to_ascii_uppercase());
    let start_idx = block_upper.find(&open_tag)? + open_tag.len();
    let rest = &block[start_idx..];
    let rest_upper = &block_upper[start_idx..];

    let end_idx = rest_upper
        .find(&close_tag)
        .or_else(|| rest.find('<'))
        .or_else(|| rest.find(['\r', '\n']))
        .unwrap_or(rest.len());
    Some(rest[..end_idx].trim().to_string())
}

fn parse_beancount_file(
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

fn is_ignored_beancount_directive(trimmed: &str) -> bool {
    trimmed.is_empty()
        || trimmed.starts_with("option ")
        || trimmed.starts_with("plugin ")
        || trimmed.starts_with("include ")
        || trimmed.starts_with("pushtag ")
        || trimmed.starts_with("poptag ")
}

fn collect_beancount_posting_lines<'a>(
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

struct BeancountTxnBlock<'a> {
    line_no: usize,
    date_str: &'a str,
    flag: char,
    header_rest: &'a str,
    posting_lines: &'a [(usize, &'a str)],
    default_currency: &'a str,
}

fn parse_beancount_txn_block(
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

fn parse_beancount_open(raw: &str, opened: &mut HashMap<String, Option<String>>) {
    let mut parts = raw.split_whitespace();
    let Some(path) = parts.next() else {
        return;
    };
    let ccy = parts.next().map(|c| c.trim().to_ascii_uppercase());
    if let Ok(parsed) = AccountPath::parse(path) {
        opened.insert(parsed.canonical_key(), ccy);
    }
}

fn split_leading_iso_date(trimmed: &str) -> Option<(&str, &str)> {
    if trimmed.len() < 11 {
        return None;
    }
    let date_part = &trimmed[0..10];
    if !trimmed[10..].starts_with(' ') || validate_iso_date(date_part).is_err() {
        return None;
    }
    Some((date_part, trimmed[11..].trim_start()))
}

fn parse_beancount_txn_header(rest: &str) -> Option<(char, &str)> {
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

fn parse_beancount_header_strings(raw: &str) -> (String, String, Vec<String>) {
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

fn is_beancount_metadata_line(trimmed: &str) -> bool {
    if let Some((key, _)) = trimmed.split_once(':') {
        !key.is_empty()
            && key
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    } else {
        false
    }
}

fn strip_beancount_comment(line: &str) -> &str {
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

fn has_cost_basis_lot(body: &str) -> bool {
    body.contains('{') && body.contains('}')
}

fn parse_beancount_posting_line(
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
    let amount_minor = parse_import_amount(remaining[0], ccy_meta.exponent)?;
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

fn resolve_beancount_postings_amounts(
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

    let resolved = if let Some(&elided_idx) = elided_indices.first() {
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

    validate_resolved_beancount_balance(&resolved)?;
    Ok(resolved)
}

fn validate_resolved_beancount_balance(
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

fn resolve_elided_beancount_posting(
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

fn build_elided_output(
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

fn resolve_priced_counterparty(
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

fn normalize_import_date(raw: &str) -> Result<String, FinncaError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::StorageError {
            message: "empty date".to_string(),
        });
    }
    if trimmed.len() == 10 && validate_iso_date(trimmed).is_ok() {
        return Ok(trimmed.to_string());
    }
    for fmt in ["%Y/%m/%d", "%Y%m%d", "%d.%m.%Y", "%m/%d/%Y", "%d/%m/%Y"] {
        if let Ok(parsed) = NaiveDate::parse_from_str(trimmed, fmt) {
            return Ok(parsed.format("%Y-%m-%d").to_string());
        }
    }
    Err(FinncaError::StorageError {
        message: format!("unrecognized date format '{trimmed}'"),
    })
}

fn parse_import_amount(raw: &str, exponent: u8) -> Result<i64, FinncaError> {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return Err(FinncaError::InvalidAmount {
            input: raw.to_string(),
            reason: "empty amount".to_string(),
        });
    }

    let mut negative = false;
    if s.starts_with('(') && s.ends_with(')') && s.len() > 2 {
        negative = true;
        s = s[1..s.len() - 1].trim().to_string();
    }

    let mut cleaned = String::with_capacity(s.len() + 1);
    for ch in s.chars() {
        if ch == '-' {
            negative = !negative;
        } else if ch.is_ascii_digit() || ch == '.' {
            cleaned.push(ch);
        }
    }
    if cleaned.is_empty() {
        return Err(FinncaError::InvalidAmount {
            input: raw.to_string(),
            reason: "no numeric digits in amount".to_string(),
        });
    }
    if negative {
        cleaned.insert(0, '-');
    }

    parse_decimal_to_minor(&cleaned, exponent)
}

fn build_dedupe_index(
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

    let mut source_entries = HashSet::new();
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
        if source_account_id.is_some_and(|src| src == account_id) {
            if !reference_no.trim().is_empty() {
                reference_keys.insert((account_id, reference_no.trim().to_string()));
            }
            source_entries.insert(DedupeKey {
                entry_date: key.entry_date.clone(),
                currency_code: key.currency_code.clone(),
                amount_minor: key.amount_minor,
                payee_lower: key.payee_lower.clone(),
                description_lower: key.description_lower.clone(),
            });
        }
        vault_entries.insert(key);
    }

    Ok(DeduplicationIndex {
        source_entries,
        vault_entries,
        reference_keys,
    })
}

impl DeduplicationIndex {
    fn is_duplicate(&self, candidate: &ParsedCandidate, prefer_source: bool) -> bool {
        let key = DedupeKey {
            entry_date: candidate.entry_date.clone(),
            currency_code: candidate.currency_code.clone(),
            amount_minor: candidate.amount_minor,
            payee_lower: candidate.payee.trim().to_lowercase(),
            description_lower: candidate.description.trim().to_lowercase(),
        };
        if prefer_source {
            if !candidate.reference_no.trim().is_empty()
                && self
                    .reference_keys
                    .iter()
                    .any(|(_, r)| r == candidate.reference_no.trim())
            {
                return true;
            }
            self.source_entries.contains(&key)
        } else {
            self.vault_entries.contains(&key)
        }
    }
}

fn load_account_info(conn: &Connection, account_id: &str) -> Result<AccountInfo, FinncaError> {
    let row_opt: Option<(String, String, String, Option<String>, i64, i64)> = conn
        .query_row(
            "SELECT id, path, account_type, currency_code, is_system, is_archived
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
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load import account info", &err))?;

    let Some((id, path, type_raw, currency_code, is_system_i64, is_archived_i64)) = row_opt else {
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
        is_archived: is_archived_i64 != 0,
    })
}

fn load_account_path_cache(conn: &Connection) -> Result<HashMap<String, String>, FinncaError> {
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

fn lookup_currency_cached(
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

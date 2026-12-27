//! Multi-line split journal entry creation, validation, and posting persistence.

use std::collections::HashSet;

use finnca_core::{
    FinncaError, PostingDraft, ReconcileState, ensure_date_unlocked, evaluate_expression,
    parse_decimal_to_minor, validate_custom_exponent, validate_safe_js_minor,
    validate_split_postings,
};
use rusqlite::{Connection, Transaction, TransactionBehavior, params};
use rust_decimal::Decimal;
use uuid::Uuid;

use crate::repositories::ledger::{
    CreateSplitEntryInput, LedgerEntryDetail, SplitLineInput, get_entry,
};
use crate::repositories::tags::sync_entry_tags;
use crate::repositories::{
    lookup_currency, map_sqlite_error, normalize_optional, verify_entry_balanced_in_db,
};
use crate::settings::{AccountingPolicy, EntryMode, load_settings};
use crate::time::utc_now_iso;

use super::quick::load_quick_account_ref;
use super::{
    NewEntryHeader, canonical_fingerprint, insert_journal_entry_header, lookup_idempotent_entry,
    post_entry_in_tx, record_entry_created_audit, sorted_tag_fingerprint, verify_idempotent_replay,
};

/// Atomically creates a multi-line split journal entry validated for per-currency zero-sum.
///
/// # Errors
///
/// Returns [`FinncaError::LockedPeriod`], [`FinncaError::AccountNotFound`],
/// [`FinncaError::AccountArchived`], [`FinncaError::CurrencyNotFound`],
/// [`FinncaError::CurrencyMismatch`], [`FinncaError::InvalidExpression`],
/// [`FinncaError::InvalidAmount`], [`FinncaError::UnbalancedJournal`], or
/// [`FinncaError::StorageError`].
pub fn create_split_entry(
    conn: &mut Connection,
    input: CreateSplitEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let entry_id = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start split entry transaction", &err))?;

        let entry_id = create_split_entry_in_tx(&tx, input)?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit split entry transaction", &err))?;
        entry_id
    };

    get_entry(conn, &entry_id)
}

pub(crate) fn create_split_entry_in_tx(
    tx: &Transaction<'_>,
    input: CreateSplitEntryInput,
) -> Result<String, FinncaError> {
    let mut line_fingerprint = String::new();
    for line in &input.lines {
        line_fingerprint.push_str(&canonical_fingerprint(&[
            &line.account_id,
            &line.currency_code,
            line.debit_expression.as_deref().unwrap_or(""),
            line.credit_expression.as_deref().unwrap_or(""),
            line.memo.trim(),
        ]));
    }
    let fingerprint = canonical_fingerprint(&[
        "split",
        input.entry_date.trim(),
        input.description.trim(),
        input.payee.trim(),
        &line_fingerprint,
        &sorted_tag_fingerprint(&input.tags),
        if input.save_as_draft {
            "draft"
        } else {
            "posted"
        },
        input.reference_no.as_deref().unwrap_or(""),
    ]);

    let CreateSplitEntryInput {
        entry_date,
        description,
        payee,
        lines,
        tags,
        save_as_draft,
        reference_no,
        idempotency_key,
    } = input;

    let norm_idempotency = normalize_optional(idempotency_key.as_deref()).map(str::to_string);
    if let Some(ref key) = norm_idempotency
        && let Some(existing) = lookup_idempotent_entry(tx, key)?
    {
        return verify_idempotent_replay(existing, &fingerprint, key);
    }

    let settings = load_settings(tx)?;
    let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;
    ensure_date_unlocked(
        &entry_date,
        settings.lock_before_date.as_deref(),
        strict_audit,
    )?;

    let drafts = resolve_split_lines(tx, &lines)?;
    let entry_id = Uuid::now_v7().to_string();
    let now_iso = utc_now_iso();

    insert_journal_entry_header(
        tx,
        &NewEntryHeader {
            id: &entry_id,
            entry_date: &entry_date,
            description: description.trim(),
            payee: payee.trim(),
            entry_mode: EntryMode::Split,
            reference_no: normalize_optional(reference_no.as_deref()).unwrap_or(""),
            reversal_of_id: None,
            idempotency_key: norm_idempotency.as_deref(),
            request_fingerprint: Some(&fingerprint),
            timestamp: &now_iso,
        },
    )?;

    insert_split_postings(tx, &entry_id, &drafts)?;
    sync_entry_tags(tx, &entry_id, &tags)?;
    verify_entry_balanced_in_db(tx, &entry_id)?;
    if !save_as_draft {
        post_entry_in_tx(tx, &entry_id, &now_iso)?;
    }
    record_entry_created_audit(
        tx,
        &entry_id,
        &entry_date,
        if save_as_draft { "Draft" } else { "Posted" },
    )?;

    Ok(entry_id)
}

pub(super) fn resolve_split_lines(
    conn: &Connection,
    lines: &[SplitLineInput],
) -> Result<Vec<PostingDraft>, FinncaError> {
    let mut drafts = Vec::with_capacity(lines.len());

    for line in lines {
        let acct = load_quick_account_ref(conn, &line.account_id)?;
        if acct.is_archived {
            return Err(FinncaError::AccountArchived { path: acct.path });
        }

        let currency_meta = lookup_currency(conn, &line.currency_code)?;
        let debit_opt = normalize_optional(line.debit_expression.as_deref());
        let credit_opt = normalize_optional(line.credit_expression.as_deref());

        let amount_minor = match (debit_opt, credit_opt) {
            (Some(expr), None) => {
                parse_positive_expression_minor(expr, currency_meta.exponent, "debit")?
            }
            (None, Some(expr)) => {
                let pos = parse_positive_expression_minor(expr, currency_meta.exponent, "credit")?;
                pos.checked_neg()
                    .ok_or_else(|| FinncaError::InvalidAmount {
                        input: expr.to_string(),
                        reason: "credit amount overflows signed 64-bit minor units".to_string(),
                    })?
            }
            (Some(_), Some(_)) => {
                return Err(FinncaError::InvalidAmount {
                    input: acct.path,
                    reason: "split line cannot specify both debit and credit expressions"
                        .to_string(),
                });
            }
            (None, None) => {
                return Err(FinncaError::InvalidAmount {
                    input: acct.path,
                    reason: "split line must specify either a debit or credit expression"
                        .to_string(),
                });
            }
        };

        drafts.push(PostingDraft {
            account_id: acct.id,
            account_path: acct.path,
            account_type: acct.account_type,
            account_currency: acct.currency_code,
            currency_code: currency_meta.code,
            amount_minor,
            memo: line.memo.trim().to_string(),
        });
    }

    validate_split_postings(&drafts)?;
    Ok(drafts)
}

fn parse_positive_expression_minor(
    expression: &str,
    exponent: u8,
    label: &str,
) -> Result<i64, FinncaError> {
    validate_custom_exponent(exponent)?;
    let value = evaluate_expression(expression)?;
    if value <= Decimal::ZERO {
        return Err(FinncaError::InvalidAmount {
            input: expression.to_string(),
            reason: format!("{label} amount must be greater than zero"),
        });
    }
    let minor = parse_decimal_to_minor(&value.to_string(), exponent)?;
    if minor <= 0 {
        return Err(FinncaError::InvalidAmount {
            input: expression.to_string(),
            reason: format!("{label} amount must be greater than zero"),
        });
    }
    validate_safe_js_minor(minor, expression)
}

pub(super) struct PreservedFxRef {
    account_id: String,
    currency_code: String,
    amount_minor: i64,
    fx_rate_id: String,
    used: bool,
}

pub(super) fn load_existing_posting_fx_refs(
    tx: &Transaction<'_>,
    entry_id: &str,
) -> Result<Vec<PreservedFxRef>, FinncaError> {
    let mut stmt = tx
        .prepare(
            "SELECT account_id, currency_code, amount_minor, fx_rate_id
             FROM postings
             WHERE entry_id = ?1 AND fx_rate_id IS NOT NULL
             ORDER BY sort_order ASC, id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to load existing posting FX refs", &err))?;

    let rows = stmt
        .query_map(params![entry_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to query existing posting FX refs", &err))?;

    let mut out = Vec::new();
    for row_res in rows {
        let (account_id, currency_code, amount_minor, fx_rate_id) = row_res
            .map_err(|err| map_sqlite_error("failed to read existing posting FX ref", &err))?;
        out.push(PreservedFxRef {
            account_id,
            currency_code,
            amount_minor,
            fx_rate_id,
            used: false,
        });
    }
    Ok(out)
}

fn insert_split_postings(
    tx: &Transaction<'_>,
    entry_id: &str,
    drafts: &[PostingDraft],
) -> Result<(), FinncaError> {
    insert_split_postings_preserving(tx, entry_id, drafts, &mut [])
}

pub(super) fn insert_split_postings_preserving(
    tx: &Transaction<'_>,
    entry_id: &str,
    drafts: &[PostingDraft],
    preserved_fx: &mut [PreservedFxRef],
) -> Result<(), FinncaError> {
    let keep_fx_links = !preserved_fx.is_empty()
        && drafts
            .iter()
            .map(|d| d.currency_code.as_str())
            .collect::<HashSet<_>>()
            .len()
            >= 2;

    let mut stmt = tx
        .prepare(
            "INSERT INTO postings
                (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id, reconcile_state, reconciliation_id, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare split posting insert", &err))?;

    for (idx, draft) in drafts.iter().enumerate() {
        let order_i64 = i64::try_from(idx).map_err(|err| FinncaError::StorageError {
            message: format!("posting sort_order exceeds i64: {err}"),
        })?;
        let fx_rate_id = if keep_fx_links {
            preserved_fx
                .iter_mut()
                .find(|item| {
                    !item.used
                        && item.account_id == draft.account_id
                        && item.currency_code == draft.currency_code
                        && item.amount_minor == draft.amount_minor
                })
                .map(|found| {
                    found.used = true;
                    found.fx_rate_id.as_str()
                })
        } else {
            None
        };
        stmt.execute(params![
            Uuid::now_v7().to_string(),
            entry_id,
            draft.account_id,
            draft.currency_code,
            draft.amount_minor,
            draft.memo,
            fx_rate_id,
            ReconcileState::Uncleared.as_str(),
            order_i64,
        ])
        .map_err(|err| map_sqlite_error("failed to insert split posting", &err))?;
    }

    Ok(())
}

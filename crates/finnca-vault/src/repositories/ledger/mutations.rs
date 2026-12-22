//! Transactional quick/split entry creation, updates, reversals, bulk edits, and deletions.

use std::collections::HashSet;

use chrono::{NaiveDate, Utc};
use finnca_core::{
    AccountType, FinncaError, JournalStatus, PostingDraft, QuickAccountRef, QuickCompileInput,
    ReconcileState, build_storno_reversal, compile_quick_entry, ensure_date_unlocked,
    ensure_entry_mutable, evaluate_expression, parse_decimal_to_minor, validate_custom_exponent,
    validate_safe_js_minor, validate_split_postings,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use rust_decimal::Decimal;
use serde_json::json;
use uuid::Uuid;

use crate::settings::{AccountingPolicy, EntryMode, load_settings};

use super::super::audit::{record_audit_event, record_audit_log};
use super::super::tags::{load_tags_for_entry, sync_entry_tags};
use super::super::{
    CurrencyMeta, account_type_from_str, ensure_trading_fx_account, lookup_currency,
    map_sqlite_error, normalize_optional, verify_entry_balanced_in_db,
};
use super::{
    CreateQuickEntryInput, CreateSplitEntryInput, EntryHeaderRow, LedgerEntryDetail,
    ReverseEntryInput, SplitLineInput, UpdateEntryInput, entry_has_reconciled_postings, get_entry,
    load_entry_header, load_stored_posting_refs, query_entry_account_ids,
};

/// Atomically creates a two-account quick journal entry (same-currency or 4-leg Selinger FX).
///
/// # Errors
///
/// Returns [`FinncaError::LockedPeriod`] if `StrictAudit` blocks `entry_date`,
/// [`FinncaError::AccountNotFound`] or [`FinncaError::AccountArchived`] on invalid accounts,
/// [`FinncaError::CurrencyNotFound`] or [`FinncaError::CurrencyMismatch`] on invalid currencies,
/// [`FinncaError::InvalidExpression`], [`FinncaError::InvalidAmount`], or [`FinncaError::InvalidFxRate`],
/// or [`FinncaError::UnbalancedJournal`] / [`FinncaError::StorageError`] on persistence failures.
pub fn create_quick_entry(
    conn: &mut Connection,
    input: CreateQuickEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let entry_id = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start quick entry transaction", &err))?;

        let entry_id = create_quick_entry_in_tx(&tx, input)?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit quick entry transaction", &err))?;
        entry_id
    };

    get_entry(conn, &entry_id)
}

pub(crate) fn create_quick_entry_in_tx(
    tx: &Transaction<'_>,
    input: CreateQuickEntryInput,
) -> Result<String, FinncaError> {
    let fingerprint = canonical_fingerprint(&[
        "quick",
        &format!("{:?}", input.kind),
        input.entry_date.trim(),
        input.description.trim(),
        input.payee.trim(),
        &input.from_account_id,
        &input.to_account_id,
        input.amount_expression.trim(),
        input.currency_code.as_deref().unwrap_or(""),
        input.target_amount_expression.as_deref().unwrap_or(""),
        input.fx_rate_decimal.as_deref().unwrap_or(""),
        &sorted_tag_fingerprint(&input.tags),
        if input.save_as_draft {
            "draft"
        } else {
            "posted"
        },
        input.reference_no.as_deref().unwrap_or(""),
    ]);

    let CreateQuickEntryInput {
        kind,
        entry_date,
        description,
        payee,
        from_account_id,
        to_account_id,
        amount_expression,
        currency_code,
        target_amount_expression,
        fx_rate_decimal,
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

    let from_account = load_quick_account_ref(tx, &from_account_id)?;
    let to_account = load_quick_account_ref(tx, &to_account_id)?;
    if !kind.allows(from_account.account_type, to_account.account_type) {
        return Err(FinncaError::QuickEntryKindMismatch {
            kind,
            from_account_type: from_account.account_type,
            to_account_type: to_account.account_type,
        });
    }

    let (source_meta, target_meta) = resolve_quick_currencies(
        tx,
        &from_account,
        &to_account,
        currency_code.as_deref(),
        &settings.base_currency,
    )?;

    let compiled = compile_quick_entry(QuickCompileInput {
        from_account,
        to_account,
        amount_expression,
        source_currency: source_meta.code,
        source_exponent: source_meta.exponent,
        target_currency: target_meta.code,
        target_exponent: target_meta.exponent,
        target_amount_expression,
        fx_rate_decimal,
        memo: String::new(),
    })?;

    persist_compiled_quick_entry_in_tx(
        tx,
        &compiled,
        &PersistQuickEntryMeta {
            entry_date: &entry_date,
            description: &description,
            payee: &payee,
            tags: &tags,
            save_as_draft,
            reference_no: reference_no.as_deref(),
            idempotency_key: norm_idempotency.as_deref(),
            request_fingerprint: Some(&fingerprint),
        },
    )
}

pub(crate) struct PersistQuickEntryMeta<'a> {
    pub(crate) entry_date: &'a str,
    pub(crate) description: &'a str,
    pub(crate) payee: &'a str,
    pub(crate) tags: &'a [String],
    pub(crate) save_as_draft: bool,
    pub(crate) reference_no: Option<&'a str>,
    pub(crate) idempotency_key: Option<&'a str>,
    pub(crate) request_fingerprint: Option<&'a str>,
}

pub(crate) fn resolve_quick_currencies(
    conn: &Connection,
    from_account: &QuickAccountRef,
    to_account: &QuickAccountRef,
    explicit_currency: Option<&str>,
    base_currency: &str,
) -> Result<(CurrencyMeta, CurrencyMeta), FinncaError> {
    let explicit_meta = match normalize_optional(explicit_currency) {
        Some(code) => Some(lookup_currency(conn, code)?),
        None => None,
    };

    if let (Some(acct_ccy), Some(explicit)) = (
        from_account.currency_code.as_deref(),
        explicit_meta.as_ref(),
    ) && acct_ccy != explicit.code
    {
        return Err(FinncaError::CurrencyMismatch {
            account_path: from_account.path.clone(),
            expected: acct_ccy.to_string(),
            actual: explicit.code.clone(),
        });
    }

    let source_meta = match explicit_meta {
        Some(meta) if from_account.currency_code.is_none() => meta,
        _ => {
            let raw_source_ccy = from_account
                .currency_code
                .as_deref()
                .or(to_account.currency_code.as_deref())
                .unwrap_or(base_currency);
            lookup_currency(conn, raw_source_ccy)?
        }
    };

    let raw_target_ccy = to_account
        .currency_code
        .as_deref()
        .unwrap_or(&source_meta.code);
    let target_meta = lookup_currency(conn, raw_target_ccy)?;

    Ok((source_meta, target_meta))
}

pub(crate) fn persist_compiled_quick_entry_in_tx(
    tx: &Transaction<'_>,
    compiled: &finnca_core::CompiledJournal,
    meta: &PersistQuickEntryMeta<'_>,
) -> Result<String, FinncaError> {
    let settings = load_settings(tx)?;
    let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;
    ensure_date_unlocked(
        meta.entry_date,
        settings.lock_before_date.as_deref(),
        strict_audit,
    )?;

    let entry_id = Uuid::now_v7().to_string();
    let fx_rate_id = insert_quick_fx_rate(tx, compiled.fx_rate.as_ref(), meta.entry_date)?;
    let now_iso = Utc::now().to_rfc3339();

    insert_journal_entry_header(
        tx,
        &NewEntryHeader {
            id: &entry_id,
            entry_date: meta.entry_date,
            description: meta.description.trim(),
            payee: meta.payee.trim(),
            entry_mode: EntryMode::Quick,
            reference_no: normalize_optional(meta.reference_no).unwrap_or(""),
            reversal_of_id: None,
            idempotency_key: meta.idempotency_key,
            request_fingerprint: meta.request_fingerprint,
            timestamp: &now_iso,
        },
    )?;

    insert_quick_postings(tx, &entry_id, &compiled.postings, fx_rate_id.as_deref())?;
    sync_entry_tags(tx, &entry_id, meta.tags)?;
    verify_entry_balanced_in_db(tx, &entry_id)?;
    if !meta.save_as_draft {
        post_entry_in_tx(tx, &entry_id, &now_iso)?;
    }
    record_entry_created_audit(
        tx,
        &entry_id,
        meta.entry_date,
        if meta.save_as_draft {
            "Draft"
        } else {
            "Posted"
        },
    )?;

    Ok(entry_id)
}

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
    let now_iso = Utc::now().to_rfc3339();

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

/// Atomically updates an editable journal entry's metadata, postings, and tags.
///
/// # Errors
///
/// Returns [`FinncaError::EntryNotFound`] if `input.id` does not exist,
/// [`FinncaError::ImmutableEntry`] if policy or reconciled status blocks mutation,
/// [`FinncaError::LockedPeriod`] if `StrictAudit` blocks original or target date, or
/// validation / balance / storage errors from split line resolution.
pub fn update_entry(
    conn: &mut Connection,
    input: UpdateEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let UpdateEntryInput {
        id,
        entry_date,
        description,
        payee,
        reference_no,
        lines,
        tags,
    } = input;

    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start update_entry transaction", &err))?;

        let settings = load_settings(&tx)?;
        let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;

        let existing = load_entry_header(&tx, &id)?;
        ensure_header_mutable(&tx, &existing, strict_audit)?;
        ensure_date_unlocked(
            &existing.entry_date,
            settings.lock_before_date.as_deref(),
            strict_audit,
        )?;
        ensure_date_unlocked(
            &entry_date,
            settings.lock_before_date.as_deref(),
            strict_audit,
        )?;
        let before_snapshot = load_entry_audit_snapshot(&tx, &id)?;

        let drafts = resolve_split_lines(&tx, &lines)?;
        let preserved = load_existing_posting_states(&tx, &id)?;
        let next_mode = derive_entry_mode_for_update(&drafts, existing.entry_mode);

        tx.execute("DELETE FROM postings WHERE entry_id = ?1", params![id])
            .map_err(|err| map_sqlite_error("failed to clear existing postings on update", &err))?;

        insert_split_postings_preserving(&tx, &id, &drafts, &preserved)?;
        if next_mode != existing.entry_mode || entry_date != existing.entry_date {
            sync_transaction_fx_dates(&tx, &id, &entry_date)?;
        }
        prune_orphaned_transaction_fx_rates(&tx)?;
        sync_entry_tags(&tx, &id, &tags)?;

        let now_iso = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE journal_entries
             SET entry_date = ?1,
                 description = ?2,
                 payee = ?3,
                 reference_no = ?4,
                 entry_mode = ?5,
                 updated_at = ?6
             WHERE id = ?7",
            params![
                entry_date,
                description.trim(),
                payee.trim(),
                reference_no.trim(),
                next_mode.as_str(),
                now_iso,
                id,
            ],
        )
        .map_err(|err| map_sqlite_error("failed to update journal entry header", &err))?;

        verify_entry_balanced_in_db(&tx, &id)?;
        let after_snapshot = load_entry_audit_snapshot(&tx, &id)?;
        record_audit_event(
            &tx,
            "entry.update",
            "journal_entry",
            &id,
            &format!("Updated entry '{id}' ({entry_date})"),
            Some(&before_snapshot),
            Some(&after_snapshot),
            None,
        )?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit update_entry transaction", &err))?;
    }

    get_entry(conn, &id)
}

/// Creates a linked mirror storno reversal entry for a `Posted` entry and marks the original `Reversed`.
///
/// # Errors
///
/// Returns [`FinncaError::EntryNotFound`] if `input.entry_id` does not exist,
/// [`FinncaError::LockedPeriod`] if `StrictAudit` blocks `reversal_date`,
/// [`FinncaError::ImmutableEntry`] if the entry is `Draft`, already `Reversed`, or already has a reversal,
/// or [`FinncaError::InvalidAmount`] / [`FinncaError::UnbalancedJournal`] / [`FinncaError::StorageError`].
pub fn reverse_entry(
    conn: &mut Connection,
    input: ReverseEntryInput,
) -> Result<LedgerEntryDetail, FinncaError> {
    let ReverseEntryInput {
        entry_id,
        reversal_date,
        description,
    } = input;

    let reversal_id = Uuid::now_v7().to_string();

    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start reverse_entry transaction", &err))?;

        let settings = load_settings(&tx)?;
        let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;
        ensure_date_unlocked(
            &reversal_date,
            settings.lock_before_date.as_deref(),
            strict_audit,
        )?;

        let original = load_entry_header(&tx, &entry_id)?;
        if original.status != JournalStatus::Posted {
            return Err(FinncaError::ImmutableEntry { entry_id });
        }
        ensure_reversal_date_after_original(&reversal_date, &original.entry_date)?;
        if entry_has_reconciled_postings(&tx, &entry_id)? {
            return Err(FinncaError::ImmutableEntry { entry_id });
        }
        ensure_reversal_open_after_reconciliation(&tx, &entry_id, &reversal_date)?;
        let already_reversed: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM journal_entries WHERE reversal_of_id = ?1)",
                params![entry_id],
                |row| row.get(0),
            )
            .map_err(|err| map_sqlite_error("failed to check existing reversal entry", &err))?;
        if already_reversed {
            return Err(FinncaError::ImmutableEntry { entry_id });
        }

        let stored_postings = load_stored_posting_refs(&tx, &entry_id)?;
        let reversed_postings =
            build_storno_reversal(original.status, &stored_postings, &entry_id)?;
        let before_snapshot = load_entry_audit_snapshot(&tx, &entry_id)?;

        let reversal_desc = normalize_optional(description.as_deref()).map_or_else(
            || {
                if original.description.is_empty() {
                    "Storno reversal".to_string()
                } else {
                    format!("Reversal: {}", original.description)
                }
            },
            str::to_string,
        );

        let now_iso = Utc::now().to_rfc3339();
        insert_journal_entry_header(
            &tx,
            &NewEntryHeader {
                id: &reversal_id,
                entry_date: &reversal_date,
                description: &reversal_desc,
                payee: &original.payee,
                entry_mode: original.entry_mode,
                reference_no: &original.reference_no,
                reversal_of_id: Some(&entry_id),
                idempotency_key: None,
                request_fingerprint: None,
                timestamp: &now_iso,
            },
        )?;

        insert_reversal_postings(&tx, &reversal_id, &reversed_postings)?;

        verify_entry_balanced_in_db(&tx, &reversal_id)?;
        post_entry_in_tx(&tx, &reversal_id, &now_iso)?;

        tx.execute(
            "UPDATE journal_entries SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![JournalStatus::Reversed.as_str(), now_iso, entry_id],
        )
        .map_err(|err| map_sqlite_error("failed to mark original entry as Reversed", &err))?;

        let after_snapshot = load_entry_audit_snapshot(&tx, &reversal_id)?;
        record_audit_event(
            &tx,
            "entry.reverse",
            "journal_entry",
            &entry_id,
            &format!("Reversed entry '{entry_id}' via storno '{reversal_id}' ({reversal_date})"),
            Some(&before_snapshot),
            Some(&after_snapshot),
            None,
        )?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit reverse_entry transaction", &err))?;
    }

    get_entry(conn, &reversal_id)
}

fn insert_reversal_postings(
    tx: &Transaction<'_>,
    reversal_id: &str,
    reversed_postings: &[finnca_core::ReversedPosting],
) -> Result<(), FinncaError> {
    let mut stmt = tx
        .prepare(
            "INSERT INTO postings
                (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id, reconcile_state, reconciliation_id, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare reversal posting insert", &err))?;

    for line in reversed_postings {
        stmt.execute(params![
            Uuid::now_v7().to_string(),
            reversal_id,
            line.account_id,
            line.currency_code,
            line.amount_minor,
            line.memo,
            line.fx_rate_id,
            ReconcileState::Uncleared.as_str(),
            i64::from(line.sort_order),
        ])
        .map_err(|err| map_sqlite_error("failed to insert reversal posting", &err))?;
    }
    Ok(())
}

/// Transitions a balanced `Draft` journal entry to `Posted`.
///
/// # Errors
///
/// Returns [`FinncaError::EntryNotFound`] if `entry_id` does not exist,
/// [`FinncaError::ImmutableEntry`] if the entry is not a `Draft`,
/// [`FinncaError::LockedPeriod`] if `StrictAudit` blocks the entry date, or
/// [`FinncaError::InvalidAmount`] / [`FinncaError::UnbalancedJournal`] / [`FinncaError::StorageError`].
pub fn post_draft_entry(
    conn: &mut Connection,
    entry_id: &str,
) -> Result<LedgerEntryDetail, FinncaError> {
    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                map_sqlite_error("failed to start post_draft_entry transaction", &err)
            })?;

        let header = load_entry_header(&tx, entry_id)?;
        if header.status != JournalStatus::Draft {
            return Err(FinncaError::ImmutableEntry {
                entry_id: entry_id.to_string(),
            });
        }

        let settings = load_settings(&tx)?;
        let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;
        ensure_date_unlocked(
            &header.entry_date,
            settings.lock_before_date.as_deref(),
            strict_audit,
        )?;

        verify_entry_balanced_in_db(&tx, entry_id)?;
        let before_snapshot = load_entry_audit_snapshot(&tx, entry_id)?;

        let now_iso = Utc::now().to_rfc3339();
        post_entry_in_tx(&tx, entry_id, &now_iso)?;
        let after_snapshot = load_entry_audit_snapshot(&tx, entry_id)?;
        record_audit_event(
            &tx,
            "entry.post_draft",
            "journal_entry",
            entry_id,
            &format!("Posted draft entry '{entry_id}'"),
            Some(&before_snapshot),
            Some(&after_snapshot),
            None,
        )?;

        tx.commit().map_err(|err| {
            map_sqlite_error("failed to commit post_draft_entry transaction", &err)
        })?;
    }

    get_entry(conn, entry_id)
}

/// Toggles postings between `Uncleared` and `Cleared`, returning deduplicated affected `account_id`s.
///
/// # Errors
///
/// Returns [`FinncaError::ImmutableEntry`] if `target_state == ReconcileState::Reconciled` or any
/// targeted posting is already `Reconciled`, or [`FinncaError::StorageError`] if a posting does not
/// exist or database operations fail.
pub fn update_posting_reconcile_state(
    conn: &mut Connection,
    posting_ids: &[String],
    target_state: ReconcileState,
) -> Result<Vec<String>, FinncaError> {
    if target_state == ReconcileState::Reconciled {
        return Err(FinncaError::ImmutableEntry {
            entry_id: posting_ids.first().cloned().unwrap_or_default(),
        });
    }

    if posting_ids.is_empty() {
        return Ok(Vec::new());
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| {
            map_sqlite_error("failed to start posting reconcile update transaction", &err)
        })?;

    let mut select_stmt = tx
        .prepare(
            "SELECT p.entry_id, p.account_id, p.reconcile_state, je.status
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE p.id = ?1",
        )
        .map_err(|err| map_sqlite_error("failed to prepare posting reconcile lookup", &err))?;
    let mut update_stmt = tx
        .prepare("UPDATE postings SET reconcile_state = ?1 WHERE id = ?2")
        .map_err(|err| map_sqlite_error("failed to prepare posting reconcile update", &err))?;

    let mut seen_accounts = HashSet::new();
    let mut affected_accounts = Vec::new();

    for posting_id in posting_ids {
        let row_opt: Option<(String, String, String, String)> = select_stmt
            .query_row(params![posting_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .optional()
            .map_err(|err| map_sqlite_error("failed to query posting reconcile state", &err))?;

        let Some((entry_id, account_id, current_raw, status_raw)) = row_opt else {
            return Err(FinncaError::StorageError {
                message: format!("Posting not found: {posting_id}"),
            });
        };

        let status = JournalStatus::from_str_db(&status_raw)?;
        if status != JournalStatus::Posted {
            return Err(FinncaError::ImmutableEntry {
                entry_id: entry_id.clone(),
            });
        }

        let current_state = ReconcileState::from_str_db(&current_raw)?;
        if current_state == ReconcileState::Reconciled {
            return Err(FinncaError::ImmutableEntry {
                entry_id: entry_id.clone(),
            });
        }
        if current_state == target_state {
            if seen_accounts.insert(account_id.clone()) {
                affected_accounts.push(account_id);
            }
            continue;
        }

        update_stmt
            .execute(params![target_state.as_str(), posting_id])
            .map_err(|err| map_sqlite_error("failed to update posting reconcile state", &err))?;

        record_audit_event(
            &tx,
            "posting.reconcile_state",
            "posting",
            posting_id,
            &format!(
                "Changed posting '{posting_id}' reconciliation state from {} to {}",
                current_state.as_str(),
                target_state.as_str()
            ),
            Some(&json!({
                "entryId": entry_id,
                "accountId": account_id,
                "reconcileState": current_state.as_str(),
            })),
            Some(&json!({
                "entryId": entry_id,
                "accountId": account_id,
                "reconcileState": target_state.as_str(),
            })),
            None,
        )?;

        if seen_accounts.insert(account_id.clone()) {
            affected_accounts.push(account_id);
        }
    }

    drop(select_stmt);
    drop(update_stmt);

    tx.commit().map_err(|err| {
        map_sqlite_error(
            "failed to commit posting reconcile update transaction",
            &err,
        )
    })?;

    Ok(affected_accounts)
}

/// Deletes an editable journal entry (cascading `postings` and `entry_tags`) and returns affected `account_id`s.
///
/// # Errors
///
/// Returns [`FinncaError::EntryNotFound`] if `entry_id` does not exist,
/// [`FinncaError::ImmutableEntry`] if policy or reconciled state blocks deletion, or
/// [`FinncaError::StorageError`] if database operations fail.
pub fn delete_entry(conn: &mut Connection, entry_id: &str) -> Result<Vec<String>, FinncaError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to start delete_entry transaction", &err))?;

    let settings = load_settings(&tx)?;
    let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;

    let existing = load_entry_header(&tx, entry_id)?;
    ensure_header_mutable(&tx, &existing, strict_audit)?;
    ensure_date_unlocked(
        &existing.entry_date,
        settings.lock_before_date.as_deref(),
        strict_audit,
    )?;
    let before_snapshot = load_entry_audit_snapshot(&tx, entry_id)?;

    let affected_accounts = query_entry_account_ids(&tx, entry_id)?;

    tx.execute(
        "DELETE FROM journal_entries WHERE id = ?1",
        params![entry_id],
    )
    .map_err(|err| map_sqlite_error("failed to delete journal entry", &err))?;
    prune_orphaned_transaction_fx_rates(&tx)?;
    record_audit_event(
        &tx,
        "entry.delete",
        "journal_entry",
        entry_id,
        &format!("Deleted entry '{entry_id}' ({})", existing.entry_date),
        Some(&before_snapshot),
        None,
        None,
    )?;

    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit delete_entry transaction", &err))?;

    Ok(affected_accounts)
}

/// Atomically posts multiple `Draft` journal entries in a single transaction, returning impacted account IDs.
///
/// # Errors
///
/// Returns [`FinncaError::EntryNotFound`], [`FinncaError::ImmutableEntry`],
/// [`FinncaError::LockedPeriod`], or balance/storage errors; rolls back all on failure.
pub fn bulk_post_drafts(
    conn: &mut Connection,
    entry_ids: &[String],
) -> Result<Vec<String>, FinncaError> {
    if entry_ids.is_empty() {
        return Ok(Vec::new());
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to start bulk_post_drafts transaction", &err))?;
    let settings = load_settings(&tx)?;
    let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;
    let now_iso = Utc::now().to_rfc3339();

    let mut seen = HashSet::new();
    let mut affected = Vec::new();
    let mut count = 0_usize;

    for raw_id in entry_ids {
        let entry_id = raw_id.trim();
        if entry_id.is_empty() || !seen.insert(entry_id.to_string()) {
            continue;
        }
        let header = load_entry_header(&tx, entry_id)?;
        if header.status != JournalStatus::Draft {
            return Err(FinncaError::ImmutableEntry {
                entry_id: entry_id.to_string(),
            });
        }
        ensure_date_unlocked(
            &header.entry_date,
            settings.lock_before_date.as_deref(),
            strict_audit,
        )?;
        verify_entry_balanced_in_db(&tx, entry_id)?;
        post_entry_in_tx(&tx, entry_id, &now_iso)?;

        for acct_id in query_entry_account_ids(&tx, entry_id)? {
            if !affected.contains(&acct_id) {
                affected.push(acct_id);
            }
        }
        count += 1;
    }

    if count > 0 {
        record_audit_log(
            &tx,
            "entry.bulk_post",
            "journal_entry",
            "bulk",
            &format!("Posted {count} draft entries in bulk"),
        )?;
    }

    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit bulk_post_drafts transaction", &err))?;
    Ok(affected)
}

/// Atomically adds or replaces tags across multiple journal entries, returning impacted account IDs.
///
/// # Errors
///
/// Returns [`FinncaError::EntryNotFound`], [`FinncaError::ImmutableEntry`], or storage errors.
pub fn bulk_tag_entries(
    conn: &mut Connection,
    entry_ids: &[String],
    tag_names: &[String],
    replace_existing: bool,
) -> Result<Vec<String>, FinncaError> {
    if entry_ids.is_empty() {
        return Ok(Vec::new());
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to start bulk_tag_entries transaction", &err))?;
    let settings = load_settings(&tx)?;
    let strict_audit = settings.accounting_policy == AccountingPolicy::StrictAudit;

    let mut seen = HashSet::new();
    let mut affected = Vec::new();
    let mut count = 0_usize;

    for raw_id in entry_ids {
        let entry_id = raw_id.trim();
        if entry_id.is_empty() || !seen.insert(entry_id.to_string()) {
            continue;
        }
        let header = load_entry_header(&tx, entry_id)?;
        if strict_audit && header.status != JournalStatus::Draft {
            return Err(FinncaError::ImmutableEntry {
                entry_id: entry_id.to_string(),
            });
        }
        let merged = if replace_existing {
            tag_names.to_vec()
        } else {
            let mut existing_tags: Vec<String> = load_tags_for_entry(&tx, entry_id)?
                .into_iter()
                .map(|t| t.name)
                .collect();
            existing_tags.extend(tag_names.iter().cloned());
            existing_tags
        };
        sync_entry_tags(&tx, entry_id, &merged)?;
        for acct_id in query_entry_account_ids(&tx, entry_id)? {
            if !affected.contains(&acct_id) {
                affected.push(acct_id);
            }
        }
        count += 1;
    }

    if count > 0 {
        record_audit_log(
            &tx,
            "entry.bulk_tag",
            "journal_entry",
            "bulk",
            &format!("Updated tags on {count} entries"),
        )?;
    }

    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit bulk_tag_entries transaction", &err))?;
    Ok(affected)
}

fn lookup_idempotent_entry(
    conn: &Connection,
    idempotency_key: &str,
) -> Result<Option<(String, Option<String>)>, FinncaError> {
    conn.query_row(
        "SELECT id, request_fingerprint FROM journal_entries WHERE idempotency_key = ?1",
        params![idempotency_key],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|err| map_sqlite_error("failed to check entry idempotency key", &err))
}

fn canonical_fingerprint(fields: &[&str]) -> String {
    let mut out = String::new();
    for field in fields {
        out.push_str(&field.len().to_string());
        out.push(':');
        out.push_str(field);
        out.push('\u{1f}');
    }
    out
}

fn sorted_tag_fingerprint(tags: &[String]) -> String {
    let mut sorted = tags.to_vec();
    sorted.sort();
    sorted.join("\u{1e}")
}

fn verify_idempotent_replay(
    existing: (String, Option<String>),
    fingerprint: &str,
    idempotency_key: &str,
) -> Result<String, FinncaError> {
    let (existing_id, stored_fingerprint) = existing;
    if let Some(stored) = stored_fingerprint
        && stored != fingerprint
    {
        return Err(FinncaError::StorageError {
            message: format!(
                "idempotency key '{idempotency_key}' was already used for a different request"
            ),
        });
    }
    Ok(existing_id)
}

pub(crate) fn load_quick_account_ref(
    conn: &Connection,
    account_id: &str,
) -> Result<QuickAccountRef, FinncaError> {
    let row_opt: Option<(String, String, String, Option<String>, i64, i64)> = conn
        .query_row(
            "SELECT id, path, account_type, currency_code, is_archived, is_placeholder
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
        .map_err(|err| map_sqlite_error("failed to load quick entry account", &err))?;

    let Some((id, path, type_raw, currency_code, is_archived, is_placeholder)) = row_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };

    if is_placeholder != 0 {
        return Err(FinncaError::InvalidAccountPath {
            path,
            reason: "placeholder group accounts cannot receive direct postings".to_string(),
        });
    }

    Ok(QuickAccountRef {
        id,
        path,
        account_type: account_type_from_str(&type_raw)?,
        currency_code,
        is_archived: is_archived != 0,
    })
}

fn resolve_split_lines(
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

struct NewEntryHeader<'a> {
    id: &'a str,
    entry_date: &'a str,
    description: &'a str,
    payee: &'a str,
    entry_mode: EntryMode,
    reference_no: &'a str,
    reversal_of_id: Option<&'a str>,
    idempotency_key: Option<&'a str>,
    request_fingerprint: Option<&'a str>,
    timestamp: &'a str,
}

fn insert_journal_entry_header(
    tx: &Transaction<'_>,
    header: &NewEntryHeader<'_>,
) -> Result<(), FinncaError> {
    tx.execute(
        "INSERT INTO journal_entries
            (id, entry_date, description, payee, status, entry_mode, reference_no, reversal_of_id, idempotency_key, request_fingerprint, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'Draft', ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![
            header.id,
            header.entry_date,
            header.description,
            header.payee,
            header.entry_mode.as_str(),
            header.reference_no,
            header.reversal_of_id,
            header.idempotency_key,
            header.request_fingerprint,
            header.timestamp,
        ],
    )
    .map_err(|err| map_sqlite_error("failed to insert journal entry header", &err))?;
    Ok(())
}

pub(crate) fn post_entry_in_tx(
    tx: &Transaction<'_>,
    entry_id: &str,
    timestamp: &str,
) -> Result<(), FinncaError> {
    super::valuation::persist_missing_posting_valuations(tx, entry_id)?;
    tx.execute(
        "UPDATE journal_entries SET status = 'Posted', updated_at = ?1 WHERE id = ?2 AND status = 'Draft'",
        params![timestamp, entry_id],
    )
    .map_err(|err| map_sqlite_error("failed to transition draft entry to Posted", &err))?;
    Ok(())
}

fn record_entry_created_audit(
    tx: &Transaction<'_>,
    entry_id: &str,
    entry_date: &str,
    status: &str,
) -> Result<(), FinncaError> {
    let snapshot = load_entry_audit_snapshot(tx, entry_id)?;
    record_audit_event(
        tx,
        "entry.create",
        "journal_entry",
        entry_id,
        &format!("Created {status} entry '{entry_id}' ({entry_date})"),
        None,
        Some(&snapshot),
        None,
    )
}

fn load_entry_audit_snapshot(
    conn: &Connection,
    entry_id: &str,
) -> Result<serde_json::Value, FinncaError> {
    let row: Option<(String, String, String, String, String, Option<String>)> = conn
        .query_row(
            "SELECT entry_date, description, payee, status, entry_mode, reversal_of_id
             FROM journal_entries
             WHERE id = ?1",
            params![entry_id],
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
        .map_err(|err| map_sqlite_error("failed to load entry audit snapshot", &err))?;
    let Some((entry_date, description, payee, status, entry_mode, reversal_of_id)) = row else {
        return Ok(json!({ "id": entry_id, "deleted": true }));
    };
    let posting_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM postings WHERE entry_id = ?1",
            params![entry_id],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to count postings for audit snapshot", &err))?;
    Ok(json!({
        "id": entry_id,
        "entryDate": entry_date,
        "description": description,
        "payee": payee,
        "status": status,
        "entryMode": entry_mode,
        "reversalOfId": reversal_of_id,
        "postingCount": posting_count,
    }))
}

fn ensure_reversal_open_after_reconciliation(
    conn: &Connection,
    entry_id: &str,
    reversal_date: &str,
) -> Result<(), FinncaError> {
    let latest: Option<String> = conn
        .query_row(
            "SELECT MAX(r.statement_date)
             FROM reconciliations r
             JOIN postings p ON p.account_id = r.account_id
             WHERE p.entry_id = ?1
               AND r.voided_at IS NULL",
            params![entry_id],
            |row| row.get(0),
        )
        .map_err(|err| {
            map_sqlite_error("failed to query reconciliation cutoff for reversal", &err)
        })?;
    let Some(last_date) = latest else {
        return Ok(());
    };
    if reversal_date <= last_date.as_str() {
        let last = NaiveDate::parse_from_str(&last_date, "%Y-%m-%d").map_err(|err| {
            FinncaError::StorageError {
                message: format!("invalid reconciled date '{last_date}': {err}"),
            }
        })?;
        let next_day = last
            .succ_opt()
            .ok_or_else(|| FinncaError::StorageError {
                message: format!("reconciled date overflow: {last_date}"),
            })?
            .format("%Y-%m-%d")
            .to_string();
        return Err(FinncaError::LockedPeriod {
            entry_date: reversal_date.to_string(),
            lock_before_date: next_day,
        });
    }
    Ok(())
}

fn ensure_reversal_date_after_original(
    reversal_date: &str,
    original_date: &str,
) -> Result<(), FinncaError> {
    if reversal_date < original_date {
        return Err(FinncaError::InvalidAmount {
            input: reversal_date.to_string(),
            reason: format!("reversal date cannot precede the original entry date {original_date}"),
        });
    }
    Ok(())
}

fn ensure_header_mutable(
    tx: &Transaction<'_>,
    existing: &EntryHeaderRow,
    strict_audit: bool,
) -> Result<(), FinncaError> {
    if existing.reversal_of_id.is_some() {
        return Err(FinncaError::ImmutableEntry {
            entry_id: existing.id.clone(),
        });
    }
    let has_reconciled = entry_has_reconciled_postings(tx, &existing.id)?;
    ensure_entry_mutable(existing.status, has_reconciled, strict_audit, &existing.id)
}

fn insert_quick_fx_rate(
    tx: &Transaction<'_>,
    fx_rate: Option<&finnca_core::FxRateDraft>,
    observed_at: &str,
) -> Result<Option<String>, FinncaError> {
    let Some(fx) = fx_rate else {
        return Ok(None);
    };

    let fx_id = Uuid::now_v7().to_string();
    tx.execute(
        "INSERT INTO fx_rates (id, from_currency, to_currency, rate_decimal, rate_type, observed_at, source)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'transaction')",
        params![
            fx_id,
            fx.from_currency,
            fx.to_currency,
            fx.rate_decimal,
            fx.rate_type.as_str(),
            observed_at,
        ],
    )
    .map_err(|err| map_sqlite_error("failed to persist executed FX rate snapshot", &err))?;

    Ok(Some(fx_id))
}

fn prune_orphaned_transaction_fx_rates(tx: &Transaction<'_>) -> Result<(), FinncaError> {
    tx.execute(
        "DELETE FROM fx_rates
         WHERE source = 'transaction'
           AND NOT EXISTS (SELECT 1 FROM postings p WHERE p.fx_rate_id = fx_rates.id)",
        [],
    )
    .map_err(|err| map_sqlite_error("failed to prune orphaned transaction FX rates", &err))?;
    Ok(())
}

fn insert_quick_postings(
    tx: &Transaction<'_>,
    entry_id: &str,
    postings: &[finnca_core::CompiledPosting],
    fx_rate_id: Option<&str>,
) -> Result<(), FinncaError> {
    let mut posting_stmt = tx
        .prepare(
            "INSERT INTO postings
                (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id, reconcile_state, reconciliation_id, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare quick posting insert", &err))?;

    for (idx, posting) in postings.iter().enumerate() {
        let resolved_account_id = if let Some(ref account_id) = posting.account_id {
            account_id.clone()
        } else if let Some(ref trading_ccy) = posting.trading_currency {
            ensure_trading_fx_account(tx, trading_ccy)?
        } else {
            return Err(FinncaError::StorageError {
                message: "compiled posting missing both account_id and trading_currency"
                    .to_string(),
            });
        };
        let order_i64 = i64::try_from(idx).map_err(|err| FinncaError::StorageError {
            message: format!("posting sort_order exceeds i64: {err}"),
        })?;
        let linked_fx = if posting.uses_fx_rate {
            fx_rate_id
        } else {
            None
        };

        posting_stmt
            .execute(params![
                Uuid::now_v7().to_string(),
                entry_id,
                resolved_account_id,
                posting.currency_code,
                posting.amount_minor,
                posting.memo,
                linked_fx,
                ReconcileState::Uncleared.as_str(),
                order_i64,
            ])
            .map_err(|err| map_sqlite_error("failed to insert quick posting", &err))?;
    }

    Ok(())
}

struct PreservedPostingState {
    account_id: String,
    currency_code: String,
    amount_minor: i64,
    fx_rate_id: Option<String>,
    reconcile_state: ReconcileState,
    used: bool,
}

fn load_existing_posting_states(
    tx: &Transaction<'_>,
    entry_id: &str,
) -> Result<Vec<PreservedPostingState>, FinncaError> {
    let mut stmt = tx
        .prepare(
            "SELECT account_id, currency_code, amount_minor, fx_rate_id, reconcile_state
             FROM postings
             WHERE entry_id = ?1
             ORDER BY sort_order ASC, id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to load existing posting states", &err))?;

    let rows = stmt
        .query_map(params![entry_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to query existing posting states", &err))?;

    let mut out = Vec::new();
    for row_res in rows {
        let (account_id, currency_code, amount_minor, fx_rate_id, rec_raw) = row_res
            .map_err(|err| map_sqlite_error("failed to read existing posting state", &err))?;
        out.push(PreservedPostingState {
            account_id,
            currency_code,
            amount_minor,
            fx_rate_id,
            reconcile_state: ReconcileState::from_str_db(&rec_raw)?,
            used: false,
        });
    }
    Ok(out)
}

fn derive_entry_mode_for_update(drafts: &[PostingDraft], existing: EntryMode) -> EntryMode {
    let trading_count = drafts
        .iter()
        .filter(|d| d.account_type == AccountType::Trading)
        .count();
    if (drafts.len() == 2 && trading_count == 0) || (drafts.len() == 4 && trading_count == 2) {
        existing
    } else {
        EntryMode::Split
    }
}

fn sync_transaction_fx_dates(
    tx: &Transaction<'_>,
    entry_id: &str,
    entry_date: &str,
) -> Result<(), FinncaError> {
    tx.execute(
        "UPDATE fx_rates
         SET observed_at = ?1
         WHERE source = 'transaction'
           AND id IN (SELECT DISTINCT fx_rate_id FROM postings WHERE entry_id = ?2 AND fx_rate_id IS NOT NULL)",
        params![entry_date, entry_id],
    )
    .map_err(|err| map_sqlite_error("failed to sync updated entry FX rate date", &err))?;
    Ok(())
}

fn insert_split_postings(
    tx: &Transaction<'_>,
    entry_id: &str,
    drafts: &[PostingDraft],
) -> Result<(), FinncaError> {
    insert_split_postings_preserving(tx, entry_id, drafts, &[])
}

fn insert_split_postings_preserving(
    tx: &Transaction<'_>,
    entry_id: &str,
    drafts: &[PostingDraft],
    preserved_src: &[PreservedPostingState],
) -> Result<(), FinncaError> {
    let preserve_fx = drafts
        .iter()
        .map(|d| d.currency_code.as_str())
        .collect::<HashSet<_>>()
        .len()
        >= 2;
    let mut pool: Vec<(String, String, i64, Option<String>, ReconcileState, bool)> = preserved_src
        .iter()
        .map(|p| {
            (
                p.account_id.clone(),
                p.currency_code.clone(),
                p.amount_minor,
                if preserve_fx {
                    p.fx_rate_id.clone()
                } else {
                    None
                },
                p.reconcile_state,
                p.used,
            )
        })
        .collect();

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
        let matched = pool.iter_mut().find(|item| {
            !item.5
                && item.0 == draft.account_id
                && item.1 == draft.currency_code
                && item.2 == draft.amount_minor
        });
        let (fx_rate_id, rec_state) = if let Some(found) = matched {
            found.5 = true;
            (found.3.clone(), found.4)
        } else {
            (None, ReconcileState::Uncleared)
        };
        stmt.execute(params![
            Uuid::now_v7().to_string(),
            entry_id,
            draft.account_id,
            draft.currency_code,
            draft.amount_minor,
            draft.memo,
            fx_rate_id,
            rec_state.as_str(),
            order_i64,
        ])
        .map_err(|err| map_sqlite_error("failed to insert split posting", &err))?;
    }

    Ok(())
}

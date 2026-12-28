//! Draft journal entry updates, posting transitions, and deletions.

use finnca_core::{AccountType, FinncaError, JournalStatus, PostingDraft, ensure_date_unlocked};
use rusqlite::{Connection, Transaction, TransactionBehavior, params};

use crate::repositories::audit::record_audit_event;
use crate::repositories::ledger::{
    LedgerEntryDetail, UpdateEntryInput, get_entry, load_entry_header, query_entry_account_ids,
};
use crate::repositories::tags::sync_entry_tags;
use crate::repositories::{map_sqlite_error, verify_entry_balanced_in_db};
use crate::settings::{AccountingPolicy, EntryMode, load_settings};
use crate::time::utc_now_iso;

use super::split::{
    insert_split_postings_preserving, load_existing_posting_fx_refs, resolve_split_lines,
};
use super::{
    ensure_header_mutable, load_entry_audit_snapshot, post_entry_in_tx,
    prune_orphaned_transaction_fx_rates,
};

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
        let mut preserved_fx = load_existing_posting_fx_refs(&tx, &id)?;
        let next_mode = derive_entry_mode_for_update(&drafts, existing.entry_mode);

        tx.execute("DELETE FROM postings WHERE entry_id = ?1", params![id])
            .map_err(|err| map_sqlite_error("failed to clear existing postings on update", &err))?;

        insert_split_postings_preserving(&tx, &id, &drafts, &mut preserved_fx)?;
        if next_mode != existing.entry_mode || entry_date != existing.entry_date {
            sync_transaction_fx_dates(&tx, &id, &entry_date)?;
        }
        prune_orphaned_transaction_fx_rates(&tx)?;
        sync_entry_tags(&tx, &id, &tags)?;

        let now_iso = utc_now_iso();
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

        let now_iso = utc_now_iso();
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

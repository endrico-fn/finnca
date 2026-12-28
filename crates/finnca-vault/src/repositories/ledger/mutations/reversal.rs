//! Storno reversal creation for immutable posted journal entries.

use finnca_core::{
    FinncaError, JournalStatus, ReconcileState, build_storno_reversal, ensure_date_unlocked,
};
use rusqlite::{Connection, Transaction, TransactionBehavior, params};
use uuid::Uuid;

use crate::repositories::audit::record_audit_event;
use crate::repositories::ledger::{
    LedgerEntryDetail, ReverseEntryInput, entry_has_reconciled_postings, get_entry,
    load_entry_header, load_stored_posting_refs,
};
use crate::repositories::{map_sqlite_error, normalize_optional, verify_entry_balanced_in_db};
use crate::settings::{AccountingPolicy, load_settings};
use crate::time::{parse_date, utc_now_iso};

use super::{
    NewEntryHeader, insert_journal_entry_header, load_entry_audit_snapshot, post_entry_in_tx,
};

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
        let original_valuations = load_posting_valuations(&tx, &entry_id)?;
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

        let now_iso = utc_now_iso();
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

        insert_reversal_postings(&tx, &reversal_id, &reversed_postings, &original_valuations)?;
        // Copy entry tags onto the storno mirror so tag-filtered reports net to zero cleanly.
        tx.execute(
            "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id)
             SELECT ?1, tag_id FROM entry_tags WHERE entry_id = ?2",
            params![reversal_id, entry_id],
        )
        .map_err(|err| map_sqlite_error("failed to copy tags to reversal entry", &err))?;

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

type StoredValuationSnapshot = (Option<i64>, Option<String>, Option<String>, Option<String>);

fn load_posting_valuations(
    tx: &Transaction<'_>,
    entry_id: &str,
) -> Result<Vec<StoredValuationSnapshot>, FinncaError> {
    let mut stmt = tx
        .prepare(
            "SELECT base_amount_minor, base_currency_code, fx_rate_type, fx_rate_decimal
             FROM postings
             WHERE entry_id = ?1
             ORDER BY sort_order ASC, id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare posting valuations query", &err))?;
    let rows = stmt
        .query_map(params![entry_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute posting valuations query", &err))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| map_sqlite_error("failed to read posting valuation", &err))?);
    }
    Ok(out)
}

fn insert_reversal_postings(
    tx: &Transaction<'_>,
    reversal_id: &str,
    reversed_postings: &[finnca_core::ReversedPosting],
    original_valuations: &[StoredValuationSnapshot],
) -> Result<(), FinncaError> {
    let mut stmt = tx
        .prepare(
            "INSERT INTO postings
                (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id,
                 reconcile_state, reconciliation_id, sort_order,
                 base_amount_minor, base_currency_code, fx_rate_type, fx_rate_decimal)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11, ?12, ?13)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare reversal posting insert", &err))?;

    for (idx, line) in reversed_postings.iter().enumerate() {
        let (neg_base, base_ccy, rate_type, rate_decimal) =
            if let Some((Some(orig_base), base_ccy, rate_type, rate_decimal)) =
                original_valuations.get(idx)
            {
                let negated =
                    orig_base
                        .checked_neg()
                        .ok_or_else(|| FinncaError::InvalidAmount {
                            input: orig_base.to_string(),
                            reason: "reversal base valuation overflowed i64".to_string(),
                        })?;
                (
                    Some(negated),
                    base_ccy.as_deref(),
                    rate_type.as_deref(),
                    rate_decimal.as_deref(),
                )
            } else {
                (None, None, None, None)
            };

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
            neg_base,
            base_ccy,
            rate_type,
            rate_decimal,
        ])
        .map_err(|err| map_sqlite_error("failed to insert reversal posting", &err))?;
    }
    Ok(())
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
        let last = parse_date(&last_date)?;
        let next_day = last
            .tomorrow()
            .map_err(|_| FinncaError::StorageError {
                message: format!("reconciled date overflow: {last_date}"),
            })?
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

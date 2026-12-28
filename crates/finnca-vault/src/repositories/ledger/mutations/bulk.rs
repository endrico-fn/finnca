//! Bulk draft posting, bulk tagging, and posting reconciliation state transitions.

use std::collections::HashSet;

use finnca_core::{FinncaError, JournalStatus, ReconcileState, ensure_date_unlocked};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::json;

use crate::repositories::audit::{record_audit_event, record_audit_log};
use crate::repositories::ledger::{load_entry_header, query_entry_account_ids};
use crate::repositories::tags::{load_tags_for_entry, sync_entry_tags};
use crate::repositories::{map_sqlite_error, verify_entry_balanced_in_db};
use crate::settings::{AccountingPolicy, load_settings};
use crate::time::utc_now_iso;

use super::post_entry_in_tx;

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
        if status == JournalStatus::Draft {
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
    let now_iso = utc_now_iso();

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
        ensure_date_unlocked(
            &header.entry_date,
            settings.lock_before_date.as_deref(),
            strict_audit,
        )?;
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

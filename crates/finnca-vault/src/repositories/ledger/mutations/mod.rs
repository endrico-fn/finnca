//! Transactional quick/split entry creation, updates, reversals, bulk edits, and deletions.

mod bulk;
mod quick;
mod reversal;
mod split;
mod update;

pub use bulk::{bulk_post_drafts, bulk_tag_entries, update_posting_reconcile_state};
pub use quick::create_quick_entry;
pub(crate) use quick::{
    PersistQuickEntryMeta, create_quick_entry_in_tx, load_quick_account_ref,
    persist_compiled_quick_entry_in_tx,
};
pub use reversal::reverse_entry;
pub use split::create_split_entry;
pub(crate) use split::create_split_entry_in_tx;
pub use update::{delete_entry, post_draft_entry, update_entry};

use finnca_core::{FinncaError, ensure_entry_mutable};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::json;

use crate::repositories::audit::record_audit_event;
use crate::repositories::ledger::valuation::persist_missing_posting_valuations;
use crate::repositories::ledger::{EntryHeaderRow, entry_has_reconciled_postings};
use crate::repositories::map_sqlite_error;
use crate::settings::EntryMode;

pub(super) fn lookup_idempotent_entry(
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

pub(super) fn canonical_fingerprint(fields: &[&str]) -> String {
    let mut out = String::new();
    for field in fields {
        out.push_str(&field.len().to_string());
        out.push(':');
        out.push_str(field);
        out.push('\u{1f}');
    }
    out
}

pub(super) fn sorted_tag_fingerprint(tags: &[String]) -> String {
    let mut sorted = tags.to_vec();
    sorted.sort();
    sorted.join("\u{1e}")
}

pub(super) fn verify_idempotent_replay(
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

pub(super) struct NewEntryHeader<'a> {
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

pub(super) fn insert_journal_entry_header(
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
    persist_missing_posting_valuations(tx, entry_id)?;
    tx.execute(
        "UPDATE journal_entries SET status = 'Posted', updated_at = ?1 WHERE id = ?2 AND status = 'Draft'",
        params![timestamp, entry_id],
    )
    .map_err(|err| map_sqlite_error("failed to transition draft entry to Posted", &err))?;
    Ok(())
}

pub(super) fn record_entry_created_audit(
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

pub(super) fn load_entry_audit_snapshot(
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

pub(super) fn ensure_header_mutable(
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

pub(super) fn prune_orphaned_transaction_fx_rates(tx: &Transaction<'_>) -> Result<(), FinncaError> {
    tx.execute(
        "DELETE FROM fx_rates
         WHERE source = 'transaction'
           AND NOT EXISTS (SELECT 1 FROM postings p WHERE p.fx_rate_id = fx_rates.id)",
        [],
    )
    .map_err(|err| map_sqlite_error("failed to prune orphaned transaction FX rates", &err))?;
    Ok(())
}

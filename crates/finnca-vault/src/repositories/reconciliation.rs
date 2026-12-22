//! Statement-level reconciliation session queries and atomic posting locking.

use std::collections::HashSet;

use chrono::Utc;
use finnca_core::{
    FinncaError, JournalStatus, ReconcileState, ensure_date_unlocked, evaluate_expression,
    parse_decimal_to_minor, validate_iso_date, validate_safe_js_minor,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::settings::{AccountingPolicy, load_settings};

use super::audit::record_audit_event;
use super::{
    CurrencyMeta, checked_add_i64, checked_sub_i64, lookup_currency, map_sqlite_error,
    parse_count_u32, parse_exponent_i64,
};

/// Unreconciled (`Uncleared` or `Cleared`) non-`Draft` posting candidate for statement reconciliation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReconciliationCandidatePosting {
    /// Unique posting identifier (`UUID v7`).
    pub posting_id: String,
    /// Parent journal entry identifier.
    pub entry_id: String,
    /// Parent entry date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Entry description.
    pub description: String,
    /// Entry payee.
    pub payee: String,
    /// Line-level memo.
    pub memo: String,
    /// Currency code of the reconciled account.
    pub currency_code: String,
    /// Currency display symbol.
    pub symbol: String,
    /// Minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Signed minor-unit posting amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Current reconciliation state (`Uncleared` or `Cleared`).
    pub reconcile_state: ReconcileState,
}

/// Active statement reconciliation workspace state for a single-currency account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReconciliationSession {
    /// Reconciled account identifier.
    pub account_id: String,
    /// Display account path.
    pub account_path: String,
    /// Fixed currency code of the account.
    pub currency_code: String,
    /// Display symbol of `currency_code`.
    pub symbol: String,
    /// Minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Statement date of the most recent completed reconciliation, if any.
    pub last_reconciled_date: Option<String>,
    /// Cumulative signed sum of all `Reconciled` non-`Draft` postings on this account.
    pub last_reconciled_balance_minor: i64,
    /// Cumulative signed sum of all `Cleared` candidate postings on this account.
    pub cleared_balance_minor: i64,
    /// All non-`Draft` postings on this account not yet `Reconciled`.
    pub candidate_postings: Vec<ReconciliationCandidatePosting>,
}

/// Input payload for atomically completing and locking a statement reconciliation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CompleteReconciliationInput {
    /// Target single-currency account identifier.
    pub account_id: String,
    /// Ending statement cutoff date (`YYYY-MM-DD`).
    pub statement_date: String,
    /// Arithmetic or decimal expression for the target ending statement balance.
    pub statement_balance_expression: String,
    /// Selected candidate posting IDs to mark `Reconciled`.
    pub posting_ids: Vec<String>,
}

/// Persisted statement reconciliation audit record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReconciliationRecord {
    /// Unique reconciliation identifier (`UUID v7`).
    pub id: String,
    /// Reconciled account identifier.
    pub account_id: String,
    /// Statement cutoff date (`YYYY-MM-DD`).
    pub statement_date: String,
    /// Verified statement ending balance in minor units.
    pub statement_balance_minor: i64,
    /// RFC-3339 completion timestamp.
    pub reconciled_at: String,
    /// Number of postings locked under this reconciliation.
    pub posting_count: u32,
}

struct ReconcilableAccount {
    path: String,
    currency: CurrencyMeta,
}

/// Loads the statement reconciliation session for a single-currency account.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `account_id` does not exist,
/// [`FinncaError::InvalidAccountPath`] if the account is system-managed,
/// [`FinncaError::CurrencyMismatch`] if the account is multi-currency,
/// or [`FinncaError::StorageError`] / [`FinncaError::InvalidAmount`] on DB or overflow errors.
pub fn get_reconciliation_session(
    conn: &Connection,
    account_id: &str,
) -> Result<ReconciliationSession, FinncaError> {
    let acct = load_reconcilable_account(conn, account_id)?;

    let last_reconciled_date: Option<String> = conn
        .query_row(
            "SELECT statement_date
             FROM reconciliations
             WHERE account_id = ?1
               AND voided_at IS NULL
             ORDER BY statement_date DESC, reconciled_at DESC, id DESC
             LIMIT 1",
            params![account_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to query last reconciliation date", &err))?;

    let last_reconciled_balance_minor = query_reconciled_balance_minor(conn, account_id)?;
    let candidate_postings = load_candidate_postings(conn, account_id, &acct.currency)?;

    let mut cleared_balance_minor = 0_i64;
    for posting in &candidate_postings {
        if posting.reconcile_state == ReconcileState::Cleared {
            cleared_balance_minor = checked_add_i64(
                cleared_balance_minor,
                posting.amount_minor,
                "cleared reconciliation balance",
            )?;
        }
    }

    Ok(ReconciliationSession {
        account_id: account_id.to_string(),
        account_path: acct.path,
        currency_code: acct.currency.code,
        symbol: acct.currency.symbol,
        exponent: acct.currency.exponent,
        last_reconciled_date,
        last_reconciled_balance_minor,
        cleared_balance_minor,
        candidate_postings,
    })
}

/// Atomically verifies `last_reconciled_balance + sum(posting_ids) == statement_balance`,
/// inserts a `reconciliations` audit record, and permanently marks selected postings `Reconciled`.
///
/// # Errors
///
/// Returns [`FinncaError::UnbalancedJournal`] if the selected balance differs from the statement
/// balance, [`FinncaError::ImmutableEntry`] if any selected posting is a `Draft` or already
/// `Reconciled`, [`FinncaError::AccountNotFound`] / [`FinncaError::CurrencyMismatch`] if the
/// account is invalid or multi-currency, or [`FinncaError::StorageError`] on SQLite failures.
#[allow(clippy::too_many_lines)]
pub fn complete_reconciliation(
    conn: &mut Connection,
    input: CompleteReconciliationInput,
) -> Result<ReconciliationRecord, FinncaError> {
    let statement_date = input.statement_date.trim().to_string();
    validate_iso_date(&statement_date)?;

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| {
            map_sqlite_error("failed to start complete_reconciliation transaction", &err)
        })?;

    let settings = load_settings(&tx)?;
    ensure_date_unlocked(
        &statement_date,
        settings.lock_before_date.as_deref(),
        settings.accounting_policy == AccountingPolicy::StrictAudit,
    )?;

    let acct = load_reconcilable_account(&tx, &input.account_id)?;
    let last_statement_date: Option<String> = tx
        .query_row(
            "SELECT MAX(statement_date)
             FROM reconciliations
             WHERE account_id = ?1
               AND voided_at IS NULL",
            params![input.account_id],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to query latest reconciliation date", &err))?;
    if let Some(last_date) = last_statement_date
        && statement_date <= last_date
    {
        return Err(FinncaError::ReconciliationDateNotIncreasing {
            account_path: acct.path,
            last_statement_date: last_date,
            statement_date,
        });
    }
    let evaluated = evaluate_expression(&input.statement_balance_expression)?;
    let statement_balance_minor =
        parse_decimal_to_minor(&evaluated.to_string(), acct.currency.exponent)?;
    let _ = validate_safe_js_minor(statement_balance_minor, &input.statement_balance_expression)?;

    let last_reconciled_balance_minor = query_reconciled_balance_minor(&tx, &input.account_id)?;
    let (unique_posting_ids, selected_sum) = collect_and_sum_selected_postings(
        &tx,
        &input.account_id,
        &acct,
        &statement_date,
        &input.posting_ids,
    )?;

    let selected_balance_minor = checked_add_i64(
        last_reconciled_balance_minor,
        selected_sum,
        "selected reconciliation ending balance",
    )?;
    let delta_minor = checked_sub_i64(
        selected_balance_minor,
        statement_balance_minor,
        "reconciliation difference",
    )?;
    if delta_minor != 0 {
        return Err(FinncaError::UnbalancedJournal {
            currency: acct.currency.code,
            delta_minor,
        });
    }

    let rec_id = Uuid::now_v7().to_string();
    let reconciled_at = Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO reconciliations (id, account_id, statement_date, statement_balance_minor, reconciled_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            rec_id,
            input.account_id,
            statement_date,
            statement_balance_minor,
            reconciled_at,
        ],
    )
    .map_err(|err| map_sqlite_error("failed to insert reconciliation record", &err))?;

    lock_reconciled_postings(&tx, &rec_id, &unique_posting_ids)?;

    let posting_count =
        u32::try_from(unique_posting_ids.len()).map_err(|err| FinncaError::StorageError {
            message: format!("reconciliation posting count exceeds u32: {err}"),
        })?;

    record_audit_event(
        &tx,
        "reconciliation.complete",
        "reconciliation",
        &rec_id,
        &format!(
            "Completed reconciliation for account '{}' through {statement_date} ({} postings, balance {} minor)",
            input.account_id, posting_count, statement_balance_minor
        ),
        None,
        Some(&json!({
            "id": rec_id,
            "accountId": input.account_id,
            "statementDate": statement_date,
            "statementBalanceMinor": statement_balance_minor,
            "postingIds": unique_posting_ids,
            "postingCount": posting_count,
        })),
        None,
    )?;

    tx.commit().map_err(|err| {
        map_sqlite_error("failed to commit complete_reconciliation transaction", &err)
    })?;

    Ok(ReconciliationRecord {
        id: rec_id,
        account_id: input.account_id,
        statement_date,
        statement_balance_minor,
        reconciled_at,
        posting_count,
    })
}

fn collect_and_sum_selected_postings(
    tx: &rusqlite::Transaction<'_>,
    account_id: &str,
    acct: &ReconcilableAccount,
    statement_date: &str,
    posting_ids: &[String],
) -> Result<(Vec<String>, i64), FinncaError> {
    let mut seen_postings = HashSet::new();
    let mut unique_posting_ids = Vec::with_capacity(posting_ids.len());
    for pid in posting_ids {
        if seen_postings.insert(pid.clone()) {
            unique_posting_ids.push(pid.clone());
        }
    }

    let mut lookup_stmt = tx
        .prepare(
            "SELECT p.account_id, p.currency_code, p.amount_minor, p.reconcile_state, je.status, p.entry_id, je.entry_date
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE p.id = ?1",
        )
        .map_err(|err| {
            map_sqlite_error("failed to prepare reconciliation posting lookup", &err)
        })?;

    let mut selected_sum = 0_i64;
    for posting_id in &unique_posting_ids {
        let row_opt: Option<(String, String, i64, String, String, String, String)> = lookup_stmt
            .query_row(params![posting_id], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            })
            .optional()
            .map_err(|err| map_sqlite_error("failed to query reconciliation posting", &err))?;

        let Some((p_acct_id, p_ccy, amount_minor, rec_raw, status_raw, entry_id, entry_date)) =
            row_opt
        else {
            return Err(FinncaError::StorageError {
                message: format!("Posting not found: {posting_id}"),
            });
        };

        if p_acct_id != account_id {
            return Err(FinncaError::StorageError {
                message: format!(
                    "Posting '{posting_id}' does not belong to account '{account_id}'"
                ),
            });
        }
        if entry_date.as_str() > statement_date {
            return Err(FinncaError::StorageError {
                message: format!(
                    "Posting '{posting_id}' ({entry_date}) is dated after statement date '{statement_date}'"
                ),
            });
        }
        if p_ccy != acct.currency.code {
            return Err(FinncaError::CurrencyMismatch {
                account_path: acct.path.clone(),
                expected: acct.currency.code.clone(),
                actual: p_ccy,
            });
        }

        let status = JournalStatus::from_str_db(&status_raw)?;
        let reconcile_state = ReconcileState::from_str_db(&rec_raw)?;
        if status == JournalStatus::Draft || reconcile_state == ReconcileState::Reconciled {
            return Err(FinncaError::ImmutableEntry { entry_id });
        }

        selected_sum = checked_add_i64(
            selected_sum,
            amount_minor,
            "selected reconciliation postings",
        )?;
    }

    Ok((unique_posting_ids, selected_sum))
}

fn lock_reconciled_postings(
    tx: &rusqlite::Transaction<'_>,
    rec_id: &str,
    posting_ids: &[String],
) -> Result<(), FinncaError> {
    let mut update_stmt = tx
        .prepare(
            "UPDATE postings
             SET pre_reconciliation_state = reconcile_state,
                 reconcile_state = 'Reconciled',
                 reconciliation_id = ?1
             WHERE id = ?2",
        )
        .map_err(|err| map_sqlite_error("failed to prepare posting reconciliation lock", &err))?;

    for posting_id in posting_ids {
        update_stmt
            .execute(params![rec_id, posting_id])
            .map_err(|err| map_sqlite_error("failed to lock reconciled posting", &err))?;
    }
    Ok(())
}

/// Lists historical statement reconciliations for `account_id`, newest first.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `account_id` does not exist, or
/// [`FinncaError::StorageError`] on query failures.
pub fn list_reconciliations(
    conn: &Connection,
    account_id: &str,
) -> Result<Vec<ReconciliationRecord>, FinncaError> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM accounts WHERE id = ?1)",
            params![account_id],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to verify account existence", &err))?;
    if !exists {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    }

    let mut stmt = conn
        .prepare(
            "SELECT r.id, r.account_id, r.statement_date, r.statement_balance_minor, r.reconciled_at,
                    (SELECT COUNT(*) FROM postings p WHERE p.reconciliation_id = r.id)
             FROM reconciliations r
             WHERE r.account_id = ?1
               AND r.voided_at IS NULL
             ORDER BY r.statement_date DESC, r.reconciled_at DESC, r.id DESC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare reconciliations query", &err))?;

    let rows = stmt
        .query_map(params![account_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute reconciliations query", &err))?;

    let mut records = Vec::new();
    for row_res in rows {
        let (id, acct_id, statement_date, statement_balance_minor, reconciled_at, count_i64) =
            row_res.map_err(|err| map_sqlite_error("failed to read reconciliation row", &err))?;
        let posting_count = parse_count_u32("reconciliation postings", count_i64)?;
        records.push(ReconciliationRecord {
            id,
            account_id: acct_id,
            statement_date,
            statement_balance_minor,
            reconciled_at,
            posting_count,
        });
    }
    Ok(records)
}

/// Unlocks postings from a completed reconciliation session and deletes the session record.
///
/// Only permitted when `accounting_policy` is `FlexiblePersonal`.
///
/// # Errors
///
/// Returns [`FinncaError::ImmutableEntry`] in `StrictAudit` mode, or [`FinncaError::StorageError`]
/// if `reconciliation_id` is missing or database updates fail.
#[allow(clippy::too_many_lines)]
pub fn undo_reconciliation(
    conn: &mut Connection,
    reconciliation_id: &str,
) -> Result<u32, FinncaError> {
    let id = reconciliation_id.trim();
    if id.is_empty() {
        return Err(FinncaError::StorageError {
            message: "reconciliation_id cannot be empty".to_string(),
        });
    }

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to start undo_reconciliation transaction", &err))?;

    let settings = load_settings(&tx)?;
    if settings.accounting_policy == AccountingPolicy::StrictAudit {
        return Err(FinncaError::ImmutableEntry {
            entry_id: id.to_string(),
        });
    }

    let record: Option<(String, String, i64, Option<String>)> = tx
        .query_row(
            "SELECT account_id, statement_date, statement_balance_minor, voided_at
             FROM reconciliations
             WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to verify reconciliation record", &err))?;
    let Some((account_id, statement_date, statement_balance_minor, voided_at)) = record else {
        return Err(FinncaError::StorageError {
            message: format!("Reconciliation record not found: {id}"),
        });
    };
    if voided_at.is_some() {
        return Err(FinncaError::StorageError {
            message: format!("Reconciliation record is already voided: {id}"),
        });
    }
    ensure_date_unlocked(
        &statement_date,
        settings.lock_before_date.as_deref(),
        settings.accounting_policy == AccountingPolicy::StrictAudit,
    )?;

    let newer_exists: bool = tx
        .query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM reconciliations
                 WHERE account_id = ?1
                   AND voided_at IS NULL
                   AND (statement_date > ?2 OR (statement_date = ?2 AND id > ?3))
             )",
            params![account_id, statement_date, id],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to check newer reconciliation records", &err))?;
    if newer_exists {
        return Err(FinncaError::StorageError {
            message: format!(
                "Cannot undo reconciliation {id}: a newer reconciliation exists for this account"
            ),
        });
    }

    let unlocked = tx
        .execute(
            "UPDATE postings
             SET reconcile_state = COALESCE(pre_reconciliation_state, 'Cleared'),
                 pre_reconciliation_state = NULL,
                 reconciliation_id = NULL
             WHERE reconciliation_id = ?1",
            params![id],
        )
        .map_err(|err| map_sqlite_error("failed to revert reconciled postings", &err))?;

    let unlocked_count = u32::try_from(unlocked).map_err(|err| FinncaError::StorageError {
        message: format!("reverted posting count exceeds u32: {err}"),
    })?;
    let voided_at = Utc::now().to_rfc3339();
    let void_reason = "Undone via flexible accounting policy";
    tx.execute(
        "UPDATE reconciliations
         SET voided_at = ?1, void_reason = ?2
         WHERE id = ?3 AND voided_at IS NULL",
        params![voided_at, void_reason, id],
    )
    .map_err(|err| map_sqlite_error("failed to void reconciliation record", &err))?;

    record_audit_event(
        &tx,
        "reconciliation.undo",
        "reconciliation",
        id,
        &format!("Undid reconciliation '{id}' for account '{account_id}' through {statement_date}"),
        Some(&json!({
            "id": id,
            "accountId": account_id,
            "statementDate": statement_date,
            "statementBalanceMinor": statement_balance_minor,
            "voidedAt": null,
        })),
        Some(&json!({
            "id": id,
            "accountId": account_id,
            "statementDate": statement_date,
            "statementBalanceMinor": statement_balance_minor,
            "voidedAt": voided_at,
            "voidReason": void_reason,
            "unlockedPostingCount": unlocked_count,
        })),
        Some(void_reason),
    )?;

    tx.commit().map_err(|err| {
        map_sqlite_error("failed to commit undo_reconciliation transaction", &err)
    })?;

    Ok(unlocked_count)
}

fn load_reconcilable_account(
    conn: &Connection,
    account_id: &str,
) -> Result<ReconcilableAccount, FinncaError> {
    let row_opt: Option<(String, Option<String>, i64, i64)> = conn
        .query_row(
            "SELECT path, currency_code, is_system, is_placeholder FROM accounts WHERE id = ?1",
            params![account_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load account for reconciliation", &err))?;

    let Some((path, currency_opt, is_system_i64, is_placeholder_i64)) = row_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };

    if is_system_i64 != 0 {
        return Err(FinncaError::InvalidAccountPath {
            path,
            reason: "system-managed accounts cannot be reconciled".to_string(),
        });
    }
    if is_placeholder_i64 != 0 {
        return Err(FinncaError::InvalidAccountPath {
            path,
            reason: "placeholder group accounts cannot be reconciled".to_string(),
        });
    }

    let Some(code) = currency_opt else {
        return Err(FinncaError::CurrencyMismatch {
            account_path: path,
            expected: "single-currency account".to_string(),
            actual: "multi-currency".to_string(),
        });
    };

    let currency = lookup_currency(conn, &code)?;
    Ok(ReconcilableAccount { path, currency })
}

fn query_reconciled_balance_minor(conn: &Connection, account_id: &str) -> Result<i64, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.amount_minor
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE p.account_id = ?1
               AND je.status != 'Draft'
               AND p.reconcile_state = 'Reconciled'",
        )
        .map_err(|err| map_sqlite_error("failed to prepare reconciled balance query", &err))?;

    let rows = stmt
        .query_map(params![account_id], |row| row.get::<_, i64>(0))
        .map_err(|err| map_sqlite_error("failed to execute reconciled balance query", &err))?;

    let mut sum = 0_i64;
    for row_res in rows {
        let amt =
            row_res.map_err(|err| map_sqlite_error("failed to read reconciled amount", &err))?;
        sum = checked_add_i64(sum, amt, "reconciled account balance")?;
    }
    Ok(sum)
}

fn load_candidate_postings(
    conn: &Connection,
    account_id: &str,
    acct_currency: &CurrencyMeta,
) -> Result<Vec<ReconciliationCandidatePosting>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.entry_id, je.entry_date, je.description, je.payee, p.memo,
                    p.currency_code, c.symbol, c.exponent, p.amount_minor, p.reconcile_state
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE p.account_id = ?1
               AND je.status != 'Draft'
               AND p.reconcile_state != 'Reconciled'
             ORDER BY je.entry_date ASC, p.entry_id ASC, p.sort_order ASC, p.id ASC",
        )
        .map_err(|err| {
            map_sqlite_error("failed to prepare reconciliation candidates query", &err)
        })?;

    let rows = stmt
        .query_map(params![account_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, i64>(9)?,
                row.get::<_, String>(10)?,
            ))
        })
        .map_err(|err| {
            map_sqlite_error("failed to execute reconciliation candidates query", &err)
        })?;

    let mut candidates = Vec::new();
    for row_res in rows {
        let (
            posting_id,
            entry_id,
            entry_date,
            description,
            payee,
            memo,
            currency_code,
            symbol,
            exp_i64,
            amount_minor,
            rec_raw,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read candidate posting", &err))?;
        let exponent = parse_exponent_i64(&currency_code, exp_i64)?;
        if currency_code != acct_currency.code {
            return Err(FinncaError::CurrencyMismatch {
                account_path: account_id.to_string(),
                expected: acct_currency.code.clone(),
                actual: currency_code,
            });
        }
        let reconcile_state = ReconcileState::from_str_db(&rec_raw)?;
        candidates.push(ReconciliationCandidatePosting {
            posting_id,
            entry_id,
            entry_date,
            description,
            payee,
            memo,
            currency_code,
            symbol,
            exponent,
            amount_minor,
            reconcile_state,
        });
    }
    Ok(candidates)
}

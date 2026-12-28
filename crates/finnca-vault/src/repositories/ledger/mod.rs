//! Atomic double-entry ledger persistence, Selinger FX clearing, storno reversals, and queries.

mod mutations;
mod queries;
mod valuation;

pub use mutations::*;
pub use queries::*;

use std::collections::{HashMap, HashSet};

use finnca_core::{
    AccountType, FinncaError, FxRateType, JournalStatus, QuickEntryKind, ReconcileState,
    StoredPostingRef, validate_custom_exponent,
};
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde::{Deserialize, Serialize};

use crate::settings::EntryMode;

use super::tags::TagItem;
use super::{account_type_from_str, map_sqlite_error};

pub(super) const DEFAULT_QUERY_LIMIT: u32 = 100;
pub(super) const MAX_QUERY_LIMIT: u32 = 500;

/// Recorded foreign-exchange rate snapshot attached to a cross-currency posting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FxSnapshotInfo {
    /// Unique FX snapshot identifier (`UUID v7`).
    pub id: String,
    /// Source currency code.
    pub from_currency: String,
    /// Destination currency code.
    pub to_currency: String,
    /// Exact normalized decimal string representation of the rate.
    pub rate_decimal: String,
    /// Provenance classification (`Executed`, `Spot`, `Closing`, `Average`).
    pub rate_type: FxRateType,
    /// Effective date (`YYYY-MM-DD`) of the FX rate observation.
    pub observed_at: String,
}

/// Detailed ledger posting line item returned as part of [`LedgerEntryDetail`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PostingDetail {
    /// Unique posting identifier (`UUID v7`).
    pub id: String,
    /// Target account identifier.
    pub account_id: String,
    /// Colon-delimited display path of the account.
    pub account_path: String,
    /// Classification of the target account.
    pub account_type: AccountType,
    /// Whether the target account is system-managed (such as `Trading:FX:<CCY>`).
    pub is_system_account: bool,
    /// Posting currency code.
    pub currency_code: String,
    /// Display symbol of `currency_code`.
    pub symbol: String,
    /// Minor-unit decimal exponent (`0..=8`).
    pub exponent: u8,
    /// Signed minor-unit amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Line-level memo text.
    pub memo: String,
    /// Statement reconciliation state of this posting.
    pub reconcile_state: ReconcileState,
    /// Linked FX snapshot when part of a cross-currency transaction.
    pub fx_rate: Option<FxSnapshotInfo>,
    /// Deterministic zero-based line order within the parent entry.
    pub sort_order: i32,
}

/// Complete journal entry detail including all postings, FX snapshots, and tags.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntryDetail {
    /// Unique journal entry identifier (`UUID v7`).
    pub id: String,
    /// Accounting posting date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Entry description.
    pub description: String,
    /// Counterparty or merchant name.
    pub payee: String,
    /// Lifecycle status (`Draft`, `Posted`, `Reversed`).
    pub status: JournalStatus,
    /// Entry capture mode (`Quick` or `Split`).
    pub entry_mode: EntryMode,
    /// External reference or receipt identifier.
    pub reference_no: String,
    /// Identifier of the original entry if this entry is a storno reversal.
    pub reversal_of_id: Option<String>,
    /// Identifier of the reversal entry if this entry has been reversed.
    pub reversed_by_id: Option<String>,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
    /// RFC-3339 last-modification timestamp.
    pub updated_at: String,
    /// Sorted tags attached to this entry.
    pub tags: Vec<TagItem>,
    /// Ordered postings belonging to this entry.
    pub postings: Vec<PostingDetail>,
}

/// Summary row representation of a journal entry for ledger tables and pagination.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntryRow {
    /// Unique journal entry identifier.
    pub id: String,
    /// Accounting posting date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Entry description.
    pub description: String,
    /// Counterparty or merchant name.
    pub payee: String,
    /// Lifecycle status (`Draft`, `Posted`, `Reversed`).
    pub status: JournalStatus,
    /// Entry capture mode (`Quick` or `Split`).
    pub entry_mode: EntryMode,
    /// Distinct non-system account paths touched by this entry in posting order.
    pub account_paths: Vec<String>,
    /// Sorted tags attached to this entry.
    pub tags: Vec<TagItem>,
    /// Primary display currency code chosen deterministically from non-system postings.
    pub primary_currency: String,
    /// Display symbol of `primary_currency`.
    pub primary_symbol: String,
    /// Minor-unit exponent of `primary_currency`.
    pub primary_exponent: u8,
    /// Signed minor-unit amount of the primary display posting.
    pub primary_amount_minor: i64,
    /// Whether more than one distinct currency appears across this entry's postings.
    pub is_multi_currency: bool,
    /// Whether any posting of this entry is marked `Cleared`.
    pub has_cleared_postings: bool,
    /// Whether any posting of this entry is marked `Reconciled`.
    pub has_reconciled_postings: bool,
    /// Identifiers of all postings in this entry in `sort_order ASC` order.
    pub posting_ids: Vec<String>,
}

/// Multi-facet filter and pagination parameters for [`query_entries`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LedgerQueryFilter {
    /// Case-insensitive substring search across description, payee, reference, memo, and account path.
    pub search: Option<String>,
    /// Colon-delimited account path prefix (`exact` or `prefix:*` descendants).
    pub account_path_prefix: Option<String>,
    /// Filter entries touching at least one posting in this currency code.
    pub currency_code: Option<String>,
    /// Filter by journal entry lifecycle status.
    pub status: Option<JournalStatus>,
    /// Filter entries having at least one posting in this reconciliation state.
    pub reconcile_state: Option<ReconcileState>,
    /// Case-insensitive exact tag name filter.
    pub tag_name: Option<String>,
    /// Inclusive lower bound (`YYYY-MM-DD`) on `entry_date`.
    pub date_from: Option<String>,
    /// Inclusive upper bound (`YYYY-MM-DD`) on `entry_date`.
    pub date_to: Option<String>,
    /// Maximum number of rows to return (`0` defaults to `100`; clamped to `500`).
    pub limit: u32,
    /// Zero-based row offset for pagination.
    pub offset: u32,
}

/// Paginated ledger query result with total match count and live book-balance health.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LedgerQueryPage {
    /// Entry summary rows for the requested page.
    pub items: Vec<LedgerEntryRow>,
    /// Total matching entry count across all pages.
    pub total_count: u32,
    /// `true` when every non-`Draft` currency across the entire vault sums to zero.
    pub books_balanced: bool,
}

/// Input payload for [`create_quick_entry`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateQuickEntryInput {
    /// Quick entry semantic kind (`Expense`, `Income`, `Transfer`).
    pub kind: QuickEntryKind,
    /// Accounting posting date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Entry description.
    pub description: String,
    /// Counterparty or merchant name.
    pub payee: String,
    /// Source account identifier (credited `-amount`).
    pub from_account_id: String,
    /// Destination account identifier (debited `+amount`).
    pub to_account_id: String,
    /// Arithmetic or decimal expression for the source amount in major units.
    pub amount_expression: String,
    /// Optional source currency override for multi-currency source accounts.
    pub currency_code: Option<String>,
    /// Optional explicit destination amount expression for cross-currency entries.
    pub target_amount_expression: Option<String>,
    /// Optional explicit FX rate decimal string for cross-currency entries.
    pub fx_rate_decimal: Option<String>,
    /// Tag names to associate with this entry.
    pub tags: Vec<String>,
    /// Persist as `Draft` when `true`, or `Posted` when `false`.
    pub save_as_draft: bool,
    /// Optional external reference number.
    pub reference_no: Option<String>,
    /// Optional caller-supplied idempotency key to prevent duplicate booking on retries.
    pub idempotency_key: Option<String>,
}

/// Single posting line specification for split journal creation and editing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SplitLineInput {
    /// Target account identifier.
    pub account_id: String,
    /// Currency code of this posting line.
    pub currency_code: String,
    /// Positive arithmetic/decimal debit expression (`amount > 0`), mutually exclusive with `credit_expression`.
    pub debit_expression: Option<String>,
    /// Positive arithmetic/decimal credit expression (`amount < 0`), mutually exclusive with `debit_expression`.
    pub credit_expression: Option<String>,
    /// Line-level memo text.
    pub memo: String,
}

/// Input payload for [`create_split_entry`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateSplitEntryInput {
    /// Accounting posting date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Entry description.
    pub description: String,
    /// Counterparty or merchant name.
    pub payee: String,
    /// Two or more posting lines balancing to zero per currency.
    pub lines: Vec<SplitLineInput>,
    /// Tag names to associate with this entry.
    pub tags: Vec<String>,
    /// Persist as `Draft` when `true`, or `Posted` when `false`.
    pub save_as_draft: bool,
    /// Optional external reference number.
    pub reference_no: Option<String>,
    /// Optional caller-supplied idempotency key to prevent duplicate booking on retries.
    pub idempotency_key: Option<String>,
}

/// Input payload for [`update_entry`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEntryInput {
    /// Identifier of the journal entry to update.
    pub id: String,
    /// Updated accounting posting date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Updated entry description.
    pub description: String,
    /// Updated payee name.
    pub payee: String,
    /// Updated reference number.
    pub reference_no: String,
    /// Replacement posting lines balancing to zero per currency.
    pub lines: Vec<SplitLineInput>,
    /// Replacement tag names for this entry.
    pub tags: Vec<String>,
}

/// Input payload for [`reverse_entry`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReverseEntryInput {
    /// Identifier of the `Posted` entry to reverse via a linked storno entry.
    pub entry_id: String,
    /// Accounting date (`YYYY-MM-DD`) of the reversal entry.
    pub reversal_date: String,
    /// Optional override description for the reversal entry.
    pub description: Option<String>,
}

pub(super) struct EntryHeaderRow {
    pub(super) id: String,
    pub(super) entry_date: String,
    pub(super) description: String,
    pub(super) payee: String,
    pub(super) status: JournalStatus,
    pub(super) entry_mode: EntryMode,
    pub(super) reference_no: String,
    pub(super) reversal_of_id: Option<String>,
    pub(super) reversed_by_id: Option<String>,
    pub(super) created_at: String,
    pub(super) updated_at: String,
}

pub(super) struct EntrySummaryRow {
    pub(super) id: String,
    pub(super) entry_date: String,
    pub(super) description: String,
    pub(super) payee: String,
    pub(super) status: JournalStatus,
    pub(super) entry_mode: EntryMode,
}

/// Checks whether all non-`Draft` ledger postings sum to zero across every currency.
///
/// Returns `(drift_currencies.is_empty(), drift_currencies)`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if querying the `postings` or `journal_entries` tables fails.
pub fn check_books_balanced(conn: &Connection) -> Result<(bool, Vec<String>), FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.currency_code
             FROM postings p
             JOIN journal_entries e ON e.id = p.entry_id
             WHERE e.status != 'Draft'
             GROUP BY p.currency_code
             HAVING SUM(p.amount_minor) != 0
             ORDER BY p.currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare books balance query", &err))?;

    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|err| map_sqlite_error("failed to execute books balance query", &err))?;

    let mut drift = Vec::new();
    for row_res in rows {
        drift.push(row_res.map_err(|err| map_sqlite_error("failed to read drift currency", &err))?);
    }

    Ok((drift.is_empty(), drift))
}

pub(super) struct RawEntryHeader {
    pub(super) id: String,
    pub(super) entry_date: String,
    pub(super) description: String,
    pub(super) payee: String,
    pub(super) status_raw: String,
    pub(super) mode_raw: String,
    pub(super) reference_no: String,
    pub(super) reversal_of_id: Option<String>,
    pub(super) reversed_by_id: Option<String>,
    pub(super) created_at: String,
    pub(super) updated_at: String,
}

pub(super) fn load_entry_header(
    conn: &Connection,
    entry_id: &str,
) -> Result<EntryHeaderRow, FinncaError> {
    let raw_opt: Option<RawEntryHeader> = conn
        .query_row(
            "SELECT
                 je.id,
                 je.entry_date,
                 je.description,
                 je.payee,
                 je.status,
                 je.entry_mode,
                 je.reference_no,
                 je.reversal_of_id,
                 (SELECT rev.id FROM journal_entries rev WHERE rev.reversal_of_id = je.id LIMIT 1),
                 je.created_at,
                 je.updated_at
             FROM journal_entries je
             WHERE je.id = ?1",
            params![entry_id],
            |row| {
                Ok(RawEntryHeader {
                    id: row.get(0)?,
                    entry_date: row.get(1)?,
                    description: row.get(2)?,
                    payee: row.get(3)?,
                    status_raw: row.get(4)?,
                    mode_raw: row.get(5)?,
                    reference_no: row.get(6)?,
                    reversal_of_id: row.get(7)?,
                    reversed_by_id: row.get(8)?,
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load journal entry header", &err))?;

    let Some(raw) = raw_opt else {
        return Err(FinncaError::EntryNotFound {
            id: entry_id.to_string(),
        });
    };

    Ok(EntryHeaderRow {
        id: raw.id,
        entry_date: raw.entry_date,
        description: raw.description,
        payee: raw.payee,
        status: JournalStatus::from_str_db(&raw.status_raw)?,
        entry_mode: EntryMode::from_str_db(&raw.mode_raw)?,
        reference_no: raw.reference_no,
        reversal_of_id: raw.reversal_of_id,
        reversed_by_id: raw.reversed_by_id,
        created_at: raw.created_at,
        updated_at: raw.updated_at,
    })
}

pub(super) const POSTING_SELECT_COLUMNS: &str = "
    p.entry_id,
    p.id,
    p.account_id,
    a.path,
    a.account_type,
    a.is_system,
    p.currency_code,
    c.symbol,
    c.exponent,
    p.amount_minor,
    p.memo,
    p.reconcile_state,
    p.sort_order,
    fx.id,
    fx.from_currency,
    fx.to_currency,
    fx.rate_decimal,
    fx.rate_type,
    fx.observed_at";

pub(super) struct RawPostingRow {
    pub(super) entry_id: String,
    pub(super) id: String,
    pub(super) account_id: String,
    pub(super) account_path: String,
    pub(super) account_type_raw: String,
    pub(super) is_system_i64: i64,
    pub(super) currency_code: String,
    pub(super) symbol: String,
    pub(super) exponent_i64: i64,
    pub(super) amount_minor: i64,
    pub(super) memo: String,
    pub(super) reconcile_raw: String,
    pub(super) sort_order_i64: i64,
    pub(super) fx_id: Option<String>,
    pub(super) fx_from: Option<String>,
    pub(super) fx_to: Option<String>,
    pub(super) fx_rate_decimal: Option<String>,
    pub(super) fx_rate_type_raw: Option<String>,
    pub(super) fx_observed_at: Option<String>,
}

pub(super) fn map_raw_posting_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawPostingRow> {
    Ok(RawPostingRow {
        entry_id: row.get(0)?,
        id: row.get(1)?,
        account_id: row.get(2)?,
        account_path: row.get(3)?,
        account_type_raw: row.get(4)?,
        is_system_i64: row.get(5)?,
        currency_code: row.get(6)?,
        symbol: row.get(7)?,
        exponent_i64: row.get(8)?,
        amount_minor: row.get(9)?,
        memo: row.get(10)?,
        reconcile_raw: row.get(11)?,
        sort_order_i64: row.get(12)?,
        fx_id: row.get(13)?,
        fx_from: row.get(14)?,
        fx_to: row.get(15)?,
        fx_rate_decimal: row.get(16)?,
        fx_rate_type_raw: row.get(17)?,
        fx_observed_at: row.get(18)?,
    })
}

pub(super) fn parse_raw_posting(
    raw: RawPostingRow,
) -> Result<(String, PostingDetail), FinncaError> {
    let exponent = u8::try_from(raw.exponent_i64).map_err(|err| FinncaError::StorageError {
        message: format!(
            "currency '{}' has invalid exponent {}: {err}",
            raw.currency_code, raw.exponent_i64
        ),
    })?;
    validate_custom_exponent(exponent)?;

    let sort_order =
        i32::try_from(raw.sort_order_i64).map_err(|err| FinncaError::StorageError {
            message: format!(
                "posting sort_order out of i32 range ({}): {err}",
                raw.sort_order_i64
            ),
        })?;

    let fx_rate = match (
        raw.fx_id,
        raw.fx_from,
        raw.fx_to,
        raw.fx_rate_decimal,
        raw.fx_rate_type_raw,
        raw.fx_observed_at,
    ) {
        (Some(fid), Some(from), Some(to), Some(rate_decimal), Some(rate_type_raw), Some(obs)) => {
            Some(FxSnapshotInfo {
                id: fid,
                from_currency: from,
                to_currency: to,
                rate_decimal,
                rate_type: FxRateType::from_str_db(&rate_type_raw)?,
                observed_at: obs,
            })
        }
        (None, None, None, None, None, None) => None,
        _ => {
            return Err(FinncaError::StorageError {
                message: format!("incomplete fx_rates join row for posting '{}'", raw.id),
            });
        }
    };

    Ok((
        raw.entry_id,
        PostingDetail {
            id: raw.id,
            account_id: raw.account_id,
            account_path: raw.account_path,
            account_type: account_type_from_str(&raw.account_type_raw)?,
            is_system_account: raw.is_system_i64 != 0,
            currency_code: raw.currency_code,
            symbol: raw.symbol,
            exponent,
            amount_minor: raw.amount_minor,
            memo: raw.memo,
            reconcile_state: ReconcileState::from_str_db(&raw.reconcile_raw)?,
            fx_rate,
            sort_order,
        },
    ))
}

pub(super) fn load_entry_postings(
    conn: &Connection,
    entry_id: &str,
) -> Result<Vec<PostingDetail>, FinncaError> {
    let sql = format!(
        "SELECT {POSTING_SELECT_COLUMNS}
         FROM postings p
         JOIN accounts a ON a.id = p.account_id
         JOIN currencies c ON c.code = p.currency_code
         LEFT JOIN fx_rates fx ON fx.id = p.fx_rate_id
         WHERE p.entry_id = ?1
         ORDER BY p.sort_order ASC, p.id ASC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| map_sqlite_error("failed to prepare entry postings query", &err))?;

    let rows = stmt
        .query_map(params![entry_id], map_raw_posting_row)
        .map_err(|err| map_sqlite_error("failed to execute entry postings query", &err))?;

    let mut postings = Vec::new();
    for row_res in rows {
        let raw = row_res.map_err(|err| map_sqlite_error("failed to read entry posting", &err))?;
        let (_, detail) = parse_raw_posting(raw)?;
        postings.push(detail);
    }

    Ok(postings)
}

pub(super) fn load_batch_postings(
    conn: &Connection,
    entry_ids: &[String],
) -> Result<HashMap<String, Vec<PostingDetail>>, FinncaError> {
    if entry_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let placeholders = std::iter::repeat_n("?", entry_ids.len())
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {POSTING_SELECT_COLUMNS}
         FROM postings p
         JOIN accounts a ON a.id = p.account_id
         JOIN currencies c ON c.code = p.currency_code
         LEFT JOIN fx_rates fx ON fx.id = p.fx_rate_id
         WHERE p.entry_id IN ({placeholders})
         ORDER BY p.entry_id ASC, p.sort_order ASC, p.id ASC"
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| map_sqlite_error("failed to prepare batch entry postings query", &err))?;
    let rows = stmt
        .query_map(params_from_iter(entry_ids.iter()), map_raw_posting_row)
        .map_err(|err| map_sqlite_error("failed to execute batch entry postings query", &err))?;

    let mut by_entry: HashMap<String, Vec<PostingDetail>> = HashMap::new();
    for row_res in rows {
        let raw =
            row_res.map_err(|err| map_sqlite_error("failed to read batch entry posting", &err))?;
        let (entry_id, detail) = parse_raw_posting(raw)?;
        by_entry.entry(entry_id).or_default().push(detail);
    }

    Ok(by_entry)
}

pub(super) fn load_stored_posting_refs(
    conn: &Connection,
    entry_id: &str,
) -> Result<Vec<StoredPostingRef>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT account_id, currency_code, amount_minor, memo, sort_order, fx_rate_id
             FROM postings
             WHERE entry_id = ?1
             ORDER BY sort_order ASC, id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare stored postings lookup", &err))?;

    let rows = stmt
        .query_map(params![entry_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute stored postings lookup", &err))?;

    let mut refs = Vec::new();
    for row_res in rows {
        let (account_id, currency_code, amount_minor, memo, sort_order_i64, fx_rate_id) =
            row_res.map_err(|err| map_sqlite_error("failed to read stored posting ref", &err))?;
        let sort_order =
            i32::try_from(sort_order_i64).map_err(|err| FinncaError::StorageError {
                message: format!("posting sort_order out of i32 range ({sort_order_i64}): {err}"),
            })?;
        refs.push(StoredPostingRef {
            account_id,
            currency_code,
            amount_minor,
            memo,
            sort_order,
            fx_rate_id,
        });
    }

    Ok(refs)
}

pub(super) fn entry_has_reconciled_postings(
    conn: &Connection,
    entry_id: &str,
) -> Result<bool, FinncaError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM postings WHERE entry_id = ?1 AND reconcile_state = 'Reconciled')",
        params![entry_id],
        |row| row.get(0),
    )
    .map_err(|err| map_sqlite_error("failed to check reconciled posting state", &err))
}

pub(super) fn query_entry_account_ids(
    conn: &Connection,
    entry_id: &str,
) -> Result<Vec<String>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT account_id FROM postings WHERE entry_id = ?1 ORDER BY sort_order ASC, id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare entry account ids query", &err))?;
    let rows = stmt
        .query_map(params![entry_id], |row| row.get::<_, String>(0))
        .map_err(|err| map_sqlite_error("failed to execute entry account ids query", &err))?;

    let mut seen = HashSet::new();
    let mut account_ids = Vec::new();
    for row_res in rows {
        let account_id =
            row_res.map_err(|err| map_sqlite_error("failed to read posting account id", &err))?;
        if seen.insert(account_id.clone()) {
            account_ids.push(account_id);
        }
    }
    Ok(account_ids)
}

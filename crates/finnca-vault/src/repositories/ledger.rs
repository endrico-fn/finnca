//! Atomic double-entry ledger persistence, Selinger FX clearing, storno reversals, and queries.

use std::collections::{HashMap, HashSet};

use chrono::Utc;
use finnca_core::{
    AccountType, FinncaError, FxRateType, JournalStatus, PostingDraft, QuickAccountRef,
    QuickCompileInput, QuickEntryKind, ReconcileState, StoredPostingRef, build_storno_reversal,
    compile_quick_entry, ensure_date_unlocked, ensure_entry_mutable, evaluate_expression,
    parse_decimal_to_minor, validate_custom_exponent, validate_split_postings,
};
use rusqlite::types::Value as SqlValue;
use rusqlite::{
    Connection, OptionalExtension, Transaction, TransactionBehavior, params, params_from_iter,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::settings::{AccountingPolicy, EntryMode, load_settings};

use super::tags::{TagItem, load_tags_for_entries, load_tags_for_entry, sync_entry_tags};
use super::{
    account_type_from_str, ensure_trading_fx_account, escape_like_pattern, lookup_currency,
    map_sqlite_error, normalize_optional, verify_entry_balanced_in_db,
};

const DEFAULT_QUERY_LIMIT: u32 = 100;
const MAX_QUERY_LIMIT: u32 = 500;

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

struct EntryHeaderRow {
    id: String,
    entry_date: String,
    description: String,
    payee: String,
    status: JournalStatus,
    entry_mode: EntryMode,
    reference_no: String,
    reversal_of_id: Option<String>,
    reversed_by_id: Option<String>,
    created_at: String,
    updated_at: String,
}

struct EntrySummaryRow {
    id: String,
    entry_date: String,
    description: String,
    payee: String,
    status: JournalStatus,
    entry_mode: EntryMode,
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

/// Queries paginated ledger entry summaries matching `filter`, ordered newest-first.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if any SQL query or stored enum/exponent fails validation.
pub fn query_entries(
    conn: &Connection,
    filter: &LedgerQueryFilter,
) -> Result<LedgerQueryPage, FinncaError> {
    let (where_sql, mut params) = build_query_where(filter);

    let count_sql = format!("SELECT COUNT(*) FROM journal_entries je WHERE {where_sql}");
    let total_i64: i64 = conn
        .query_row(&count_sql, params_from_iter(params.iter()), |row| {
            row.get(0)
        })
        .map_err(|err| map_sqlite_error("failed to count matching ledger entries", &err))?;
    let total_count = u32::try_from(total_i64).map_err(|err| FinncaError::StorageError {
        message: format!("matching ledger count exceeds u32 range ({total_i64}): {err}"),
    })?;

    let (books_balanced, _) = check_books_balanced(conn)?;

    let limit = if filter.limit == 0 {
        DEFAULT_QUERY_LIMIT
    } else {
        filter.limit.min(MAX_QUERY_LIMIT)
    };
    let limit_idx = params.len() + 1;
    params.push(SqlValue::Integer(i64::from(limit)));
    let offset_idx = params.len() + 1;
    params.push(SqlValue::Integer(i64::from(filter.offset)));

    let page_sql = format!(
        "SELECT je.id, je.entry_date, je.description, je.payee, je.status, je.entry_mode
         FROM journal_entries je
         WHERE {where_sql}
         ORDER BY je.entry_date DESC, je.created_at DESC, je.id DESC
         LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );

    let headers = query_entry_summaries(conn, &page_sql, &params)?;
    if headers.is_empty() {
        return Ok(LedgerQueryPage {
            items: Vec::new(),
            total_count,
            books_balanced,
        });
    }

    let entry_ids: Vec<String> = headers.iter().map(|h| h.id.clone()).collect();
    let mut tags_by_entry = load_tags_for_entries(conn, &entry_ids)?;
    let mut postings_by_entry = load_batch_postings(conn, &entry_ids)?;

    let mut items = Vec::with_capacity(headers.len());
    for header in headers {
        let tags = tags_by_entry.remove(&header.id).unwrap_or_default();
        let postings = postings_by_entry.remove(&header.id).unwrap_or_default();
        items.push(build_ledger_entry_row(header, tags, &postings)?);
    }

    Ok(LedgerQueryPage {
        items,
        total_count,
        books_balanced,
    })
}

/// Fetches complete detail for a single journal entry by `entry_id`.
///
/// # Errors
///
/// Returns [`FinncaError::EntryNotFound`] if `entry_id` does not exist, or
/// [`FinncaError::StorageError`] on query or deserialization errors.
pub fn get_entry(conn: &Connection, entry_id: &str) -> Result<LedgerEntryDetail, FinncaError> {
    let header = load_entry_header(conn, entry_id)?;
    let tags = load_tags_for_entry(conn, &header.id)?;
    let postings = load_entry_postings(conn, &header.id)?;

    Ok(LedgerEntryDetail {
        id: header.id,
        entry_date: header.entry_date,
        description: header.description,
        payee: header.payee,
        status: header.status,
        entry_mode: header.entry_mode,
        reference_no: header.reference_no,
        reversal_of_id: header.reversal_of_id,
        reversed_by_id: header.reversed_by_id,
        created_at: header.created_at,
        updated_at: header.updated_at,
        tags,
        postings,
    })
}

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
    let CreateQuickEntryInput {
        kind: _,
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
        && let Some(existing_id) = lookup_entry_id_by_idempotency_key(tx, key)?
    {
        return Ok(existing_id);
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
}

pub(crate) fn resolve_quick_currencies(
    conn: &Connection,
    from_account: &QuickAccountRef,
    to_account: &QuickAccountRef,
    explicit_currency: Option<&str>,
    base_currency: &str,
) -> Result<(super::CurrencyMeta, super::CurrencyMeta), FinncaError> {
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
    let status = if meta.save_as_draft {
        JournalStatus::Draft
    } else {
        JournalStatus::Posted
    };

    insert_journal_entry_header(
        tx,
        &NewEntryHeader {
            id: &entry_id,
            entry_date: meta.entry_date,
            description: meta.description.trim(),
            payee: meta.payee.trim(),
            status,
            entry_mode: EntryMode::Quick,
            reference_no: normalize_optional(meta.reference_no).unwrap_or(""),
            reversal_of_id: None,
            idempotency_key: meta.idempotency_key,
            timestamp: &now_iso,
        },
    )?;

    insert_quick_postings(tx, &entry_id, &compiled.postings, fx_rate_id.as_deref())?;
    sync_entry_tags(tx, &entry_id, meta.tags)?;
    verify_entry_balanced_in_db(tx, &entry_id)?;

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
        && let Some(existing_id) = lookup_entry_id_by_idempotency_key(tx, key)?
    {
        return Ok(existing_id);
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
    let status = if save_as_draft {
        JournalStatus::Draft
    } else {
        JournalStatus::Posted
    };

    insert_journal_entry_header(
        tx,
        &NewEntryHeader {
            id: &entry_id,
            entry_date: &entry_date,
            description: description.trim(),
            payee: payee.trim(),
            status,
            entry_mode: EntryMode::Split,
            reference_no: normalize_optional(reference_no.as_deref()).unwrap_or(""),
            reversal_of_id: None,
            idempotency_key: norm_idempotency.as_deref(),
            timestamp: &now_iso,
        },
    )?;

    insert_split_postings(tx, &entry_id, &drafts)?;
    sync_entry_tags(tx, &entry_id, &tags)?;
    verify_entry_balanced_in_db(tx, &entry_id)?;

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

        let drafts = resolve_split_lines(&tx, &lines)?;

        tx.execute("DELETE FROM postings WHERE entry_id = ?1", params![id])
            .map_err(|err| map_sqlite_error("failed to clear existing postings on update", &err))?;

        insert_split_postings(&tx, &id, &drafts)?;
        prune_orphaned_transaction_fx_rates(&tx)?;
        sync_entry_tags(&tx, &id, &tags)?;

        let now_iso = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE journal_entries
             SET entry_date = ?1,
                 description = ?2,
                 payee = ?3,
                 reference_no = ?4,
                 updated_at = ?5
             WHERE id = ?6",
            params![
                entry_date,
                description.trim(),
                payee.trim(),
                reference_no.trim(),
                now_iso,
                id,
            ],
        )
        .map_err(|err| map_sqlite_error("failed to update journal entry header", &err))?;

        verify_entry_balanced_in_db(&tx, &id)?;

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
                status: JournalStatus::Posted,
                entry_mode: original.entry_mode,
                reference_no: &original.reference_no,
                reversal_of_id: Some(&entry_id),
                idempotency_key: None,
                timestamp: &now_iso,
            },
        )?;

        let mut stmt = tx
            .prepare(
                "INSERT INTO postings
                    (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id, reconcile_state, reconciliation_id, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, NULL, ?8)",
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
                ReconcileState::Uncleared.as_str(),
                i64::from(line.sort_order),
            ])
            .map_err(|err| map_sqlite_error("failed to insert reversal posting", &err))?;
        }
        drop(stmt);

        tx.execute(
            "UPDATE journal_entries SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![JournalStatus::Reversed.as_str(), now_iso, entry_id],
        )
        .map_err(|err| map_sqlite_error("failed to mark original entry as Reversed", &err))?;

        verify_entry_balanced_in_db(&tx, &reversal_id)?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit reverse_entry transaction", &err))?;
    }

    get_entry(conn, &reversal_id)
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

        let now_iso = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE journal_entries SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![JournalStatus::Posted.as_str(), now_iso, entry_id],
        )
        .map_err(|err| map_sqlite_error("failed to transition draft entry to Posted", &err))?;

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
        .prepare("SELECT entry_id, account_id, reconcile_state FROM postings WHERE id = ?1")
        .map_err(|err| map_sqlite_error("failed to prepare posting reconcile lookup", &err))?;
    let mut update_stmt = tx
        .prepare("UPDATE postings SET reconcile_state = ?1 WHERE id = ?2")
        .map_err(|err| map_sqlite_error("failed to prepare posting reconcile update", &err))?;

    let mut seen_accounts = HashSet::new();
    let mut affected_accounts = Vec::new();

    for posting_id in posting_ids {
        let row_opt: Option<(String, String, String)> = select_stmt
            .query_row(params![posting_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .optional()
            .map_err(|err| map_sqlite_error("failed to query posting reconcile state", &err))?;

        let Some((entry_id, account_id, current_raw)) = row_opt else {
            return Err(FinncaError::StorageError {
                message: format!("Posting not found: {posting_id}"),
            });
        };

        let current_state = ReconcileState::from_str_db(&current_raw)?;
        if current_state == ReconcileState::Reconciled {
            return Err(FinncaError::ImmutableEntry { entry_id });
        }

        update_stmt
            .execute(params![target_state.as_str(), posting_id])
            .map_err(|err| map_sqlite_error("failed to update posting reconcile state", &err))?;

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

    let affected_accounts = query_entry_account_ids(&tx, entry_id)?;

    tx.execute(
        "DELETE FROM journal_entries WHERE id = ?1",
        params![entry_id],
    )
    .map_err(|err| map_sqlite_error("failed to delete journal entry", &err))?;
    prune_orphaned_transaction_fx_rates(&tx)?;

    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit delete_entry transaction", &err))?;

    Ok(affected_accounts)
}

fn build_query_where(filter: &LedgerQueryFilter) -> (String, Vec<SqlValue>) {
    let mut clauses = Vec::new();
    let mut params = Vec::new();

    if let Some(date_from) = normalize_optional(filter.date_from.as_deref()) {
        let idx = params.len() + 1;
        params.push(SqlValue::Text(date_from.to_string()));
        clauses.push(format!("je.entry_date >= ?{idx}"));
    }

    if let Some(date_to) = normalize_optional(filter.date_to.as_deref()) {
        let idx = params.len() + 1;
        params.push(SqlValue::Text(date_to.to_string()));
        clauses.push(format!("je.entry_date <= ?{idx}"));
    }

    if let Some(status) = filter.status {
        let idx = params.len() + 1;
        params.push(SqlValue::Text(status.as_str().to_string()));
        clauses.push(format!("je.status = ?{idx}"));
    }

    if let Some(ccy) = normalize_optional(filter.currency_code.as_deref()) {
        let idx = params.len() + 1;
        params.push(SqlValue::Text(ccy.to_ascii_uppercase()));
        clauses.push(format!(
            "EXISTS (SELECT 1 FROM postings p_ccy WHERE p_ccy.entry_id = je.id AND p_ccy.currency_code = ?{idx})"
        ));
    }

    if let Some(reconcile_state) = filter.reconcile_state {
        let idx = params.len() + 1;
        params.push(SqlValue::Text(reconcile_state.as_str().to_string()));
        clauses.push(format!(
            "EXISTS (SELECT 1 FROM postings p_rec WHERE p_rec.entry_id = je.id AND p_rec.reconcile_state = ?{idx})"
        ));
    }

    if let Some(tag_name) = normalize_optional(filter.tag_name.as_deref()) {
        let idx = params.len() + 1;
        params.push(SqlValue::Text(tag_name.to_lowercase()));
        clauses.push(format!(
            "EXISTS (
                SELECT 1 FROM entry_tags et
                JOIN tags t ON t.id = et.tag_id
                WHERE et.entry_id = je.id AND LOWER(t.name) = ?{idx}
            )"
        ));
    }

    if let Some(prefix) = normalize_optional(filter.account_path_prefix.as_deref()) {
        let lower_prefix = prefix.to_lowercase();
        let like_prefix = format!("{}:%", escape_like_pattern(&lower_prefix));
        let exact_idx = params.len() + 1;
        params.push(SqlValue::Text(lower_prefix));
        let like_idx = params.len() + 1;
        params.push(SqlValue::Text(like_prefix));
        clauses.push(format!(
            "EXISTS (
                SELECT 1 FROM postings p_acc
                JOIN accounts a_acc ON a_acc.id = p_acc.account_id
                WHERE p_acc.entry_id = je.id
                  AND (a_acc.canonical_path = ?{exact_idx} OR a_acc.canonical_path LIKE ?{like_idx} ESCAPE '\\')
            )"
        ));
    }

    if let Some(search) = normalize_optional(filter.search.as_deref()) {
        let pattern = format!("%{}%", escape_like_pattern(&search.to_lowercase()));
        let idx = params.len() + 1;
        params.push(SqlValue::Text(pattern));
        clauses.push(format!(
            "(
                LOWER(je.description) LIKE ?{idx} ESCAPE '\\'
                OR LOWER(je.payee) LIKE ?{idx} ESCAPE '\\'
                OR LOWER(je.reference_no) LIKE ?{idx} ESCAPE '\\'
                OR EXISTS (
                    SELECT 1 FROM postings p_srch
                    JOIN accounts a_srch ON a_srch.id = p_srch.account_id
                    WHERE p_srch.entry_id = je.id
                      AND (
                          LOWER(p_srch.memo) LIKE ?{idx} ESCAPE '\\'
                          OR LOWER(a_srch.path) LIKE ?{idx} ESCAPE '\\'
                      )
                )
            )"
        ));
    }

    let where_sql = if clauses.is_empty() {
        "1 = 1".to_string()
    } else {
        clauses.join(" AND ")
    };

    (where_sql, params)
}

fn query_entry_summaries(
    conn: &Connection,
    sql: &str,
    params: &[SqlValue],
) -> Result<Vec<EntrySummaryRow>, FinncaError> {
    let mut stmt = conn
        .prepare(sql)
        .map_err(|err| map_sqlite_error("failed to prepare ledger query", &err))?;

    let rows = stmt
        .query_map(params_from_iter(params.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute ledger query", &err))?;

    let mut headers = Vec::new();
    for row_res in rows {
        let (id, entry_date, description, payee, status_raw, mode_raw) =
            row_res.map_err(|err| map_sqlite_error("failed to read ledger summary row", &err))?;
        headers.push(EntrySummaryRow {
            id,
            entry_date,
            description,
            payee,
            status: JournalStatus::from_str_db(&status_raw)?,
            entry_mode: EntryMode::from_str_db(&mode_raw)?,
        });
    }

    Ok(headers)
}

fn build_ledger_entry_row(
    header: EntrySummaryRow,
    tags: Vec<TagItem>,
    postings: &[PostingDetail],
) -> Result<LedgerEntryRow, FinncaError> {
    let mut seen_paths = HashSet::new();
    let mut account_paths = Vec::new();
    let mut distinct_currencies = HashSet::new();
    let mut posting_ids = Vec::with_capacity(postings.len());
    let mut has_cleared_postings = false;
    let mut has_reconciled_postings = false;

    for posting in postings {
        posting_ids.push(posting.id.clone());
        distinct_currencies.insert(posting.currency_code.as_str());
        if !posting.is_system_account && seen_paths.insert(posting.account_path.as_str()) {
            account_paths.push(posting.account_path.clone());
        }
        match posting.reconcile_state {
            ReconcileState::Cleared => has_cleared_postings = true,
            ReconcileState::Reconciled => has_reconciled_postings = true,
            ReconcileState::Uncleared => {}
        }
    }

    let primary = postings
        .iter()
        .find(|p| {
            !p.is_system_account
                && matches!(p.account_type, AccountType::Asset | AccountType::Liability)
        })
        .or_else(|| postings.iter().find(|p| !p.is_system_account))
        .or_else(|| postings.first())
        .ok_or_else(|| FinncaError::StorageError {
            message: format!("journal entry '{}' has no postings", header.id),
        })?;

    Ok(LedgerEntryRow {
        id: header.id,
        entry_date: header.entry_date,
        description: header.description,
        payee: header.payee,
        status: header.status,
        entry_mode: header.entry_mode,
        account_paths,
        tags,
        primary_currency: primary.currency_code.clone(),
        primary_symbol: primary.symbol.clone(),
        primary_exponent: primary.exponent,
        primary_amount_minor: primary.amount_minor,
        is_multi_currency: distinct_currencies.len() > 1,
        has_cleared_postings,
        has_reconciled_postings,
        posting_ids,
    })
}

fn lookup_entry_id_by_idempotency_key(
    conn: &Connection,
    idempotency_key: &str,
) -> Result<Option<String>, FinncaError> {
    conn.query_row(
        "SELECT id FROM journal_entries WHERE idempotency_key = ?1",
        params![idempotency_key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|err| map_sqlite_error("failed to check entry idempotency key", &err))
}

pub(crate) fn load_quick_account_ref(
    conn: &Connection,
    account_id: &str,
) -> Result<QuickAccountRef, FinncaError> {
    let row_opt: Option<(String, String, String, Option<String>, i64)> = conn
        .query_row(
            "SELECT id, path, account_type, currency_code, is_archived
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
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load quick entry account", &err))?;

    let Some((id, path, type_raw, currency_code, is_archived)) = row_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };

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
    Ok(minor)
}

struct NewEntryHeader<'a> {
    id: &'a str,
    entry_date: &'a str,
    description: &'a str,
    payee: &'a str,
    status: JournalStatus,
    entry_mode: EntryMode,
    reference_no: &'a str,
    reversal_of_id: Option<&'a str>,
    idempotency_key: Option<&'a str>,
    timestamp: &'a str,
}

fn insert_journal_entry_header(
    tx: &Transaction<'_>,
    header: &NewEntryHeader<'_>,
) -> Result<(), FinncaError> {
    tx.execute(
        "INSERT INTO journal_entries
            (id, entry_date, description, payee, status, entry_mode, reference_no, reversal_of_id, idempotency_key, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![
            header.id,
            header.entry_date,
            header.description,
            header.payee,
            header.status.as_str(),
            header.entry_mode.as_str(),
            header.reference_no,
            header.reversal_of_id,
            header.idempotency_key,
            header.timestamp,
        ],
    )
    .map_err(|err| map_sqlite_error("failed to insert journal entry header", &err))?;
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

fn insert_split_postings(
    tx: &Transaction<'_>,
    entry_id: &str,
    drafts: &[PostingDraft],
) -> Result<(), FinncaError> {
    let mut stmt = tx
        .prepare(
            "INSERT INTO postings
                (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id, reconcile_state, reconciliation_id, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, NULL, ?8)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare split posting insert", &err))?;

    for (idx, draft) in drafts.iter().enumerate() {
        let order_i64 = i64::try_from(idx).map_err(|err| FinncaError::StorageError {
            message: format!("posting sort_order exceeds i64: {err}"),
        })?;
        stmt.execute(params![
            Uuid::now_v7().to_string(),
            entry_id,
            draft.account_id,
            draft.currency_code,
            draft.amount_minor,
            draft.memo,
            ReconcileState::Uncleared.as_str(),
            order_i64,
        ])
        .map_err(|err| map_sqlite_error("failed to insert split posting", &err))?;
    }

    Ok(())
}

struct RawEntryHeader {
    id: String,
    entry_date: String,
    description: String,
    payee: String,
    status_raw: String,
    mode_raw: String,
    reference_no: String,
    reversal_of_id: Option<String>,
    reversed_by_id: Option<String>,
    created_at: String,
    updated_at: String,
}

fn load_entry_header(conn: &Connection, entry_id: &str) -> Result<EntryHeaderRow, FinncaError> {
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

const POSTING_SELECT_COLUMNS: &str = "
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

struct RawPostingRow {
    entry_id: String,
    id: String,
    account_id: String,
    account_path: String,
    account_type_raw: String,
    is_system_i64: i64,
    currency_code: String,
    symbol: String,
    exponent_i64: i64,
    amount_minor: i64,
    memo: String,
    reconcile_raw: String,
    sort_order_i64: i64,
    fx_id: Option<String>,
    fx_from: Option<String>,
    fx_to: Option<String>,
    fx_rate_decimal: Option<String>,
    fx_rate_type_raw: Option<String>,
    fx_observed_at: Option<String>,
}

fn map_raw_posting_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawPostingRow> {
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

fn parse_raw_posting(raw: RawPostingRow) -> Result<(String, PostingDetail), FinncaError> {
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

fn load_entry_postings(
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

fn load_batch_postings(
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

fn load_stored_posting_refs(
    conn: &Connection,
    entry_id: &str,
) -> Result<Vec<StoredPostingRef>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT account_id, currency_code, amount_minor, memo, sort_order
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
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute stored postings lookup", &err))?;

    let mut refs = Vec::new();
    for row_res in rows {
        let (account_id, currency_code, amount_minor, memo, sort_order_i64) =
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
        });
    }

    Ok(refs)
}

fn entry_has_reconciled_postings(conn: &Connection, entry_id: &str) -> Result<bool, FinncaError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM postings WHERE entry_id = ?1 AND reconcile_state = 'Reconciled')",
        params![entry_id],
        |row| row.get(0),
    )
    .map_err(|err| map_sqlite_error("failed to check reconciled posting state", &err))
}

fn query_entry_account_ids(conn: &Connection, entry_id: &str) -> Result<Vec<String>, FinncaError> {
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

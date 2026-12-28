//! Filtered ledger entry pagination, detail hydration, and payee autocomplete queries.

use std::collections::HashSet;

use finnca_core::{AccountType, FinncaError, JournalStatus, ReconcileState};
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params, params_from_iter};

use crate::settings::EntryMode;

use super::super::tags::{TagItem, load_tags_for_entries};
use super::super::{
    canonical_subtree_bounds, escape_like_pattern, map_sqlite_error, normalize_optional,
};
use super::{
    DEFAULT_QUERY_LIMIT, EntrySummaryRow, LedgerEntryDetail, LedgerEntryRow, LedgerQueryFilter,
    LedgerQueryPage, MAX_QUERY_LIMIT, PostingDetail, check_books_balanced, load_batch_postings,
    load_entry_header, load_entry_postings,
};

/// Queries paginated ledger entry summaries matching `filter`, ordered newest-first.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if any SQL query or stored enum/exponent fails validation.
pub fn query_entries(
    conn: &Connection,
    filter: &LedgerQueryFilter,
) -> Result<LedgerQueryPage, FinncaError> {
    query_entries_with_balance(conn, filter, None)
}

/// Queries paginated ledger entry summaries matching `filter`, optionally reusing a precomputed
/// `books_balanced` health flag so repeated search/pagination queries avoid scanning the whole ledger.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if any SQL query or stored enum/exponent fails validation.
pub fn query_entries_with_balance(
    conn: &Connection,
    filter: &LedgerQueryFilter,
    precomputed_books_balanced: Option<bool>,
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

    let books_balanced = match precomputed_books_balanced {
        Some(cached) => cached,
        None => check_books_balanced(conn)?.0,
    };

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
    let tags = super::super::tags::load_tags_for_entry(conn, &header.id)?;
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

/// Lists distinct non-empty payees from non-`Draft` entries matching optional prefix/substring search.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if querying `journal_entries` fails.
pub fn list_payees(
    conn: &Connection,
    search: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<String>, FinncaError> {
    let resolved_limit = i64::from(limit.unwrap_or(25).clamp(1, 200));
    let needle =
        normalize_optional(search).map(|s| format!("%{}%", escape_like_pattern(&s.to_lowercase())));

    let mut stmt = conn
        .prepare(
            "SELECT TRIM(payee) AS clean_payee
             FROM journal_entries
             WHERE TRIM(payee) != ''
               AND status != 'Draft'
               AND (?1 IS NULL OR LOWER(TRIM(payee)) LIKE ?1 ESCAPE '\\')
             GROUP BY LOWER(TRIM(payee))
             ORDER BY COUNT(*) DESC, MAX(entry_date) DESC, clean_payee COLLATE NOCASE ASC
             LIMIT ?2",
        )
        .map_err(|err| map_sqlite_error("failed to prepare payee autocomplete query", &err))?;

    let rows = stmt
        .query_map(params![needle, resolved_limit], |row| {
            row.get::<_, String>(0)
        })
        .map_err(|err| map_sqlite_error("failed to execute payee autocomplete query", &err))?;

    let mut out = Vec::new();
    for item in rows {
        out.push(item.map_err(|err| map_sqlite_error("failed to read payee row", &err))?);
    }
    Ok(out)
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
        let (range_lo, range_hi) = canonical_subtree_bounds(&lower_prefix);
        let exact_idx = params.len() + 1;
        params.push(SqlValue::Text(lower_prefix));
        let lo_idx = params.len() + 1;
        params.push(SqlValue::Text(range_lo));
        let hi_idx = params.len() + 1;
        params.push(SqlValue::Text(range_hi));
        clauses.push(format!(
            "EXISTS (
                SELECT 1 FROM postings p_acc
                JOIN accounts a_acc ON a_acc.id = p_acc.account_id
                WHERE p_acc.entry_id = je.id
                  AND (a_acc.canonical_path = ?{exact_idx} OR (a_acc.canonical_path >= ?{lo_idx} AND a_acc.canonical_path < ?{hi_idx}))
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

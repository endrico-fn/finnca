//! Per-account checkbook-style register with exact chronological per-currency running balances
//! and reconciliation summary metrics (`Total`, `Cleared`, `Reconciled`, `Uncleared`).

use std::collections::HashMap;

use finnca_core::{FinncaError, JournalStatus, ReconcileState, validate_custom_exponent};
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params, params_from_iter};
use serde::{Deserialize, Serialize};

use super::accounts::{AccountListItem, load_account_item};
use super::{escape_like_pattern, map_sqlite_error, parse_count_u32};

const DEFAULT_REGISTER_LIMIT: u32 = 100;
const MAX_REGISTER_LIMIT: u32 = 500;

/// Filter and pagination options for [`get_account_register`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRegisterFilter {
    /// Optional case-insensitive search matched across description, payee, memo, and counter-account path.
    pub search: Option<String>,
    /// Inclusive lower bound (`YYYY-MM-DD`) on `entry_date`.
    pub date_from: Option<String>,
    /// Inclusive upper bound (`YYYY-MM-DD`) on `entry_date`.
    pub date_to: Option<String>,
    /// Optional filter on posting reconciliation state.
    pub reconcile_state: Option<ReconcileState>,
    /// Include `Draft` journal entries when `true` (default `true`).
    pub include_drafts: Option<bool>,
    /// Maximum rows to return (defaults to `100`, capped at `500`).
    pub limit: Option<u32>,
    /// Zero-based pagination offset applied after newest-first ordering.
    pub offset: Option<u32>,
}

/// Per-currency balance breakdown displayed in the Account Register summary strip.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRegisterSummaryCurrency {
    /// Uppercase currency code.
    pub currency_code: String,
    /// Display currency symbol.
    pub symbol: String,
    /// Decimal minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Total posted balance across all non-`Draft` postings in native minor units.
    pub total_minor: i64,
    /// Sum of `Cleared` and `Reconciled` non-`Draft` postings in native minor units.
    pub cleared_minor: i64,
    /// Sum of formally `Reconciled` non-`Draft` postings in native minor units.
    pub reconciled_minor: i64,
    /// Count of non-`Draft` postings still in `Uncleared` state.
    pub uncleared_count: u32,
}

/// Individual split line belonging to an entry shown in Auto-Split or Journal register modes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRegisterSplitLine {
    /// Unique posting identifier.
    pub posting_id: String,
    /// Target account identifier.
    pub account_id: String,
    /// Flat colon-delimited account path.
    pub account_path: String,
    /// Whether the target account is system-managed (e.g. `Trading:FX:<CCY>`).
    pub is_system_account: bool,
    /// Posting currency code.
    pub currency_code: String,
    /// Display symbol of `currency_code`.
    pub symbol: String,
    /// Decimal minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Exact signed minor-unit posting amount (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Line-level memo.
    pub memo: String,
}

/// Single register row for an account, carrying its exact chronological running balance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRegisterRow {
    /// Unique posting identifier for this account leg.
    pub posting_id: String,
    /// Parent journal entry identifier.
    pub entry_id: String,
    /// Parent journal entry date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Parent entry description.
    pub description: String,
    /// Parent entry payee.
    pub payee: String,
    /// Lifecycle status of the parent journal entry.
    pub status: JournalStatus,
    /// Statement reconciliation state of this posting.
    pub reconcile_state: ReconcileState,
    /// Counter-account path for 2-leg entries, or `Split (N accounts)` for multi-leg splits.
    pub counter_account_path: Option<String>,
    /// `true` when the parent entry has more than one counter-posting.
    pub is_split: bool,
    /// Posting currency code.
    pub currency_code: String,
    /// Display symbol of `currency_code`.
    pub symbol: String,
    /// Decimal minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Exact signed minor-unit posting amount for this account (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Exact chronological per-currency running balance after this posting in minor units.
    pub running_balance_minor: i64,
    /// Line-level memo.
    pub memo: String,
    /// All postings belonging to the parent journal entry for inline Auto-Split / Journal expansion.
    pub splits: Vec<AccountRegisterSplitLine>,
}

/// Full response returned by [`get_account_register`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRegisterResponse {
    /// Summary metadata and native balances for the requested account.
    pub account: AccountListItem,
    /// Per-currency summary totals (`Total`, `Cleared`, `Reconciled`, `Uncleared`).
    pub summaries: Vec<AccountRegisterSummaryCurrency>,
    /// Filtered, paginated register rows ordered newest-first.
    pub rows: Vec<AccountRegisterRow>,
    /// Total number of register rows matching `filter` before pagination.
    pub total_count: u32,
}

struct NormalizedFilter<'a> {
    include_drafts: bool,
    search_needle: Option<String>,
    date_from: Option<&'a str>,
    date_to: Option<&'a str>,
    reconcile_state: Option<ReconcileState>,
}

struct WindowedRegisterRow {
    posting_id: String,
    entry_id: String,
    entry_date: String,
    description: String,
    payee: String,
    status: JournalStatus,
    reconcile_state: ReconcileState,
    currency_code: String,
    symbol: String,
    exponent: u8,
    amount_minor: i64,
    running_balance_minor: i64,
    memo: String,
}

/// Loads a checkbook-style register for `account_id` with SQL window running balances,
/// per-currency reconciliation summary totals, SQL pagination, and inline split details.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `account_id` does not exist,
/// [`FinncaError::CurrencyNotFound`] or [`FinncaError::InvalidFxRate`] on currency/FX failures,
/// or [`FinncaError::StorageError`] on `SQLite` query, exponent, or arithmetic overflow errors.
pub fn get_account_register(
    conn: &Connection,
    account_id: &str,
    filter: &AccountRegisterFilter,
) -> Result<AccountRegisterResponse, FinncaError> {
    let account = load_account_item(conn, account_id)?;
    let summaries = query_register_summaries(conn, account_id)?;

    let normalized = NormalizedFilter {
        include_drafts: filter.include_drafts.unwrap_or(true),
        search_needle: filter
            .search
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_lowercase),
        date_from: filter
            .date_from
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty()),
        date_to: filter
            .date_to
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty()),
        reconcile_state: filter.reconcile_state,
    };

    let limit = filter
        .limit
        .unwrap_or(DEFAULT_REGISTER_LIMIT)
        .clamp(1, MAX_REGISTER_LIMIT);
    let offset = filter.offset.unwrap_or(0);

    let (page_rows, total_count) =
        query_windowed_register_page(conn, account_id, &normalized, limit, offset)?;

    let entry_ids: Vec<String> = page_rows.iter().map(|row| row.entry_id.clone()).collect();
    let splits_by_entry = load_entry_splits_for_entry_ids(conn, &entry_ids)?;

    let mut rows = Vec::with_capacity(page_rows.len());
    for posting in page_rows {
        let splits = splits_by_entry
            .get(&posting.entry_id)
            .cloned()
            .unwrap_or_default();
        let (counter_account_path, is_split) =
            resolve_counter_account(&splits, &posting.posting_id);
        rows.push(AccountRegisterRow {
            posting_id: posting.posting_id,
            entry_id: posting.entry_id,
            entry_date: posting.entry_date,
            description: posting.description,
            payee: posting.payee,
            status: posting.status,
            reconcile_state: posting.reconcile_state,
            counter_account_path,
            is_split,
            currency_code: posting.currency_code,
            symbol: posting.symbol,
            exponent: posting.exponent,
            amount_minor: posting.amount_minor,
            running_balance_minor: posting.running_balance_minor,
            memo: posting.memo,
            splits,
        });
    }

    Ok(AccountRegisterResponse {
        account,
        summaries,
        rows,
        total_count,
    })
}

fn query_register_summaries(
    conn: &Connection,
    account_id: &str,
) -> Result<Vec<AccountRegisterSummaryCurrency>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT
                 p.currency_code,
                 c.symbol,
                 c.exponent,
                 COALESCE(SUM(p.amount_minor), 0),
                 COALESCE(SUM(CASE WHEN p.reconcile_state IN ('Cleared', 'Reconciled') THEN p.amount_minor ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN p.reconcile_state = 'Reconciled' THEN p.amount_minor ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN p.reconcile_state = 'Uncleared' THEN 1 ELSE 0 END), 0)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE p.account_id = ?1
               AND je.status != 'Draft'
             GROUP BY p.currency_code, c.symbol, c.exponent
             ORDER BY p.currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare register summary query", &err))?;

    let rows = stmt
        .query_map(params![account_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute register summary query", &err))?;

    let mut summaries = Vec::new();
    for row_res in rows {
        let (
            currency_code,
            symbol,
            exp_i64,
            total_minor,
            cleared_minor,
            reconciled_minor,
            uncleared_i64,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read register summary row", &err))?;
        let exponent = u8::try_from(exp_i64).map_err(|err| FinncaError::StorageError {
            message: format!("currency '{currency_code}' has invalid exponent {exp_i64}: {err}"),
        })?;
        validate_custom_exponent(exponent)?;
        let uncleared_count = parse_count_u32("uncleared register count", uncleared_i64)?;
        summaries.push(AccountRegisterSummaryCurrency {
            currency_code,
            symbol,
            exponent,
            total_minor,
            cleared_minor,
            reconciled_minor,
            uncleared_count,
        });
    }
    Ok(summaries)
}

struct RawWindowedRow {
    posting_id: String,
    entry_id: String,
    entry_date: String,
    description: String,
    payee: String,
    status_raw: String,
    reconcile_raw: String,
    currency_code: String,
    symbol: String,
    exponent_i64: i64,
    amount_minor: i64,
    running_balance_minor: i64,
    memo: String,
}

fn build_register_filter_sql(
    account_id: &str,
    filter: &NormalizedFilter<'_>,
) -> (String, Vec<SqlValue>) {
    let mut clauses = vec!["1 = 1".to_string()];
    let mut params_vec: Vec<SqlValue> = vec![SqlValue::Text(account_id.to_string())];

    if !filter.include_drafts {
        clauses.push("status != 'Draft'".to_string());
    }
    if let Some(date_from) = filter.date_from {
        let idx = params_vec.len() + 1;
        params_vec.push(SqlValue::Text(date_from.to_string()));
        clauses.push(format!("entry_date >= ?{idx}"));
    }
    if let Some(date_to) = filter.date_to {
        let idx = params_vec.len() + 1;
        params_vec.push(SqlValue::Text(date_to.to_string()));
        clauses.push(format!("entry_date <= ?{idx}"));
    }
    if let Some(rec) = filter.reconcile_state {
        let idx = params_vec.len() + 1;
        params_vec.push(SqlValue::Text(rec.as_str().to_string()));
        clauses.push(format!("reconcile_state = ?{idx}"));
    }
    if let Some(ref needle) = filter.search_needle {
        let pattern = format!("%{}%", escape_like_pattern(needle));
        let idx = params_vec.len() + 1;
        params_vec.push(SqlValue::Text(pattern));
        clauses.push(format!(
            "(LOWER(description) LIKE ?{idx} ESCAPE '\\'
              OR LOWER(payee) LIKE ?{idx} ESCAPE '\\'
              OR LOWER(memo) LIKE ?{idx} ESCAPE '\\'
              OR EXISTS (
                  SELECT 1 FROM postings sp
                  JOIN accounts sa ON sa.id = sp.account_id
                  WHERE sp.entry_id = ordered.entry_id
                    AND sp.id != ordered.posting_id
                    AND LOWER(sa.path) LIKE ?{idx} ESCAPE '\\'
              ))"
        ));
    }

    (clauses.join(" AND "), params_vec)
}

fn parse_windowed_register_row(raw: RawWindowedRow) -> Result<WindowedRegisterRow, FinncaError> {
    let status = JournalStatus::from_str_db(&raw.status_raw)?;
    let reconcile_state = ReconcileState::from_str_db(&raw.reconcile_raw)?;
    let exponent = u8::try_from(raw.exponent_i64).map_err(|err| FinncaError::StorageError {
        message: format!(
            "currency '{}' has invalid exponent {}: {err}",
            raw.currency_code, raw.exponent_i64
        ),
    })?;
    validate_custom_exponent(exponent)?;

    Ok(WindowedRegisterRow {
        posting_id: raw.posting_id,
        entry_id: raw.entry_id,
        entry_date: raw.entry_date,
        description: raw.description,
        payee: raw.payee,
        status,
        reconcile_state,
        currency_code: raw.currency_code,
        symbol: raw.symbol,
        exponent,
        amount_minor: raw.amount_minor,
        running_balance_minor: raw.running_balance_minor,
        memo: raw.memo,
    })
}

fn query_windowed_register_page(
    conn: &Connection,
    account_id: &str,
    filter: &NormalizedFilter<'_>,
    limit: u32,
    offset: u32,
) -> Result<(Vec<WindowedRegisterRow>, u32), FinncaError> {
    let (where_sql, mut params_vec) = build_register_filter_sql(account_id, filter);
    let count_sql = format!(
        "WITH ordered AS (
             SELECT
                 p.id AS posting_id,
                 p.entry_id,
                 je.entry_date,
                 je.description,
                 je.payee,
                 je.status,
                 p.reconcile_state,
                 p.memo
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE p.account_id = ?1
         )
         SELECT COUNT(*) FROM ordered WHERE {where_sql}"
    );
    let total_i64: i64 = conn
        .query_row(&count_sql, params_from_iter(params_vec.clone()), |row| {
            row.get(0)
        })
        .map_err(|err| map_sqlite_error("failed to count account register rows", &err))?;
    let total_count = parse_count_u32("account register total", total_i64)?;
    if total_count == 0 || offset >= total_count {
        return Ok((Vec::new(), total_count));
    }

    let limit_idx = params_vec.len() + 1;
    let offset_idx = params_vec.len() + 2;
    params_vec.push(SqlValue::Integer(i64::from(limit)));
    params_vec.push(SqlValue::Integer(i64::from(offset)));

    let page_sql = format!(
        "WITH ordered AS (
             SELECT
                 p.id AS posting_id,
                 p.entry_id,
                 je.entry_date,
                 je.description,
                 je.payee,
                 je.status,
                 p.reconcile_state,
                 p.currency_code,
                 c.symbol,
                 c.exponent,
                 p.amount_minor,
                 p.memo,
                 p.sort_order,
                 SUM(CASE WHEN je.status != 'Draft' THEN p.amount_minor ELSE 0 END) OVER (
                     PARTITION BY p.currency_code
                     ORDER BY je.entry_date ASC, p.entry_id ASC, p.sort_order ASC, p.id ASC
                     ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                 ) AS running_balance_minor
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE p.account_id = ?1
         )
         SELECT
             posting_id, entry_id, entry_date, description, payee, status,
             reconcile_state, currency_code, symbol, exponent, amount_minor,
             running_balance_minor, memo
         FROM ordered
         WHERE {where_sql}
         ORDER BY entry_date DESC, entry_id DESC, sort_order DESC, posting_id DESC
         LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );

    let mut stmt = conn
        .prepare(&page_sql)
        .map_err(|err| map_sqlite_error("failed to prepare account register query", &err))?;

    let raw_rows = stmt
        .query_map(params_from_iter(params_vec), |row| {
            Ok(RawWindowedRow {
                posting_id: row.get(0)?,
                entry_id: row.get(1)?,
                entry_date: row.get(2)?,
                description: row.get(3)?,
                payee: row.get(4)?,
                status_raw: row.get(5)?,
                reconcile_raw: row.get(6)?,
                currency_code: row.get(7)?,
                symbol: row.get(8)?,
                exponent_i64: row.get(9)?,
                amount_minor: row.get(10)?,
                running_balance_minor: row.get(11)?,
                memo: row.get(12)?,
            })
        })
        .map_err(|err| map_sqlite_error("failed to execute account register query", &err))?;

    let mut postings = Vec::new();
    for row_res in raw_rows {
        let raw =
            row_res.map_err(|err| map_sqlite_error("failed to read account register row", &err))?;
        postings.push(parse_windowed_register_row(raw)?);
    }

    Ok((postings, total_count))
}

fn load_entry_splits_for_entry_ids(
    conn: &Connection,
    entry_ids: &[String],
) -> Result<HashMap<String, Vec<AccountRegisterSplitLine>>, FinncaError> {
    let mut map: HashMap<String, Vec<AccountRegisterSplitLine>> = HashMap::new();
    if entry_ids.is_empty() {
        return Ok(map);
    }

    let mut unique_ids = entry_ids.to_vec();
    unique_ids.sort();
    unique_ids.dedup();

    for chunk in unique_ids.chunks(500) {
        let placeholders = (1..=chunk.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT
                 p.id,
                 p.entry_id,
                 p.account_id,
                 a.path,
                 a.is_system,
                 p.currency_code,
                 c.symbol,
                 c.exponent,
                 p.amount_minor,
                 p.memo
             FROM postings p
             JOIN accounts a ON a.id = p.account_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE p.entry_id IN ({placeholders})
             ORDER BY p.entry_id ASC, p.sort_order ASC, p.id ASC"
        );

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|err| map_sqlite_error("failed to prepare register splits query", &err))?;

        let rows = stmt
            .query_map(
                params_from_iter(chunk.iter().cloned().map(SqlValue::Text)),
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, i64>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, i64>(7)?,
                        row.get::<_, i64>(8)?,
                        row.get::<_, String>(9)?,
                    ))
                },
            )
            .map_err(|err| map_sqlite_error("failed to execute register splits query", &err))?;

        for row_res in rows {
            let (
                posting_id,
                entry_id,
                split_account_id,
                account_path,
                is_system_i64,
                currency_code,
                symbol,
                exponent_i64,
                amount_minor,
                memo,
            ) = row_res
                .map_err(|err| map_sqlite_error("failed to read register split row", &err))?;

            let exponent = u8::try_from(exponent_i64).map_err(|err| FinncaError::StorageError {
                message: format!(
                    "currency '{currency_code}' has invalid exponent {exponent_i64}: {err}"
                ),
            })?;
            validate_custom_exponent(exponent)?;

            map.entry(entry_id)
                .or_default()
                .push(AccountRegisterSplitLine {
                    posting_id,
                    account_id: split_account_id,
                    account_path,
                    is_system_account: is_system_i64 != 0,
                    currency_code,
                    symbol,
                    exponent,
                    amount_minor,
                    memo,
                });
        }
    }

    Ok(map)
}

fn resolve_counter_account(
    splits: &[AccountRegisterSplitLine],
    current_posting_id: &str,
) -> (Option<String>, bool) {
    let user_others: Vec<&AccountRegisterSplitLine> = splits
        .iter()
        .filter(|split| split.posting_id != current_posting_id && !split.is_system_account)
        .collect();

    let others = if user_others.is_empty() {
        splits
            .iter()
            .filter(|split| split.posting_id != current_posting_id)
            .collect::<Vec<_>>()
    } else {
        user_others
    };

    match others.as_slice() {
        [] => (None, false),
        [single] => (Some(single.account_path.clone()), false),
        many => (Some(format!("Split ({} accounts)", many.len())), true),
    }
}

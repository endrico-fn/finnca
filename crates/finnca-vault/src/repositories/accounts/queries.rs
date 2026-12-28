//! Account chart listing, detail views, and O(N log N) multi-currency balance rollups.

use std::collections::{BTreeMap, HashMap};

use finnca_core::{FinncaError, FxGraph, FxRatePreference, JournalStatus, ReconcileState};
use rusqlite::{Connection, OptionalExtension, params};

use crate::settings::load_settings;

use super::super::{
    CurrencyMeta, account_type_to_str, canonical_subtree_bounds, checked_add_i64,
    convert_to_base_with_graph, load_active_fx_graph, lookup_currency, map_sqlite_error,
    parse_exponent_i64,
};
use super::{
    AccountDetail, AccountFilter, AccountListItem, AccountPostingSummary, AccountRow,
    CurrencyBalance, lookup_currency_cached, map_account_row, parse_account_row,
};

///
/// # Errors
///
/// Returns [`FinncaError::CurrencyNotFound`] if the vault base currency or a referenced currency
/// is missing, [`FinncaError::InvalidFxRate`] if an applicable stored FX rate is invalid, or
/// [`FinncaError::StorageError`] on `SQLite` query or deserialization errors.
pub fn list_accounts(
    conn: &Connection,
    filter: &AccountFilter,
) -> Result<Vec<AccountListItem>, FinncaError> {
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;

    let type_filter = filter.account_type.map(account_type_to_str);
    let mut stmt = conn
        .prepare(
            "SELECT id, path, canonical_path, account_type, currency_code, description, is_system, is_placeholder, is_archived, created_at, cash_flow_activity, is_cash_equivalent
             FROM accounts
             WHERE (?1 IS NULL OR account_type = ?1)
               AND (?2 = 1 OR is_archived = 0)
               AND (?3 = 1 OR is_system = 0)
             ORDER BY path ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare account listing query", &err))?;

    let rows = stmt
        .query_map(
            params![
                type_filter,
                i64::from(filter.include_archived),
                i64::from(filter.include_system),
            ],
            map_account_row,
        )
        .map_err(|err| map_sqlite_error("failed to execute account listing query", &err))?;

    let search_needle = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);

    let mut matched_rows = Vec::new();
    for row_res in rows {
        let raw_row =
            row_res.map_err(|err| map_sqlite_error("failed to read account row", &err))?;
        let account_row = parse_account_row(raw_row)?;
        if let Some(ref needle) = search_needle {
            let matches_path = account_row.path.to_lowercase().contains(needle);
            let matches_desc = account_row.description.to_lowercase().contains(needle);
            if !matches_path && !matches_desc {
                continue;
            }
        }
        matched_rows.push(account_row);
    }

    if matched_rows.is_empty() {
        return Ok(Vec::new());
    }

    let hierarchy = query_all_account_hierarchy(conn)?;
    let stats_by_account = query_all_posting_stats(conn)?;
    let balances_by_account = query_all_native_balances(conn)?;
    let rollup_index = build_rollup_index(&hierarchy, &balances_by_account)?;
    let fx_graph = load_active_fx_graph(conn)?;
    let mut currency_cache: HashMap<String, CurrencyMeta> = HashMap::new();
    currency_cache.insert(base_meta.code.clone(), base_meta.clone());

    let mut items = Vec::with_capacity(matched_rows.len());
    for row in matched_rows {
        let (posting_count, last_activity_date) =
            stats_by_account.get(&row.id).cloned().unwrap_or((0, None));
        let item = build_account_list_item(
            conn,
            row,
            posting_count,
            last_activity_date,
            &rollup_index,
            &balances_by_account,
            &base_meta,
            &fx_graph,
            &mut currency_cache,
        )?;
        items.push(item);
    }

    Ok(items)
}

/// Fetches account summary metadata, balances, and up to `recent_limit` recent postings.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `account_id` does not exist,
/// [`FinncaError::CurrencyNotFound`] or [`FinncaError::InvalidFxRate`] on currency/FX failures,
/// or [`FinncaError::StorageError`] on `SQLite` query errors.
pub fn get_account_detail(
    conn: &Connection,
    account_id: &str,
    recent_limit: u32,
) -> Result<AccountDetail, FinncaError> {
    let account = load_account_item(conn, account_id)?;

    let mut stmt = conn
        .prepare(
            "SELECT
                 p.id,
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
                 p.memo
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE p.account_id = ?1
             ORDER BY je.entry_date DESC, p.entry_id DESC, p.sort_order ASC
             LIMIT ?2",
        )
        .map_err(|err| map_sqlite_error("failed to prepare account detail postings query", &err))?;

    let rows = stmt
        .query_map(params![account_id, i64::from(recent_limit)], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, i64>(9)?,
                row.get::<_, i64>(10)?,
                row.get::<_, String>(11)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to query account recent postings", &err))?;

    let mut recent_postings = Vec::new();
    for row_res in rows {
        let (
            posting_id,
            entry_id,
            entry_date,
            description,
            payee,
            status_raw,
            reconcile_raw,
            currency_code,
            symbol,
            exponent_i64,
            amount_minor,
            memo,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read account posting row", &err))?;

        let status = JournalStatus::from_str_db(&status_raw)?;
        let reconcile_state = ReconcileState::from_str_db(&reconcile_raw)?;
        let exponent = parse_exponent_i64(&currency_code, exponent_i64)?;

        recent_postings.push(AccountPostingSummary {
            posting_id,
            entry_id,
            entry_date,
            description,
            payee,
            status,
            reconcile_state,
            currency_code,
            symbol,
            exponent,
            amount_minor,
            memo,
        });
    }

    Ok(AccountDetail {
        account,
        recent_postings,
    })
}

pub(crate) fn load_account_item(
    conn: &Connection,
    account_id: &str,
) -> Result<AccountListItem, FinncaError> {
    let raw_opt = conn
        .query_row(
            "SELECT id, path, canonical_path, account_type, currency_code, description, is_system, is_placeholder, is_archived, created_at, cash_flow_activity, is_cash_equivalent
             FROM accounts
             WHERE id = ?1",
            params![account_id],
            map_account_row,
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load account row", &err))?;

    let Some(raw_row) = raw_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };
    let account_row = parse_account_row(raw_row)?;

    let (count_i64, last_activity_date): (i64, Option<String>) = conn
        .query_row(
            "SELECT COUNT(p.id), MAX(je.entry_date)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE p.account_id = ?1 AND je.status != 'Draft'",
            params![account_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|err| map_sqlite_error("failed to query account posting count", &err))?;

    let posting_count = u32::try_from(count_i64).map_err(|err| FinncaError::StorageError {
        message: format!("posting count out of u32 range ({count_i64}): {err}"),
    })?;

    // Scoped subtree query: only load descendants and native balances inside this account's subtree
    // instead of scanning every account and posting in the vault.
    let hierarchy = query_subtree_hierarchy(conn, &account_row.canonical_path)?;
    let balances_by_account = query_subtree_native_balances(conn, &account_row.canonical_path)?;
    let rollup_index = build_rollup_index(&hierarchy, &balances_by_account)?;
    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let fx_graph = load_active_fx_graph(conn)?;
    let mut currency_cache = HashMap::new();
    currency_cache.insert(base_meta.code.clone(), base_meta.clone());

    build_account_list_item(
        conn,
        account_row,
        posting_count,
        last_activity_date,
        &rollup_index,
        &balances_by_account,
        &base_meta,
        &fx_graph,
        &mut currency_cache,
    )
}

struct HierarchyNode {
    id: String,
    canonical_path: String,
}

fn query_all_account_hierarchy(conn: &Connection) -> Result<Vec<HierarchyNode>, FinncaError> {
    let mut stmt = conn
        .prepare("SELECT id, canonical_path FROM accounts")
        .map_err(|err| map_sqlite_error("failed to prepare account hierarchy query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute account hierarchy query", &err))?;

    let mut out = Vec::new();
    for row_res in rows {
        let (id, canonical_path) =
            row_res.map_err(|err| map_sqlite_error("failed to read hierarchy row", &err))?;
        out.push(HierarchyNode { id, canonical_path });
    }
    Ok(out)
}

fn query_all_posting_stats(
    conn: &Connection,
) -> Result<HashMap<String, (u32, Option<String>)>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.account_id, COUNT(p.id), MAX(je.entry_date)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE je.status != 'Draft'
             GROUP BY p.account_id",
        )
        .map_err(|err| map_sqlite_error("failed to prepare posting stats query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute posting stats query", &err))?;

    let mut stats = HashMap::new();
    for row_res in rows {
        let (account_id, count_i64, last_date) =
            row_res.map_err(|err| map_sqlite_error("failed to read posting stats row", &err))?;
        let count = u32::try_from(count_i64).map_err(|err| FinncaError::StorageError {
            message: format!("posting count out of u32 range ({count_i64}): {err}"),
        })?;
        stats.insert(account_id, (count, last_date));
    }

    Ok(stats)
}

fn query_all_native_balances(
    conn: &Connection,
) -> Result<HashMap<String, Vec<(String, i64)>>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT p.account_id, p.currency_code, SUM(p.amount_minor)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE je.status != 'Draft'
             GROUP BY p.account_id, p.currency_code
             ORDER BY p.currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare native balances query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute native balances query", &err))?;

    let mut by_account: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    for row_res in rows {
        let (account_id, currency_code, amount_minor) =
            row_res.map_err(|err| map_sqlite_error("failed to read native balance row", &err))?;
        by_account
            .entry(account_id)
            .or_default()
            .push((currency_code, amount_minor));
    }

    Ok(by_account)
}

#[allow(clippy::too_many_arguments)]
fn convert_currency_balances(
    conn: &Connection,
    raw_balances: Vec<(String, i64)>,
    explicit_ccy: Option<&str>,
    base_meta: &CurrencyMeta,
    fx_graph: &FxGraph,
    currency_cache: &mut HashMap<String, CurrencyMeta>,
) -> Result<Vec<CurrencyBalance>, FinncaError> {
    let mut balances = Vec::with_capacity(raw_balances.len());
    for (currency_code, amount_minor) in raw_balances {
        let meta = lookup_currency_cached(conn, currency_cache, &currency_code)?;
        let base_equivalent_minor = convert_to_base_with_graph(
            fx_graph,
            amount_minor,
            &meta.code,
            meta.exponent,
            base_meta,
            "9999-12-31",
            FxRatePreference::Spot,
        )?;
        balances.push(CurrencyBalance {
            currency_code: meta.code,
            symbol: meta.symbol,
            exponent: meta.exponent,
            amount_minor,
            base_equivalent_minor,
        });
    }

    if let Some(code) = explicit_ccy
        && !balances.iter().any(|balance| balance.currency_code == code)
    {
        let meta = lookup_currency_cached(conn, currency_cache, code)?;
        let base_equivalent_minor = convert_to_base_with_graph(
            fx_graph,
            0,
            &meta.code,
            meta.exponent,
            base_meta,
            "9999-12-31",
            FxRatePreference::Spot,
        )?;
        balances.push(CurrencyBalance {
            currency_code: meta.code,
            symbol: meta.symbol,
            exponent: meta.exponent,
            amount_minor: 0,
            base_equivalent_minor,
        });
        balances.sort_by(|a, b| a.currency_code.cmp(&b.currency_code));
    }

    Ok(balances)
}

fn compute_base_total_minor(balances: &[CurrencyBalance]) -> Option<i64> {
    if balances.is_empty() {
        return None;
    }
    let mut total = 0_i64;
    for b in balances {
        let eq = b.base_equivalent_minor?;
        total = total.checked_add(eq)?;
    }
    Some(total)
}

struct RollupEntry {
    child_count: u32,
    totals: BTreeMap<String, i64>,
}

fn query_subtree_hierarchy(
    conn: &Connection,
    canonical_path: &str,
) -> Result<Vec<HierarchyNode>, FinncaError> {
    let (range_lo, range_hi) = canonical_subtree_bounds(canonical_path);
    let mut stmt = conn
        .prepare(
            "SELECT id, canonical_path
             FROM accounts
             WHERE canonical_path = ?1 OR (canonical_path >= ?2 AND canonical_path < ?3)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare subtree hierarchy query", &err))?;
    let rows = stmt
        .query_map(params![canonical_path, range_lo, range_hi], |row| {
            Ok(HierarchyNode {
                id: row.get(0)?,
                canonical_path: row.get(1)?,
            })
        })
        .map_err(|err| map_sqlite_error("failed to execute subtree hierarchy query", &err))?;
    let mut out = Vec::new();
    for row_res in rows {
        out.push(row_res.map_err(|err| map_sqlite_error("failed to read subtree node", &err))?);
    }
    Ok(out)
}

fn query_subtree_native_balances(
    conn: &Connection,
    canonical_path: &str,
) -> Result<HashMap<String, Vec<(String, i64)>>, FinncaError> {
    let (range_lo, range_hi) = canonical_subtree_bounds(canonical_path);
    let mut stmt = conn
        .prepare(
            "SELECT p.account_id, p.currency_code, COALESCE(SUM(p.amount_minor), 0)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN accounts a ON a.id = p.account_id
             WHERE je.status != 'Draft'
               AND (a.canonical_path = ?1 OR (a.canonical_path >= ?2 AND a.canonical_path < ?3))
             GROUP BY p.account_id, p.currency_code
             HAVING SUM(p.amount_minor) != 0
             ORDER BY p.account_id ASC, p.currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare subtree balance query", &err))?;
    let rows = stmt
        .query_map(params![canonical_path, range_lo, range_hi], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute subtree balance query", &err))?;
    let mut map: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    for row_res in rows {
        let (account_id, currency_code, amount_minor) =
            row_res.map_err(|err| map_sqlite_error("failed to read subtree balance row", &err))?;
        map.entry(account_id)
            .or_default()
            .push((currency_code, amount_minor));
    }
    Ok(map)
}

/// Builds an O(N * depth) ancestor rollup map keyed by `canonical_path`.
fn build_rollup_index(
    hierarchy: &[HierarchyNode],
    balances_by_account: &HashMap<String, Vec<(String, i64)>>,
) -> Result<HashMap<String, RollupEntry>, FinncaError> {
    let mut index: HashMap<String, RollupEntry> = HashMap::with_capacity(hierarchy.len());
    for node in hierarchy {
        let direct = balances_by_account.get(&node.id);
        // Credit self totals
        let self_entry = index
            .entry(node.canonical_path.clone())
            .or_insert_with(|| RollupEntry {
                child_count: 0,
                totals: BTreeMap::new(),
            });
        if let Some(bals) = direct {
            for (ccy, amt) in bals {
                let slot = self_entry.totals.entry(ccy.clone()).or_insert(0);
                *slot = checked_add_i64(*slot, *amt, "account rollup balance")?;
            }
        }
        // Propagate up to every colon-delimited ancestor prefix
        let mut cursor = node.canonical_path.as_str();
        while let Some(colon_pos) = cursor.rfind(':') {
            let parent_prefix = &cursor[..colon_pos];
            let parent_entry =
                index
                    .entry(parent_prefix.to_string())
                    .or_insert_with(|| RollupEntry {
                        child_count: 0,
                        totals: BTreeMap::new(),
                    });
            parent_entry.child_count = parent_entry.child_count.saturating_add(1);
            if let Some(bals) = direct {
                for (ccy, amt) in bals {
                    let slot = parent_entry.totals.entry(ccy.clone()).or_insert(0);
                    *slot = checked_add_i64(*slot, *amt, "account rollup balance")?;
                }
            }
            cursor = parent_prefix;
        }
    }
    Ok(index)
}

#[allow(clippy::too_many_arguments)]
fn build_account_list_item(
    conn: &Connection,
    row: AccountRow,
    posting_count: u32,
    last_activity_date: Option<String>,
    rollup_index: &HashMap<String, RollupEntry>,
    balances_by_account: &HashMap<String, Vec<(String, i64)>>,
    base_meta: &CurrencyMeta,
    fx_graph: &FxGraph,
    currency_cache: &mut HashMap<String, CurrencyMeta>,
) -> Result<AccountListItem, FinncaError> {
    let raw_direct = balances_by_account
        .get(&row.id)
        .cloned()
        .unwrap_or_default();
    let balances = convert_currency_balances(
        conn,
        raw_direct,
        row.currency_code.as_deref(),
        base_meta,
        fx_graph,
        currency_cache,
    )?;

    let (child_count, rollup_balances) = match rollup_index.get(&row.canonical_path) {
        Some(entry) if entry.child_count > 0 => {
            let non_zero_rollup: Vec<(String, i64)> = entry
                .totals
                .iter()
                .filter(|(_, amt)| **amt != 0)
                .map(|(ccy, amt)| (ccy.clone(), *amt))
                .collect();
            let converted = convert_currency_balances(
                conn,
                non_zero_rollup,
                row.currency_code.as_deref(),
                base_meta,
                fx_graph,
                currency_cache,
            )?;
            (entry.child_count, converted)
        }
        _ => (0, balances.clone()),
    };
    let rollup_base_total_minor = compute_base_total_minor(&rollup_balances);

    Ok(AccountListItem {
        id: row.id,
        path: row.path,
        account_type: row.account_type,
        currency_code: row.currency_code,
        description: row.description,
        is_system: row.is_system,
        is_placeholder: row.is_placeholder,
        cash_flow_activity: row.cash_flow_activity,
        is_cash_equivalent: row.is_cash_equivalent,
        is_archived: row.is_archived,
        child_count,
        created_at: row.created_at,
        balances,
        rollup_balances,
        rollup_base_total_minor,
        posting_count,
        last_activity_date,
    })
}

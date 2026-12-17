//! Flat colon-delimited account CRUD, native per-currency balances, and atomic opening balance posting.

use std::collections::HashMap;

use chrono::Utc;
use finnca_core::{
    AccountPath, AccountType, FinncaError, JournalStatus, ReconcileState, ensure_date_unlocked,
    evaluate_expression, parse_decimal_to_minor, validate_custom_exponent,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::settings::{AccountingPolicy, load_settings};

use super::{
    CurrencyMeta, OPENING_BALANCES_CANONICAL, account_type_from_str, account_type_to_str,
    convert_minor_using_latest_fx, ensure_opening_balances_account_for_currency, lookup_currency,
    map_sqlite_error, verify_entry_balanced_in_db,
};

/// Native currency balance and optional base-currency equivalent for an account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CurrencyBalance {
    /// Uppercase currency code.
    pub currency_code: String,
    /// Display symbol of `currency_code`.
    pub symbol: String,
    /// Decimal minor-unit exponent (`0..=8`).
    pub exponent: u8,
    /// Exact signed balance in native minor units (`Debit > 0`, `Credit < 0`).
    pub amount_minor: i64,
    /// Equivalent in the vault's base currency when an FX rate is available, else `None`.
    pub base_equivalent_minor: Option<i64>,
}

/// Summary account row returned by [`list_accounts`] and account mutations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountListItem {
    /// Unique account identifier (`UUID v7`).
    pub id: String,
    /// Display colon-delimited flat path (e.g. `Assets:Bank:BCA`).
    pub path: String,
    /// Fundamental account classification derived from the root path segment.
    pub account_type: AccountType,
    /// Pinned currency code for single-currency accounts, or `None` for multi-currency accounts.
    pub currency_code: Option<String>,
    /// User-supplied English account description.
    pub description: String,
    /// Whether this account is system-managed (such as `Trading:FX:<CCY>`).
    pub is_system: bool,
    /// Whether this account is archived from active selection lists.
    pub is_archived: bool,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
    /// Native per-currency balances computed from non-`Draft` postings.
    pub balances: Vec<CurrencyBalance>,
    /// Number of non-`Draft` postings linked to this account.
    pub posting_count: u32,
    /// Most recent `YYYY-MM-DD` entry date among non-`Draft` postings, if any.
    pub last_activity_date: Option<String>,
}

/// Filter criteria for [`list_accounts`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountFilter {
    /// Optional root classification filter.
    pub account_type: Option<AccountType>,
    /// Optional case-insensitive substring filter applied across `path` and `description`.
    pub search: Option<String>,
    /// Include archived accounts when `true`.
    pub include_archived: bool,
    /// Include system-managed accounts (such as `Trading:FX:<CCY>`) when `true`.
    pub include_system: bool,
}

/// Input payload for [`create_account`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateAccountInput {
    /// Flat colon-delimited path (e.g. `Assets:Bank:Wise`).
    pub path: String,
    /// Required for `Asset` and `Liability` accounts; optional for `Equity`, `Income`, and `Expense`.
    pub currency_code: Option<String>,
    /// Optional account description.
    pub description: String,
    /// Optional arithmetic/decimal expression for an atomic opening balance journal entry.
    pub opening_balance_expression: Option<String>,
    /// Optional `YYYY-MM-DD` posting date for the opening balance (defaults to today UTC).
    pub opening_balance_date: Option<String>,
    /// Optional currency override for multi-currency accounts with an opening balance.
    pub opening_balance_currency: Option<String>,
}

/// Input payload for [`update_account`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAccountInput {
    /// Identifier of the account to update.
    pub id: String,
    /// Updated colon-delimited path (root account type cannot change).
    pub path: String,
    /// Updated account description.
    pub description: String,
}

/// Posting line item shown in [`AccountDetail`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountPostingSummary {
    /// Unique posting identifier.
    pub posting_id: String,
    /// Parent journal entry identifier.
    pub entry_id: String,
    /// Parent entry posting date (`YYYY-MM-DD`).
    pub entry_date: String,
    /// Parent entry description.
    pub description: String,
    /// Parent entry payee.
    pub payee: String,
    /// Lifecycle status of the parent journal entry.
    pub status: JournalStatus,
    /// Statement reconciliation state of this posting.
    pub reconcile_state: ReconcileState,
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

/// Account metadata, balances, and recent postings returned by [`get_account_detail`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountDetail {
    /// Summary metadata and native balances for the requested account.
    pub account: AccountListItem,
    /// Recent postings ordered by `entry_date DESC, entry_id DESC, sort_order ASC`.
    pub recent_postings: Vec<AccountPostingSummary>,
}

struct AccountRow {
    id: String,
    path: String,
    account_type: AccountType,
    currency_code: Option<String>,
    description: String,
    is_system: bool,
    is_archived: bool,
    created_at: String,
}

/// Lists accounts matching `filter` ordered by `path ASC`, including native per-currency balances.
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
            "SELECT id, path, account_type, currency_code, description, is_system, is_archived, created_at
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

    let stats_by_account = query_all_posting_stats(conn)?;
    let mut balances_by_account = query_all_native_balances(conn)?;
    let mut currency_cache: HashMap<String, CurrencyMeta> = HashMap::new();
    currency_cache.insert(base_meta.code.clone(), base_meta.clone());

    let mut items = Vec::with_capacity(matched_rows.len());
    for row in matched_rows {
        let (posting_count, last_activity_date) =
            stats_by_account.get(&row.id).cloned().unwrap_or((0, None));
        let raw_balances = balances_by_account.remove(&row.id).unwrap_or_default();
        let item = build_account_list_item(
            conn,
            row,
            posting_count,
            last_activity_date,
            raw_balances,
            &base_meta,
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
        let exponent = u8::try_from(exponent_i64).map_err(|err| FinncaError::StorageError {
            message: format!(
                "currency '{currency_code}' has invalid exponent {exponent_i64}: {err}"
            ),
        })?;
        validate_custom_exponent(exponent)?;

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

/// Creates a new flat-path account and optionally posts an atomic opening balance entry.
///
/// Normal-balance sign conventions for opening balance entries:
/// - `Asset` / `Expense` accounts receive `+opening_minor` (debit) and offset
///   `Equity:Opening-Balances` with `-opening_minor` (credit).
/// - `Liability` / `Equity` / `Income` accounts receive `-opening_minor` (credit) and offset
///   `Equity:Opening-Balances` with `+opening_minor` (debit).
///
/// # Errors
///
/// Returns:
/// - [`FinncaError::InvalidAccountPath`] if `path` is malformed, uses `Trading:*`, or attempts to
///   post an opening balance on `Equity:Opening-Balances` itself,
/// - [`FinncaError::CurrencyMismatch`] if `Asset`/`Liability` omits `currency_code`, the opening
///   currency mismatches a pinned account currency, or `Equity:Opening-Balances` is pinned to an
///   incompatible currency,
/// - [`FinncaError::AccountArchived`] if `Equity:Opening-Balances` already exists and is archived,
/// - [`FinncaError::CurrencyNotFound`] if a currency code does not exist in `currencies`,
/// - [`FinncaError::DuplicateAccountPath`] if `canonical_path` already exists,
/// - [`FinncaError::InvalidExpression`] / [`FinncaError::InvalidAmount`] on bad opening balance expressions,
/// - [`FinncaError::LockedPeriod`] if `StrictAudit` policy rejects `opening_balance_date`,
/// - [`FinncaError::UnbalancedJournal`] / [`FinncaError::StorageError`] on persistence failures.
pub fn create_account(
    conn: &mut Connection,
    input: CreateAccountInput,
) -> Result<AccountListItem, FinncaError> {
    let CreateAccountInput {
        path,
        currency_code,
        description,
        opening_balance_expression,
        opening_balance_date,
        opening_balance_currency,
    } = input;

    let parsed_path = AccountPath::parse(&path)?;
    let account_type = parsed_path.account_type();
    if account_type == AccountType::Trading {
        return Err(FinncaError::InvalidAccountPath {
            path: parsed_path.as_str().to_string(),
            reason: "Trading accounts are system-managed and cannot be created manually"
                .to_string(),
        });
    }

    let trimmed_ccy = currency_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if account_type.is_single_currency_required() && trimmed_ccy.is_none() {
        return Err(FinncaError::CurrencyMismatch {
            account_path: parsed_path.as_str().to_string(),
            expected: "configured single currency".to_string(),
            actual: "none".to_string(),
        });
    }

    let resolved_ccy = match trimmed_ccy {
        Some(code) => Some(lookup_currency(conn, code)?.code),
        None => None,
    };

    let opening_expr = opening_balance_expression
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if opening_expr.is_some() && parsed_path.canonical_key() == OPENING_BALANCES_CANONICAL {
        return Err(FinncaError::InvalidAccountPath {
            path: parsed_path.as_str().to_string(),
            reason: "Equity:Opening-Balances cannot have an opening balance against itself"
                .to_string(),
        });
    }

    let account_id = Uuid::now_v7().to_string();
    let now_iso = Utc::now().to_rfc3339();
    let canonical_path = parsed_path.canonical_key();
    let trimmed_description = description.trim().to_string();

    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to begin create_account transaction", &err))?;

        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM accounts WHERE canonical_path = ?1)",
                params![canonical_path],
                |row| row.get(0),
            )
            .map_err(|err| map_sqlite_error("failed to check duplicate account path", &err))?;

        if exists {
            return Err(FinncaError::DuplicateAccountPath {
                path: parsed_path.as_str().to_string(),
            });
        }

        tx.execute(
            "INSERT INTO accounts
                (id, path, canonical_path, account_type, currency_code, description, is_system, is_archived, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7)",
            params![
                account_id,
                parsed_path.as_str(),
                canonical_path,
                account_type_to_str(account_type),
                resolved_ccy.as_deref(),
                trimmed_description,
                now_iso,
            ],
        )
        .map_err(|err| map_sqlite_error("failed to insert account", &err))?;

        if let Some(expr) = opening_expr {
            post_opening_balance(
                &tx,
                &OpeningBalanceParams {
                    account_id: &account_id,
                    account_path: &parsed_path,
                    account_currency: resolved_ccy.as_deref(),
                    expr,
                    opening_balance_date: opening_balance_date.as_deref(),
                    opening_balance_currency: opening_balance_currency.as_deref(),
                    now_iso: &now_iso,
                },
            )?;
        }

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit create_account transaction", &err))?;
    }

    load_account_item(conn, &account_id)
}

/// Renames a user account and/or updates its description while preserving its root classification.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `input.id` does not exist,
/// [`FinncaError::InvalidAccountPath`] if the account is system-managed, the new path is invalid,
/// or its root segment changes `account_type`, [`FinncaError::DuplicateAccountPath`] if the new
/// canonical path collides with another account, or [`FinncaError::StorageError`] on DB failure.
pub fn update_account(
    conn: &mut Connection,
    input: UpdateAccountInput,
) -> Result<AccountListItem, FinncaError> {
    let UpdateAccountInput {
        id,
        path,
        description,
    } = input;

    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to begin update_account transaction", &err))?;

        let existing = load_account_identity(&tx, &id)?;
        if existing.is_system {
            return Err(FinncaError::InvalidAccountPath {
                path: existing.path,
                reason: "system-managed accounts cannot be modified".to_string(),
            });
        }

        let parsed_path = AccountPath::parse(&path)?;
        if parsed_path.account_type() != existing.account_type {
            return Err(FinncaError::InvalidAccountPath {
                path: parsed_path.as_str().to_string(),
                reason: format!(
                    "cannot change account root type from {} to {}",
                    existing.account_type.root_prefix(),
                    parsed_path.account_type().root_prefix()
                ),
            });
        }

        let canonical_path = parsed_path.canonical_key();
        let collision: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM accounts WHERE canonical_path = ?1 AND id != ?2)",
                params![canonical_path, id],
                |row| row.get(0),
            )
            .map_err(|err| map_sqlite_error("failed to check account path collision", &err))?;

        if collision {
            return Err(FinncaError::DuplicateAccountPath {
                path: parsed_path.as_str().to_string(),
            });
        }

        tx.execute(
            "UPDATE accounts
             SET path = ?1, canonical_path = ?2, description = ?3
             WHERE id = ?4",
            params![parsed_path.as_str(), canonical_path, description.trim(), id,],
        )
        .map_err(|err| map_sqlite_error("failed to update account", &err))?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit update_account transaction", &err))?;
    }

    load_account_item(conn, &id)
}

/// Archives or unarchives a non-system account.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `account_id` does not exist,
/// [`FinncaError::InvalidAccountPath`] if the account is system-managed, or
/// [`FinncaError::StorageError`] if database operations fail.
pub fn archive_account(
    conn: &mut Connection,
    account_id: &str,
    archived: bool,
) -> Result<AccountListItem, FinncaError> {
    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to begin archive_account transaction", &err))?;

        let existing = load_account_identity(&tx, account_id)?;
        if existing.is_system {
            return Err(FinncaError::InvalidAccountPath {
                path: existing.path,
                reason: "system-managed accounts cannot be archived".to_string(),
            });
        }

        tx.execute(
            "UPDATE accounts SET is_archived = ?1 WHERE id = ?2",
            params![i64::from(archived), account_id],
        )
        .map_err(|err| map_sqlite_error("failed to update account archive state", &err))?;

        tx.commit().map_err(|err| {
            map_sqlite_error("failed to commit archive_account transaction", &err)
        })?;
    }

    load_account_item(conn, account_id)
}

/// Permanently deletes an unused non-system account.
///
/// Rejects deletion if the account is system-managed or referenced by any posting (regardless of
/// status or reconcile state), reconciliation record, scheduled recurring entry template, or
/// automation rule.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `account_id` does not exist,
/// [`FinncaError::InvalidAccountPath`] if the account is system-managed,
/// [`FinncaError::AccountInUse`] if any posting, reconciliation, scheduled entry, or automation
/// rule still references the account, or [`FinncaError::StorageError`] on `SQLite` failures.
pub fn delete_account(conn: &mut Connection, account_id: &str) -> Result<(), FinncaError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to begin delete_account transaction", &err))?;

    let existing = load_account_identity(&tx, account_id)?;
    if existing.is_system {
        return Err(FinncaError::InvalidAccountPath {
            path: existing.path,
            reason: "system-managed accounts cannot be deleted".to_string(),
        });
    }

    let posting_count = count_rows_referencing_account(
        &tx,
        "SELECT COUNT(*) FROM postings WHERE account_id = ?1",
        account_id,
        "postings",
    )?;
    let reconciliation_count = count_rows_referencing_account(
        &tx,
        "SELECT COUNT(*) FROM reconciliations WHERE account_id = ?1",
        account_id,
        "reconciliations",
    )?;
    let scheduled_count = count_scheduled_entries_referencing_account(&tx, account_id)?;
    let rule_count = count_rows_referencing_account(
        &tx,
        "SELECT COUNT(*) FROM automation_rules WHERE target_account_id = ?1",
        account_id,
        "automation rules",
    )?;

    let mut blocking_parts = Vec::new();
    if posting_count > 0 {
        blocking_parts.push(format!("{posting_count} posting(s)"));
    }
    if reconciliation_count > 0 {
        blocking_parts.push(format!("{reconciliation_count} reconciliation(s)"));
    }
    if scheduled_count > 0 {
        blocking_parts.push(format!("{scheduled_count} scheduled entry(ies)"));
    }
    if rule_count > 0 {
        blocking_parts.push(format!("{rule_count} automation rule(s)"));
    }

    if !blocking_parts.is_empty() {
        return Err(FinncaError::AccountInUse {
            message: format!(
                "Account '{}' cannot be deleted because it is referenced by {}. Archive the account instead.",
                existing.path,
                blocking_parts.join(", ")
            ),
        });
    }

    let affected = tx
        .execute("DELETE FROM accounts WHERE id = ?1", params![account_id])
        .map_err(|err| map_sqlite_error("failed to delete account", &err))?;

    if affected == 0 {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    }

    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit delete_account transaction", &err))?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScheduledTemplateAccountRefs {
    from_account_id: String,
    to_account_id: String,
}

fn count_rows_referencing_account(
    tx: &Transaction<'_>,
    sql: &str,
    account_id: &str,
    label: &str,
) -> Result<u64, FinncaError> {
    let raw: i64 = tx
        .query_row(sql, params![account_id], |row| row.get(0))
        .map_err(|err| {
            map_sqlite_error(
                &format!("failed to check {label} referencing account"),
                &err,
            )
        })?;
    u64::try_from(raw).map_err(|err| FinncaError::StorageError {
        message: format!("{label} reference count out of range ({raw}): {err}"),
    })
}

fn count_scheduled_entries_referencing_account(
    tx: &Transaction<'_>,
    account_id: &str,
) -> Result<u64, FinncaError> {
    let mut stmt = tx
        .prepare("SELECT template_json FROM scheduled_entries")
        .map_err(|err| {
            map_sqlite_error(
                "failed to prepare scheduled_entries account reference query",
                &err,
            )
        })?;

    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|err| map_sqlite_error("failed to query scheduled_entries templates", &err))?;

    let mut count = 0_u64;
    for row_res in rows {
        let template_json = row_res.map_err(|err| {
            map_sqlite_error("failed to read scheduled_entries template row", &err)
        })?;
        let refs: ScheduledTemplateAccountRefs =
            serde_json::from_str(&template_json).map_err(|err| FinncaError::StorageError {
                message: format!("failed to parse scheduled entry template_json: {err}"),
            })?;
        if refs.from_account_id == account_id || refs.to_account_id == account_id {
            count = count.saturating_add(1);
        }
    }

    Ok(count)
}

struct OpeningBalanceParams<'a> {
    account_id: &'a str,
    account_path: &'a AccountPath,
    account_currency: Option<&'a str>,
    expr: &'a str,
    opening_balance_date: Option<&'a str>,
    opening_balance_currency: Option<&'a str>,
    now_iso: &'a str,
}

fn post_opening_balance(
    tx: &Transaction<'_>,
    ob: &OpeningBalanceParams<'_>,
) -> Result<(), FinncaError> {
    let settings = load_settings(tx)?;
    let ob_meta = resolve_opening_currency(
        tx,
        ob.account_path,
        ob.account_currency,
        ob.opening_balance_currency,
        &settings.base_currency,
    )?;

    let entry_date = ob
        .opening_balance_date
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| Utc::now().format("%Y-%m-%d").to_string(), str::to_string);
    ensure_date_unlocked(
        &entry_date,
        settings.lock_before_date.as_deref(),
        settings.accounting_policy == AccountingPolicy::StrictAudit,
    )?;

    let evaluated = evaluate_expression(ob.expr)?;
    let opening_minor = parse_decimal_to_minor(&evaluated.to_string(), ob_meta.exponent)?;
    if opening_minor == 0 {
        return Ok(());
    }

    let account_amount = match ob.account_path.account_type() {
        AccountType::Asset | AccountType::Expense => opening_minor,
        AccountType::Liability | AccountType::Equity | AccountType::Income => opening_minor
            .checked_neg()
            .ok_or_else(|| FinncaError::InvalidAmount {
                input: ob.expr.to_string(),
                reason: "opening balance overflows signed 64-bit minor units".to_string(),
            })?,
        AccountType::Trading => {
            return Err(FinncaError::InvalidAccountPath {
                path: ob.account_path.as_str().to_string(),
                reason: "Trading accounts cannot carry user opening balances".to_string(),
            });
        }
    };
    let equity_amount = account_amount
        .checked_neg()
        .ok_or_else(|| FinncaError::InvalidAmount {
            input: ob.expr.to_string(),
            reason: "opening balance overflows signed 64-bit minor units".to_string(),
        })?;

    let equity_account_id = ensure_opening_balances_account_for_currency(tx, Some(&ob_meta.code))?;
    let entry_id = Uuid::now_v7().to_string();

    tx.execute(
        "INSERT INTO journal_entries
            (id, entry_date, description, payee, status, entry_mode, reference_no, reversal_of_id, idempotency_key, created_at, updated_at)
         VALUES (?1, ?2, ?3, '', ?4, 'Quick', '', NULL, NULL, ?5, ?5)",
        params![
            entry_id,
            entry_date,
            "Opening balance",
            JournalStatus::Posted.as_str(),
            ob.now_iso,
        ],
    )
    .map_err(|err| map_sqlite_error("failed to insert opening balance journal entry", &err))?;

    let mut stmt = tx
        .prepare(
            "INSERT INTO postings
                (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id, reconcile_state, reconciliation_id, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, 'Opening balance', NULL, ?6, NULL, ?7)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare opening balance posting insert", &err))?;

    for (sort_order, (target_account_id, amount_minor)) in [
        (ob.account_id, account_amount),
        (equity_account_id.as_str(), equity_amount),
    ]
    .into_iter()
    .enumerate()
    {
        let order_i64 = i64::try_from(sort_order).map_err(|err| FinncaError::StorageError {
            message: format!("posting sort_order exceeds i64: {err}"),
        })?;
        stmt.execute(params![
            Uuid::now_v7().to_string(),
            entry_id,
            target_account_id,
            ob_meta.code,
            amount_minor,
            ReconcileState::Uncleared.as_str(),
            order_i64,
        ])
        .map_err(|err| map_sqlite_error("failed to insert opening balance posting", &err))?;
    }

    verify_entry_balanced_in_db(tx, &entry_id)?;
    Ok(())
}

fn resolve_opening_currency(
    tx: &Transaction<'_>,
    account_path: &AccountPath,
    account_currency: Option<&str>,
    opening_balance_currency: Option<&str>,
    vault_base_currency: &str,
) -> Result<CurrencyMeta, FinncaError> {
    let requested = opening_balance_currency
        .map(str::trim)
        .filter(|s| !s.is_empty());

    match (account_currency, requested) {
        (Some(acct_ccy), Some(req_ccy)) => {
            let meta = lookup_currency(tx, req_ccy)?;
            if meta.code != acct_ccy {
                return Err(FinncaError::CurrencyMismatch {
                    account_path: account_path.as_str().to_string(),
                    expected: acct_ccy.to_string(),
                    actual: meta.code,
                });
            }
            Ok(meta)
        }
        (Some(acct_ccy), None) => lookup_currency(tx, acct_ccy),
        (None, Some(req_ccy)) => lookup_currency(tx, req_ccy),
        (None, None) => lookup_currency(tx, vault_base_currency),
    }
}

struct AccountIdentity {
    path: String,
    account_type: AccountType,
    is_system: bool,
}

fn load_account_identity(
    conn: &Connection,
    account_id: &str,
) -> Result<AccountIdentity, FinncaError> {
    let row_opt: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT path, account_type, is_system FROM accounts WHERE id = ?1",
            params![account_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load account metadata", &err))?;

    let Some((path, type_str, is_system_i64)) = row_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };

    Ok(AccountIdentity {
        path,
        account_type: account_type_from_str(&type_str)?,
        is_system: is_system_i64 != 0,
    })
}

fn load_account_item(conn: &Connection, account_id: &str) -> Result<AccountListItem, FinncaError> {
    let raw_opt = conn
        .query_row(
            "SELECT id, path, account_type, currency_code, description, is_system, is_archived, created_at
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

    let mut stmt = conn
        .prepare(
            "SELECT p.currency_code, SUM(p.amount_minor)
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             WHERE p.account_id = ?1 AND je.status != 'Draft'
             GROUP BY p.currency_code
             ORDER BY p.currency_code ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare account balance query", &err))?;

    let balance_rows = stmt
        .query_map(params![account_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute account balance query", &err))?;

    let mut raw_balances = Vec::new();
    for item in balance_rows {
        raw_balances.push(
            item.map_err(|err| map_sqlite_error("failed to read account balance row", &err))?,
        );
    }

    let settings = load_settings(conn)?;
    let base_meta = lookup_currency(conn, &settings.base_currency)?;
    let mut currency_cache = HashMap::new();
    currency_cache.insert(base_meta.code.clone(), base_meta.clone());

    build_account_list_item(
        conn,
        account_row,
        posting_count,
        last_activity_date,
        raw_balances,
        &base_meta,
        &mut currency_cache,
    )
}

type RawAccountTuple = (
    String,
    String,
    String,
    Option<String>,
    String,
    i64,
    i64,
    String,
);

fn map_account_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawAccountTuple> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
        row.get(7)?,
    ))
}

fn parse_account_row(raw: RawAccountTuple) -> Result<AccountRow, FinncaError> {
    let (id, path, type_str, currency_code, description, is_system, is_archived, created_at) = raw;
    Ok(AccountRow {
        id,
        path,
        account_type: account_type_from_str(&type_str)?,
        currency_code,
        description,
        is_system: is_system != 0,
        is_archived: is_archived != 0,
        created_at,
    })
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

fn build_account_list_item(
    conn: &Connection,
    row: AccountRow,
    posting_count: u32,
    last_activity_date: Option<String>,
    raw_balances: Vec<(String, i64)>,
    base_meta: &CurrencyMeta,
    currency_cache: &mut HashMap<String, CurrencyMeta>,
) -> Result<AccountListItem, FinncaError> {
    let mut balances = Vec::with_capacity(raw_balances.len());
    for (currency_code, amount_minor) in raw_balances {
        let meta = lookup_currency_cached(conn, currency_cache, &currency_code)?;
        let base_equivalent_minor = convert_minor_using_latest_fx(
            conn,
            amount_minor,
            &meta.code,
            meta.exponent,
            &base_meta.code,
            base_meta.exponent,
        )?;
        balances.push(CurrencyBalance {
            currency_code: meta.code,
            symbol: meta.symbol,
            exponent: meta.exponent,
            amount_minor,
            base_equivalent_minor,
        });
    }

    if let Some(ref explicit_ccy) = row.currency_code
        && !balances
            .iter()
            .any(|balance| balance.currency_code == *explicit_ccy)
    {
        let meta = lookup_currency_cached(conn, currency_cache, explicit_ccy)?;
        let base_equivalent_minor = convert_minor_using_latest_fx(
            conn,
            0,
            &meta.code,
            meta.exponent,
            &base_meta.code,
            base_meta.exponent,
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

    Ok(AccountListItem {
        id: row.id,
        path: row.path,
        account_type: row.account_type,
        currency_code: row.currency_code,
        description: row.description,
        is_system: row.is_system,
        is_archived: row.is_archived,
        created_at: row.created_at,
        balances,
        posting_count,
        last_activity_date,
    })
}

fn lookup_currency_cached(
    conn: &Connection,
    cache: &mut HashMap<String, CurrencyMeta>,
    code: &str,
) -> Result<CurrencyMeta, FinncaError> {
    let normalized = code.trim().to_ascii_uppercase();
    if let Some(cached) = cache.get(&normalized) {
        return Ok(cached.clone());
    }
    let meta = lookup_currency(conn, &normalized)?;
    cache.insert(meta.code.clone(), meta.clone());
    Ok(meta)
}

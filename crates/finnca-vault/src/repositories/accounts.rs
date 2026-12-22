//! Flat colon-delimited account CRUD, native per-currency balances, and atomic opening balance posting.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::Utc;
use finnca_core::{
    AccountPath, AccountType, CashFlowActivity, FinncaError, FxGraph, FxRatePreference,
    JournalStatus, ReconcileState, ensure_date_unlocked, evaluate_expression,
    parse_decimal_to_minor, validate_custom_exponent, validate_safe_js_minor,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::settings::{AccountingPolicy, load_settings};

use super::audit::record_audit_event;
use super::{
    CurrencyMeta, OPENING_BALANCES_CANONICAL, account_type_from_str, account_type_to_str,
    checked_add_i64, convert_to_base_with_graph, ensure_opening_balances_account_for_currency,
    escape_like_pattern, load_active_fx_graph, lookup_currency, map_sqlite_error,
    verify_entry_balanced_in_db,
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
#[allow(clippy::struct_excessive_bools)]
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
    /// Whether this account is a placeholder group/header that disallows direct postings.
    pub is_placeholder: bool,
    /// Cash flow statement activity classification for this account.
    pub cash_flow_activity: CashFlowActivity,
    /// Whether this Asset account is treated as a cash equivalent for liquidity and cash flow.
    pub is_cash_equivalent: bool,
    /// Whether this account is archived from active selection lists.
    pub is_archived: bool,
    /// Number of nested descendant subaccounts under this account's path prefix.
    pub child_count: u32,
    /// RFC-3339 creation timestamp.
    pub created_at: String,
    /// Native per-currency balances computed from non-`Draft` postings on this account.
    pub balances: Vec<CurrencyBalance>,
    /// Rolled-up native balances summing this account and all descendant subaccounts.
    pub rollup_balances: Vec<CurrencyBalance>,
    /// Consolidated base-currency equivalent of [`Self::rollup_balances`], or `None` if an FX rate is missing.
    pub rollup_base_total_minor: Option<i64>,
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
    /// Marks this account as a group/header placeholder that aggregates subaccounts and rejects direct postings.
    #[serde(default)]
    pub is_placeholder: bool,
    /// Optional cash flow activity override; inferred from the path when omitted.
    #[serde(default)]
    pub cash_flow_activity: Option<CashFlowActivity>,
    /// Optional cash-equivalent override for Asset accounts; inferred from the path when omitted.
    #[serde(default)]
    pub is_cash_equivalent: Option<bool>,
}

const fn default_cascade_children() -> bool {
    true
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
    /// Optional placeholder toggle (`None` keeps existing value).
    #[serde(default)]
    pub is_placeholder: Option<bool>,
    /// Optional currency update (`None` keeps existing; `Some("")` clears to multi-currency when permitted).
    #[serde(default)]
    pub currency_code: Option<String>,
    /// Optional cash flow activity update (`None` keeps existing).
    #[serde(default)]
    pub cash_flow_activity: Option<CashFlowActivity>,
    /// Optional cash-equivalent update for Asset accounts (`None` keeps existing).
    #[serde(default)]
    pub is_cash_equivalent: Option<bool>,
    /// When `true` (default), renames matching descendant subaccounts under the renamed path prefix.
    #[serde(default = "default_cascade_children")]
    pub cascade_children: bool,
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

#[allow(clippy::struct_excessive_bools)]
struct AccountRow {
    id: String,
    path: String,
    canonical_path: String,
    account_type: AccountType,
    currency_code: Option<String>,
    description: String,
    is_system: bool,
    is_placeholder: bool,
    is_archived: bool,
    created_at: String,
    cash_flow_activity: CashFlowActivity,
    is_cash_equivalent: bool,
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
            &hierarchy,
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

struct ValidatedCreateParams {
    parsed_path: AccountPath,
    account_type: AccountType,
    resolved_ccy: Option<String>,
    has_opening: bool,
    cash_flow_activity: CashFlowActivity,
    is_cash_equivalent: bool,
}

fn resolve_updated_classification(
    existing: &AccountIdentity,
    parsed_path: &AccountPath,
    cash_flow_activity: Option<CashFlowActivity>,
    is_cash_equivalent: Option<bool>,
) -> Result<(CashFlowActivity, bool), FinncaError> {
    let next_activity = cash_flow_activity.unwrap_or(existing.cash_flow_activity);
    let next_cash_equivalent = is_cash_equivalent.unwrap_or(existing.is_cash_equivalent);
    validate_cash_equivalent_flag(
        existing.account_type,
        parsed_path.as_str(),
        next_cash_equivalent,
    )?;
    Ok((next_activity, next_cash_equivalent))
}

fn validate_cash_equivalent_flag(
    account_type: AccountType,
    path: &str,
    is_cash_equivalent: bool,
) -> Result<(), FinncaError> {
    if is_cash_equivalent && !account_type.supports_cash_equivalent() {
        return Err(FinncaError::InvalidAccountPath {
            path: path.to_string(),
            reason: "cash-equivalent classification is only valid for Asset accounts".to_string(),
        });
    }
    Ok(())
}

fn ensure_opening_balance_account_type(
    account_type: AccountType,
    path: &str,
) -> Result<(), FinncaError> {
    if matches!(
        account_type,
        AccountType::Asset | AccountType::Liability | AccountType::Equity
    ) {
        return Ok(());
    }
    Err(FinncaError::InvalidAccountPath {
        path: path.to_string(),
        reason: "Opening balances require an Asset, Liability, or Equity account".to_string(),
    })
}

fn validate_create_account_params(
    conn: &Connection,
    path: &str,
    currency_code: Option<&str>,
    opening_balance_expression: Option<&str>,
    is_placeholder: bool,
    cash_flow_activity: Option<CashFlowActivity>,
    is_cash_equivalent: Option<bool>,
) -> Result<ValidatedCreateParams, FinncaError> {
    let parsed_path = AccountPath::parse(path)?;
    let account_type = parsed_path.account_type();
    if account_type == AccountType::Trading {
        return Err(FinncaError::InvalidAccountPath {
            path: parsed_path.as_str().to_string(),
            reason: "Trading accounts are system-managed and cannot be created manually"
                .to_string(),
        });
    }

    let trimmed_ccy = currency_code.map(str::trim).filter(|s| !s.is_empty());
    if account_type.is_single_currency_required() && !is_placeholder && trimmed_ccy.is_none() {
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

    let has_opening = opening_balance_expression
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());

    if has_opening {
        ensure_opening_balance_account_type(account_type, parsed_path.as_str())?;
    }

    if is_placeholder && has_opening {
        return Err(FinncaError::InvalidAccountPath {
            path: parsed_path.as_str().to_string(),
            reason: "Placeholder group accounts cannot carry opening balances".to_string(),
        });
    }

    if has_opening && parsed_path.canonical_key() == OPENING_BALANCES_CANONICAL {
        return Err(FinncaError::InvalidAccountPath {
            path: parsed_path.as_str().to_string(),
            reason: "Equity:Opening-Balances cannot have an opening balance against itself"
                .to_string(),
        });
    }

    let inferred = account_type.infer_classification(parsed_path.as_str());
    let resolved_activity = cash_flow_activity.unwrap_or(inferred.cash_flow_activity);
    let resolved_cash_equivalent = is_cash_equivalent.unwrap_or(inferred.is_cash_equivalent);
    validate_cash_equivalent_flag(account_type, parsed_path.as_str(), resolved_cash_equivalent)?;

    Ok(ValidatedCreateParams {
        parsed_path,
        account_type,
        resolved_ccy,
        has_opening,
        cash_flow_activity: resolved_activity,
        is_cash_equivalent: resolved_cash_equivalent,
    })
}

/// Creates a new flat-path account and optionally posts an atomic opening balance entry.
///
/// Normal-balance sign conventions for opening balance entries:
/// - `Asset` accounts receive `+opening_minor` (debit) and offset
///   `Equity:Opening-Balances` with `-opening_minor` (credit).
/// - `Liability` / `Equity` accounts receive `-opening_minor` (credit) and offset
///   `Equity:Opening-Balances` with `+opening_minor` (debit).
///
/// # Errors
///
/// Returns:
/// - [`FinncaError::InvalidAccountPath`] if `path` is malformed, uses `Trading:*`, marks a
///   placeholder with an opening balance, attempts an opening balance on an `Income`/`Expense`
///   account, or targets `Equity:Opening-Balances` itself,
/// - [`FinncaError::CurrencyMismatch`] if non-placeholder `Asset`/`Liability` omits `currency_code`,
///   the opening currency mismatches a pinned account currency, or `Equity:Opening-Balances` is
///   pinned to an incompatible currency,
/// - [`FinncaError::AccountArchived`] if any ancestor prefix or `Equity:Opening-Balances` is archived,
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
        is_placeholder,
        cash_flow_activity,
        is_cash_equivalent,
    } = input;

    let validated = validate_create_account_params(
        conn,
        &path,
        currency_code.as_deref(),
        opening_balance_expression.as_deref(),
        is_placeholder,
        cash_flow_activity,
        is_cash_equivalent,
    )?;

    let account_id = Uuid::now_v7().to_string();
    let now_iso = Utc::now().to_rfc3339();
    let canonical_path = validated.parsed_path.canonical_key();
    let trimmed_description = description.trim().to_string();

    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to begin create_account transaction", &err))?;

        ensure_ancestors_not_archived(&tx, &canonical_path)?;

        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM accounts WHERE canonical_path = ?1)",
                params![canonical_path],
                |row| row.get(0),
            )
            .map_err(|err| map_sqlite_error("failed to check duplicate account path", &err))?;

        if exists {
            return Err(FinncaError::DuplicateAccountPath {
                path: validated.parsed_path.as_str().to_string(),
            });
        }

        tx.execute(
            "INSERT INTO accounts
                (id, path, canonical_path, account_type, currency_code, description, is_system, is_placeholder, is_archived, created_at, cash_flow_activity, is_cash_equivalent)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, 0, ?8, ?9, ?10)",
            params![
                account_id,
                validated.parsed_path.as_str(),
                canonical_path,
                account_type_to_str(validated.account_type),
                validated.resolved_ccy.as_deref(),
                trimmed_description,
                i64::from(is_placeholder),
                now_iso,
                validated.cash_flow_activity.as_str(),
                i64::from(validated.is_cash_equivalent),
            ],
        )
        .map_err(|err| map_sqlite_error("failed to insert account", &err))?;

        if validated.has_opening
            && let Some(expr) = opening_balance_expression
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            post_opening_balance(
                &tx,
                &OpeningBalanceParams {
                    account_id: &account_id,
                    account_path: &validated.parsed_path,
                    account_currency: validated.resolved_ccy.as_deref(),
                    expr,
                    opening_balance_date: opening_balance_date.as_deref(),
                    opening_balance_currency: opening_balance_currency.as_deref(),
                    now_iso: &now_iso,
                },
            )?;
        }

        record_audit_event(
            &tx,
            "account.create",
            "account",
            &account_id,
            &format!("Created account '{}'", validated.parsed_path.as_str()),
            None,
            Some(&serde_json::json!({
                "id": account_id,
                "path": validated.parsed_path.as_str(),
                "accountType": account_type_to_str(validated.account_type),
                "currencyCode": validated.resolved_ccy,
                "isPlaceholder": is_placeholder,
                "cashFlowActivity": validated.cash_flow_activity.as_str(),
                "isCashEquivalent": validated.is_cash_equivalent,
            })),
            None,
        )?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit create_account transaction", &err))?;
    }

    load_account_item(conn, &account_id)
}

fn rename_descendant_accounts(
    tx: &Transaction<'_>,
    descendant_updates: &[(String, String, String)],
) -> Result<(), FinncaError> {
    let mut stmt = tx
        .prepare(
            "UPDATE accounts
             SET path = ?1, canonical_path = ?2
             WHERE id = ?3",
        )
        .map_err(|err| map_sqlite_error("failed to prepare descendant account rename", &err))?;
    for (child_id, child_path, child_canonical) in descendant_updates {
        stmt.execute(params![child_path, child_canonical, child_id])
            .map_err(|err| map_sqlite_error("failed to cascade descendant account rename", &err))?;
    }
    Ok(())
}

fn collect_descendant_renames(
    tx: &Transaction<'_>,
    account_id: &str,
    existing: &AccountIdentity,
    new_path: &AccountPath,
) -> Result<Vec<(String, String, String)>, FinncaError> {
    let child_like = format!("{}:%", escape_like_pattern(&existing.canonical_path));
    let old_len = existing.path.len();
    let mut stmt = tx
        .prepare(
            "SELECT id, path
             FROM accounts
             WHERE canonical_path LIKE ?1 ESCAPE '\\' AND id != ?2",
        )
        .map_err(|err| map_sqlite_error("failed to query descendant accounts for rename", &err))?;
    let rows = stmt
        .query_map(params![child_like, account_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to map descendant accounts for rename", &err))?;

    let mut updates = Vec::new();
    for item in rows {
        let (child_id, child_path) =
            item.map_err(|err| map_sqlite_error("failed to read descendant account row", &err))?;
        let Some(suffix) = child_path.get(old_len..) else {
            continue;
        };
        let parsed_child = AccountPath::parse(&format!("{}{}", new_path.as_str(), suffix))?;
        if parsed_child.as_str() == new_path.as_str() {
            return Err(FinncaError::InvalidAccountPath {
                path: new_path.as_str().to_string(),
                reason: "cannot rename an account into its own subtree".to_string(),
            });
        }
        updates.push((
            child_id,
            parsed_child.as_str().to_string(),
            parsed_child.canonical_key(),
        ));
    }
    Ok(updates)
}

fn validate_account_state_transition(
    tx: &Transaction<'_>,
    account_id: &str,
    existing: &AccountIdentity,
    parsed_path: &AccountPath,
    next_placeholder: bool,
    next_currency: Option<&str>,
) -> Result<(), FinncaError> {
    let placeholder_enabling = !existing.is_placeholder && next_placeholder;
    let currency_changing = next_currency != existing.currency_code.as_deref();

    if placeholder_enabling || currency_changing {
        let posting_count = count_rows_referencing_account(
            tx,
            "SELECT COUNT(*) FROM postings WHERE account_id = ?1",
            account_id,
            "postings",
        )?;
        let reconciliation_count = count_rows_referencing_account(
            tx,
            "SELECT COUNT(*) FROM reconciliations WHERE account_id = ?1",
            account_id,
            "reconciliations",
        )?;
        if posting_count > 0 || reconciliation_count > 0 {
            return Err(FinncaError::AccountInUse {
                message: if placeholder_enabling {
                    format!(
                        "Account '{}' has {} posting(s) and cannot be converted into a placeholder group.",
                        existing.path, posting_count
                    )
                } else {
                    format!(
                        "Account '{}' currency cannot be changed after postings or reconciliations exist.",
                        existing.path
                    )
                },
            });
        }
    }

    if placeholder_enabling {
        let scheduled_count = count_scheduled_entries_referencing_account(tx, account_id)?;
        let rule_count = count_rows_referencing_account(
            tx,
            "SELECT COUNT(*) FROM automation_rules WHERE target_account_id = ?1",
            account_id,
            "automation rules",
        )?;
        if scheduled_count > 0 || rule_count > 0 {
            return Err(FinncaError::AccountInUse {
                message: format!(
                    "Account '{}' is referenced by scheduled entries or automation rules and cannot become a placeholder group.",
                    existing.path
                ),
            });
        }
    }

    if existing.account_type.is_single_currency_required()
        && !next_placeholder
        && next_currency.is_none()
    {
        return Err(FinncaError::CurrencyMismatch {
            account_path: parsed_path.as_str().to_string(),
            expected: "configured single currency".to_string(),
            actual: "none".to_string(),
        });
    }

    Ok(())
}

/// Renames a user account (cascading descendant subaccounts and budget prefixes when enabled),
/// updates its description, or adjusts placeholder/currency settings on unused accounts.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `input.id` does not exist,
/// [`FinncaError::InvalidAccountPath`] if the account is system-managed, the new path is invalid,
/// or its root segment changes `account_type`, [`FinncaError::AccountInUse`] if currency or
/// placeholder state is changed on a referenced account, [`FinncaError::DuplicateAccountPath`] if
/// any target canonical path collides with another account, or [`FinncaError::StorageError`] on DB failure.
#[allow(clippy::too_many_lines)]
pub fn update_account(
    conn: &mut Connection,
    input: UpdateAccountInput,
) -> Result<AccountListItem, FinncaError> {
    let UpdateAccountInput {
        id,
        path,
        description,
        is_placeholder,
        currency_code,
        cash_flow_activity,
        is_cash_equivalent,
        cascade_children,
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
        let existing_description: String = tx
            .query_row(
                "SELECT description FROM accounts WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .map_err(|err| map_sqlite_error("failed to load account description", &err))?;
        let before_snapshot = serde_json::json!({
            "id": id,
            "path": existing.path,
            "currencyCode": existing.currency_code,
            "description": existing_description,
            "isPlaceholder": existing.is_placeholder,
            "cashFlowActivity": existing.cash_flow_activity.as_str(),
            "isCashEquivalent": existing.is_cash_equivalent,
        });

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
        if existing.canonical_path != canonical_path && !existing.is_archived {
            ensure_ancestors_not_archived(&tx, &canonical_path)?;
        }

        let descendant_updates = if existing.path != parsed_path.as_str() && cascade_children {
            collect_descendant_renames(&tx, &id, &existing, &parsed_path)?
        } else {
            Vec::new()
        };

        let mut subtree_ids: HashSet<String> = HashSet::with_capacity(descendant_updates.len() + 1);
        subtree_ids.insert(id.clone());
        for (child_id, _, _) in &descendant_updates {
            subtree_ids.insert(child_id.clone());
        }

        ensure_no_path_collision(&tx, &canonical_path, parsed_path.as_str(), &subtree_ids)?;
        for (_, child_path, child_canonical) in &descendant_updates {
            ensure_no_path_collision(&tx, child_canonical, child_path, &subtree_ids)?;
        }

        let next_placeholder = is_placeholder.unwrap_or(existing.is_placeholder);
        let next_currency = match currency_code.as_deref().map(str::trim) {
            None => existing.currency_code.clone(),
            Some("") => None,
            Some(code) => Some(lookup_currency(&tx, code)?.code),
        };
        let (next_activity, next_cash_equivalent) = resolve_updated_classification(
            &existing,
            &parsed_path,
            cash_flow_activity,
            is_cash_equivalent,
        )?;

        validate_account_state_transition(
            &tx,
            &id,
            &existing,
            &parsed_path,
            next_placeholder,
            next_currency.as_deref(),
        )?;

        tx.execute(
            "UPDATE accounts
             SET path = ?1, canonical_path = ?2, description = ?3, is_placeholder = ?4, currency_code = ?5,
                 cash_flow_activity = ?6, is_cash_equivalent = ?7
             WHERE id = ?8",
            params![
                parsed_path.as_str(),
                canonical_path,
                description.trim(),
                i64::from(next_placeholder),
                next_currency.as_deref(),
                next_activity.as_str(),
                i64::from(next_cash_equivalent),
                id,
            ],
        )
        .map_err(|err| map_sqlite_error("failed to update account", &err))?;

        rename_descendant_accounts(&tx, &descendant_updates)?;

        if existing.path != parsed_path.as_str() {
            cascade_budget_prefix_rename(
                &tx,
                &existing.path,
                parsed_path.as_str(),
                cascade_children,
            )?;
        }

        let after_snapshot = serde_json::json!({
            "id": id,
            "path": parsed_path.as_str(),
            "currencyCode": next_currency,
            "description": description.trim(),
            "isPlaceholder": next_placeholder,
            "cashFlowActivity": next_activity.as_str(),
            "isCashEquivalent": next_cash_equivalent,
        });
        record_audit_event(
            &tx,
            "account.update",
            "account",
            &id,
            &format!("Updated account '{}'", parsed_path.as_str()),
            Some(&before_snapshot),
            Some(&after_snapshot),
            None,
        )?;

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
/// [`FinncaError::InvalidAccountPath`] if the account is system-managed,
/// [`FinncaError::AccountArchived`] if restoring a subaccount beneath an archived parent, or
/// [`FinncaError::StorageError`] if database operations fail.
pub fn archive_account(
    conn: &mut Connection,
    account_id: &str,
    archived: bool,
) -> Result<AccountListItem, FinncaError> {
    archive_account_with_options(conn, account_id, archived, false)
}

/// Archives or unarchives a non-system account with optional cascading to descendant subaccounts.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`] if `account_id` does not exist,
/// [`FinncaError::InvalidAccountPath`] if the account is system-managed,
/// [`FinncaError::AccountArchived`] if restoring a subaccount beneath an archived parent, or
/// [`FinncaError::StorageError`] if database operations fail.
pub fn archive_account_with_options(
    conn: &mut Connection,
    account_id: &str,
    archived: bool,
    cascade_children: bool,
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

        if !archived {
            ensure_ancestors_not_archived(&tx, &existing.canonical_path)?;
        }

        tx.execute(
            "UPDATE accounts SET is_archived = ?1 WHERE id = ?2",
            params![i64::from(archived), account_id],
        )
        .map_err(|err| map_sqlite_error("failed to update account archive state", &err))?;

        if cascade_children {
            let child_like = format!("{}:%", escape_like_pattern(&existing.canonical_path));
            tx.execute(
                "UPDATE accounts
                 SET is_archived = ?1
                 WHERE canonical_path LIKE ?2 ESCAPE '\\' AND is_system = 0",
                params![i64::from(archived), child_like],
            )
            .map_err(|err| {
                map_sqlite_error(
                    "failed to cascade account archive state to subaccounts",
                    &err,
                )
            })?;
        }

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
    let child_like = format!("{}:%", escape_like_pattern(&existing.canonical_path));
    let subaccount_count = count_rows_with_param(
        &tx,
        "SELECT COUNT(*) FROM accounts WHERE canonical_path LIKE ?1 ESCAPE '\\' AND id != ?2",
        params![child_like, account_id],
        "subaccounts",
    )?;
    let budget_count = count_rows_referencing_account(
        &tx,
        "SELECT COUNT(*) FROM budgets WHERE LOWER(account_path_prefix) = ?1",
        &existing.canonical_path,
        "budgets",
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
    if subaccount_count > 0 {
        blocking_parts.push(format!("{subaccount_count} subaccount(s)"));
    }
    if budget_count > 0 {
        blocking_parts.push(format!("{budget_count} budget rule(s)"));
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

fn count_rows_with_param<P: rusqlite::Params>(
    tx: &Transaction<'_>,
    sql: &str,
    params: P,
    label: &str,
) -> Result<u64, FinncaError> {
    let raw: i64 = tx.query_row(sql, params, |row| row.get(0)).map_err(|err| {
        map_sqlite_error(
            &format!("failed to check {label} referencing account"),
            &err,
        )
    })?;
    u64::try_from(raw).map_err(|err| FinncaError::StorageError {
        message: format!("{label} reference count out of range ({raw}): {err}"),
    })
}

fn count_rows_referencing_account(
    tx: &Transaction<'_>,
    sql: &str,
    account_id: &str,
    label: &str,
) -> Result<u64, FinncaError> {
    count_rows_with_param(tx, sql, params![account_id], label)
}

fn ancestor_canonical_prefixes(canonical_path: &str) -> Vec<String> {
    let segments: Vec<&str> = canonical_path.split(':').collect();
    if segments.len() <= 2 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(segments.len() - 2);
    for len in 2..segments.len() {
        out.push(segments[..len].join(":"));
    }
    out
}

fn ensure_ancestors_not_archived(
    conn: &Connection,
    canonical_path: &str,
) -> Result<(), FinncaError> {
    for prefix in ancestor_canonical_prefixes(canonical_path) {
        let archived_parent: Option<String> = conn
            .query_row(
                "SELECT path FROM accounts WHERE canonical_path = ?1 AND is_archived = 1",
                params![prefix],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| map_sqlite_error("failed to check archived ancestor account", &err))?;
        if let Some(parent_path) = archived_parent {
            return Err(FinncaError::AccountArchived { path: parent_path });
        }
    }
    Ok(())
}

fn ensure_no_path_collision(
    tx: &Transaction<'_>,
    canonical_path: &str,
    display_path: &str,
    ignored_ids: &HashSet<String>,
) -> Result<(), FinncaError> {
    let existing_id: Option<String> = tx
        .query_row(
            "SELECT id FROM accounts WHERE canonical_path = ?1",
            params![canonical_path],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to check account path collision", &err))?;

    if let Some(found_id) = existing_id
        && !ignored_ids.contains(&found_id)
    {
        return Err(FinncaError::DuplicateAccountPath {
            path: display_path.to_string(),
        });
    }
    Ok(())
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
    ensure_opening_balance_account_type(ob.account_path.account_type(), ob.account_path.as_str())?;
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
    let opening_minor = validate_safe_js_minor(opening_minor, ob.expr)?;

    let account_amount = if ob.account_path.account_type() == AccountType::Asset {
        opening_minor
    } else {
        opening_minor
            .checked_neg()
            .ok_or_else(|| FinncaError::InvalidAmount {
                input: ob.expr.to_string(),
                reason: "opening balance overflows signed 64-bit minor units".to_string(),
            })?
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
         VALUES (?1, ?2, ?3, '', 'Draft', 'Quick', '', NULL, NULL, ?4, ?4)",
        params![entry_id, entry_date, "Opening balance", ob.now_iso],
    )
    .map_err(|err| map_sqlite_error("failed to insert opening balance journal entry", &err))?;

    insert_opening_balance_postings(
        tx,
        &entry_id,
        ob.account_id,
        &equity_account_id,
        &ob_meta.code,
        account_amount,
        equity_amount,
    )?;

    verify_entry_balanced_in_db(tx, &entry_id)?;
    super::ledger::post_entry_in_tx(tx, &entry_id, ob.now_iso)?;

    record_audit_event(
        tx,
        "account.opening_balance",
        "journal_entry",
        &entry_id,
        &format!(
            "Posted opening balance {opening_minor} {} for account '{}' on {entry_date}",
            ob_meta.code,
            ob.account_path.as_str()
        ),
        None,
        Some(&serde_json::json!({
            "entryDate": entry_date,
            "accountId": ob.account_id,
            "accountPath": ob.account_path.as_str(),
            "currencyCode": ob_meta.code,
            "amountMinor": account_amount,
            "equityAccountId": equity_account_id,
        })),
        None,
    )?;
    Ok(())
}

fn insert_opening_balance_postings(
    tx: &Transaction<'_>,
    entry_id: &str,
    account_id: &str,
    equity_account_id: &str,
    currency_code: &str,
    account_amount: i64,
    equity_amount: i64,
) -> Result<(), FinncaError> {
    let mut stmt = tx
        .prepare(
            "INSERT INTO postings
                (id, entry_id, account_id, currency_code, amount_minor, memo, fx_rate_id, reconcile_state, reconciliation_id, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, 'Opening balance', NULL, ?6, NULL, ?7)",
        )
        .map_err(|err| map_sqlite_error("failed to prepare opening balance posting insert", &err))?;

    for (sort_order, (target_account_id, amount_minor)) in [
        (account_id, account_amount),
        (equity_account_id, equity_amount),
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
            currency_code,
            amount_minor,
            ReconcileState::Uncleared.as_str(),
            order_i64,
        ])
        .map_err(|err| map_sqlite_error("failed to insert opening balance posting", &err))?;
    }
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

#[allow(clippy::struct_excessive_bools)]
struct AccountIdentity {
    path: String,
    canonical_path: String,
    account_type: AccountType,
    currency_code: Option<String>,
    is_system: bool,
    is_placeholder: bool,
    is_archived: bool,
    cash_flow_activity: CashFlowActivity,
    is_cash_equivalent: bool,
}

type RawIdentityTuple = (
    String,
    String,
    String,
    Option<String>,
    i64,
    i64,
    i64,
    String,
    i64,
);

fn load_account_identity(
    conn: &Connection,
    account_id: &str,
) -> Result<AccountIdentity, FinncaError> {
    let row_opt: Option<RawIdentityTuple> = conn
        .query_row(
            "SELECT path, canonical_path, account_type, currency_code, is_system, is_placeholder, is_archived, cash_flow_activity, is_cash_equivalent
             FROM accounts WHERE id = ?1",
            params![account_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load account metadata", &err))?;

    let Some((
        path,
        canonical_path,
        type_str,
        currency_code,
        is_system_i64,
        is_placeholder_i64,
        is_archived_i64,
        activity_raw,
        is_cash_equivalent_i64,
    )) = row_opt
    else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };

    Ok(AccountIdentity {
        path,
        canonical_path,
        account_type: account_type_from_str(&type_str)?,
        currency_code,
        is_system: is_system_i64 != 0,
        is_placeholder: is_placeholder_i64 != 0,
        is_archived: is_archived_i64 != 0,
        cash_flow_activity: CashFlowActivity::from_str_db(&activity_raw)?,
        is_cash_equivalent: is_cash_equivalent_i64 != 0,
    })
}

pub(super) fn load_account_item(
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

    let hierarchy = query_all_account_hierarchy(conn)?;
    let balances_by_account = query_all_native_balances(conn)?;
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
        &hierarchy,
        &balances_by_account,
        &base_meta,
        &fx_graph,
        &mut currency_cache,
    )
}

fn cascade_budget_prefix_rename(
    tx: &Transaction<'_>,
    old_path: &str,
    new_path: &str,
    include_descendants: bool,
) -> Result<(), FinncaError> {
    let old_lower = old_path.to_ascii_lowercase();
    let child_like = format!("{}:%", escape_like_pattern(&old_lower));
    let affected_budgets = {
        let mut stmt = tx
            .prepare(
                "SELECT id, account_path_prefix
                 FROM budgets
                 WHERE LOWER(account_path_prefix) = ?1
                    OR (?2 AND LOWER(account_path_prefix) LIKE ?3 ESCAPE '\\')",
            )
            .map_err(|err| map_sqlite_error("failed to query budgets for path rename", &err))?;
        let rows = stmt
            .query_map(
                params![old_lower, i64::from(include_descendants), child_like],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .map_err(|err| map_sqlite_error("failed to map budget path rename rows", &err))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(
                item.map_err(|err| map_sqlite_error("failed to read budget rename row", &err))?,
            );
        }
        out
    };

    for (budget_id, old_prefix) in affected_budgets {
        let updated_prefix = if old_prefix.eq_ignore_ascii_case(old_path) {
            new_path.to_string()
        } else if let Some(suffix) = old_prefix.get(old_path.len()..) {
            format!("{new_path}{suffix}")
        } else {
            continue;
        };
        tx.execute(
            "UPDATE budgets SET account_path_prefix = ?1 WHERE id = ?2",
            params![updated_prefix, budget_id],
        )
        .map_err(|err| map_sqlite_error("failed to cascade account rename to budget", &err))?;
    }
    Ok(())
}

type RawAccountTuple = (
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    i64,
    i64,
    i64,
    String,
    String,
    i64,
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
        row.get(8)?,
        row.get(9)?,
        row.get(10)?,
        row.get(11)?,
    ))
}

fn parse_account_row(raw: RawAccountTuple) -> Result<AccountRow, FinncaError> {
    let (
        id,
        path,
        canonical_path,
        type_str,
        currency_code,
        description,
        is_system,
        is_placeholder,
        is_archived,
        created_at,
        activity_raw,
        is_cash_equivalent_i64,
    ) = raw;
    Ok(AccountRow {
        id,
        path,
        canonical_path,
        account_type: account_type_from_str(&type_str)?,
        currency_code,
        description,
        is_system: is_system != 0,
        is_placeholder: is_placeholder != 0,
        is_archived: is_archived != 0,
        created_at,
        cash_flow_activity: CashFlowActivity::from_str_db(&activity_raw)?,
        is_cash_equivalent: is_cash_equivalent_i64 != 0,
    })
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

#[allow(clippy::too_many_arguments)]
fn build_account_list_item(
    conn: &Connection,
    row: AccountRow,
    posting_count: u32,
    last_activity_date: Option<String>,
    hierarchy: &[HierarchyNode],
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

    let prefix = format!("{}:", row.canonical_path);
    let mut child_count = 0_u32;
    let mut rollup_totals: BTreeMap<String, i64> = BTreeMap::new();

    if let Some(direct) = balances_by_account.get(&row.id) {
        for (ccy, amount) in direct {
            let slot = rollup_totals.entry(ccy.clone()).or_insert(0);
            *slot = checked_add_i64(*slot, *amount, "account rollup balance")?;
        }
    }

    for node in hierarchy {
        if node.id != row.id && node.canonical_path.starts_with(&prefix) {
            child_count = child_count.saturating_add(1);
            if let Some(child_bals) = balances_by_account.get(&node.id) {
                for (ccy, amount) in child_bals {
                    let slot = rollup_totals.entry(ccy.clone()).or_insert(0);
                    *slot = checked_add_i64(*slot, *amount, "account rollup balance")?;
                }
            }
        }
    }

    let rollup_balances = if child_count == 0 {
        balances.clone()
    } else {
        let non_zero_rollup: Vec<(String, i64)> = rollup_totals
            .into_iter()
            .filter(|(_, amt)| *amt != 0)
            .collect();
        convert_currency_balances(
            conn,
            non_zero_rollup,
            row.currency_code.as_deref(),
            base_meta,
            fx_graph,
            currency_cache,
        )?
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

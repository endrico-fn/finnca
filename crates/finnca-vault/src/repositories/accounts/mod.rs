//! Account chart hierarchy, multi-currency balance rollups, lifecycle mutations, and opening balances.

mod mutations;
mod opening_balance;
mod queries;

pub use mutations::{
    archive_account, archive_account_with_options, create_account, delete_account, update_account,
};
pub(super) use queries::load_account_item;
pub use queries::{get_account_detail, list_accounts};

use std::collections::HashMap;

use finnca_core::{AccountType, CashFlowActivity, FinncaError, JournalStatus, ReconcileState};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{CurrencyMeta, account_type_from_str, lookup_currency, map_sqlite_error};

/// Balance held by an account in a single currency, with optional base-currency conversion.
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
    /// Optional `YYYY-MM-DD` posting date for the opening balance (defaults to today's local date).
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
pub(super) struct AccountRow {
    pub(super) id: String,
    pub(super) path: String,
    pub(super) canonical_path: String,
    pub(super) account_type: AccountType,
    pub(super) currency_code: Option<String>,
    pub(super) description: String,
    pub(super) is_system: bool,
    pub(super) is_placeholder: bool,
    pub(super) is_archived: bool,
    pub(super) created_at: String,
    pub(super) cash_flow_activity: CashFlowActivity,
    pub(super) is_cash_equivalent: bool,
}

#[allow(clippy::struct_excessive_bools)]
pub(super) struct AccountIdentity {
    pub(super) path: String,
    pub(super) canonical_path: String,
    pub(super) account_type: AccountType,
    pub(super) currency_code: Option<String>,
    pub(super) is_system: bool,
    pub(super) is_placeholder: bool,
    pub(super) is_archived: bool,
    pub(super) cash_flow_activity: CashFlowActivity,
    pub(super) is_cash_equivalent: bool,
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

pub(super) fn load_account_identity(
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

pub(super) type RawAccountTuple = (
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

pub(super) fn map_account_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawAccountTuple> {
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

pub(super) fn parse_account_row(raw: RawAccountTuple) -> Result<AccountRow, FinncaError> {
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

pub(super) fn lookup_currency_cached(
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

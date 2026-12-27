//! Opening-balance journal generation for Asset, Liability, and Equity accounts.

use finnca_core::{
    AccountPath, AccountType, FinncaError, ReconcileState, ensure_date_unlocked,
    evaluate_expression, parse_decimal_to_minor, validate_safe_js_minor,
};
use rusqlite::{Transaction, params};
use uuid::Uuid;

use crate::settings::{AccountingPolicy, load_settings};
use crate::time::today_local_iso;

use super::super::audit::record_audit_event;
use super::super::ledger;
use super::super::{
    CurrencyMeta, ensure_opening_balances_account_for_currency, lookup_currency, map_sqlite_error,
    verify_entry_balanced_in_db,
};

pub(super) fn ensure_opening_balance_account_type(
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

pub(super) struct OpeningBalanceParams<'a> {
    pub(super) account_id: &'a str,
    pub(super) account_path: &'a AccountPath,
    pub(super) account_currency: Option<&'a str>,
    pub(super) expr: &'a str,
    pub(super) opening_balance_date: Option<&'a str>,
    pub(super) opening_balance_currency: Option<&'a str>,
    pub(super) now_iso: &'a str,
}

pub(super) fn post_opening_balance(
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
        .map_or_else(today_local_iso, str::to_string);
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
    ledger::post_entry_in_tx(tx, &entry_id, ob.now_iso)?;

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

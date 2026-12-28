//! Two-account quick-entry creation and Selinger FX clearing persistence.

use finnca_core::{
    FinncaError, QuickAccountRef, QuickCompileInput, ReconcileState, compile_quick_entry,
    ensure_date_unlocked,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use uuid::Uuid;

use crate::repositories::ledger::{CreateQuickEntryInput, LedgerEntryDetail, get_entry};
use crate::repositories::tags::sync_entry_tags;
use crate::repositories::{
    CurrencyMeta, account_type_from_str, ensure_trading_fx_account, lookup_currency,
    map_sqlite_error, normalize_optional, verify_entry_balanced_in_db,
};
use crate::settings::{AccountingPolicy, EntryMode, load_settings};
use crate::time::utc_now_iso;

use super::{
    NewEntryHeader, canonical_fingerprint, insert_journal_entry_header, lookup_idempotent_entry,
    post_entry_in_tx, record_entry_created_audit, sorted_tag_fingerprint, verify_idempotent_replay,
};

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
    let fingerprint = canonical_fingerprint(&[
        "quick",
        &format!("{:?}", input.kind),
        input.entry_date.trim(),
        input.description.trim(),
        input.payee.trim(),
        &input.from_account_id,
        &input.to_account_id,
        input.amount_expression.trim(),
        input.currency_code.as_deref().unwrap_or(""),
        input.target_amount_expression.as_deref().unwrap_or(""),
        input.fx_rate_decimal.as_deref().unwrap_or(""),
        &sorted_tag_fingerprint(&input.tags),
        if input.save_as_draft {
            "draft"
        } else {
            "posted"
        },
        input.reference_no.as_deref().unwrap_or(""),
    ]);

    let CreateQuickEntryInput {
        kind,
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
        && let Some(existing) = lookup_idempotent_entry(tx, key)?
    {
        return verify_idempotent_replay(existing, &fingerprint, key);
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
    if !kind.allows(from_account.account_type, to_account.account_type) {
        return Err(FinncaError::QuickEntryKindMismatch {
            kind,
            from_account_type: from_account.account_type,
            to_account_type: to_account.account_type,
        });
    }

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
            request_fingerprint: Some(&fingerprint),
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
    pub(crate) request_fingerprint: Option<&'a str>,
}

pub(crate) fn resolve_quick_currencies(
    conn: &Connection,
    from_account: &QuickAccountRef,
    to_account: &QuickAccountRef,
    explicit_currency: Option<&str>,
    base_currency: &str,
) -> Result<(CurrencyMeta, CurrencyMeta), FinncaError> {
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
    let now_iso = utc_now_iso();

    insert_journal_entry_header(
        tx,
        &NewEntryHeader {
            id: &entry_id,
            entry_date: meta.entry_date,
            description: meta.description.trim(),
            payee: meta.payee.trim(),
            entry_mode: EntryMode::Quick,
            reference_no: normalize_optional(meta.reference_no).unwrap_or(""),
            reversal_of_id: None,
            idempotency_key: meta.idempotency_key,
            request_fingerprint: meta.request_fingerprint,
            timestamp: &now_iso,
        },
    )?;

    insert_quick_postings(tx, &entry_id, &compiled.postings, fx_rate_id.as_deref())?;
    sync_entry_tags(tx, &entry_id, meta.tags)?;
    verify_entry_balanced_in_db(tx, &entry_id)?;
    if !meta.save_as_draft {
        post_entry_in_tx(tx, &entry_id, &now_iso)?;
    }
    record_entry_created_audit(
        tx,
        &entry_id,
        meta.entry_date,
        if meta.save_as_draft {
            "Draft"
        } else {
            "Posted"
        },
    )?;

    Ok(entry_id)
}

pub(crate) fn load_quick_account_ref(
    conn: &Connection,
    account_id: &str,
) -> Result<QuickAccountRef, FinncaError> {
    let row_opt: Option<(String, String, String, Option<String>, i64, i64)> = conn
        .query_row(
            "SELECT id, path, account_type, currency_code, is_archived, is_placeholder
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
                    row.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load quick entry account", &err))?;

    let Some((id, path, type_raw, currency_code, is_archived, is_placeholder)) = row_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };

    if is_placeholder != 0 {
        return Err(FinncaError::InvalidAccountPath {
            path,
            reason: "placeholder group accounts cannot receive direct postings".to_string(),
        });
    }

    Ok(QuickAccountRef {
        id,
        path,
        account_type: account_type_from_str(&type_raw)?,
        currency_code,
        is_archived: is_archived != 0,
    })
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

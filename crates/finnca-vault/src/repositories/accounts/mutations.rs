//! Account creation, renaming/cascading updates, archival, and deletion mutations.

use std::collections::HashSet;

use finnca_core::{AccountPath, AccountType, CashFlowActivity, FinncaError};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use uuid::Uuid;

use crate::time::utc_now_iso;

use super::super::audit::record_audit_event;
use super::super::{
    OPENING_BALANCES_CANONICAL, account_type_to_str, canonical_subtree_bounds, lookup_currency,
    map_sqlite_error,
};
use super::opening_balance::{
    OpeningBalanceParams, ensure_opening_balance_account_type, post_opening_balance,
};
use super::{
    AccountIdentity, AccountListItem, CreateAccountInput, UpdateAccountInput,
    load_account_identity, load_account_item,
};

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
    let now_iso = utc_now_iso();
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
    let (range_lo, range_hi) = canonical_subtree_bounds(&existing.canonical_path);
    let old_segment_count = existing.path.split(':').count();
    let mut stmt = tx
        .prepare(
            "SELECT id, path
             FROM accounts
             WHERE canonical_path >= ?1 AND canonical_path < ?2 AND id != ?3",
        )
        .map_err(|err| map_sqlite_error("failed to query descendant accounts for rename", &err))?;
    let rows = stmt
        .query_map(params![range_lo, range_hi, account_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to map descendant accounts for rename", &err))?;

    let mut updates = Vec::new();
    for item in rows {
        let (child_id, child_path) =
            item.map_err(|err| map_sqlite_error("failed to read descendant account row", &err))?;
        let remaining_segments: Vec<&str> = child_path.split(':').skip(old_segment_count).collect();
        if remaining_segments.is_empty() {
            continue;
        }
        let next_raw = format!("{}:{}", new_path.as_str(), remaining_segments.join(":"));
        let parsed_child = AccountPath::parse(&next_raw)?;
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

        // Two-phase path & canonical_path update when descendants move together so renaming a
        // parent into one of its descendants' paths (e.g. `Assets:Bank` -> `Assets:Bank:Checking`)
        // never triggers transient SQLite UNIQUE constraint collisions on `path` or `canonical_path`.
        if !descendant_updates.is_empty() {
            let mut stage_stmt = tx
                .prepare("UPDATE accounts SET path = ?1, canonical_path = ?1 WHERE id = ?2")
                .map_err(|err| map_sqlite_error("failed to prepare staged account rename", &err))?;
            stage_stmt
                .execute(params![format!("__finnca_rename__{id}"), id])
                .map_err(|err| map_sqlite_error("failed to stage parent account rename", &err))?;
            for (child_id, _, _) in &descendant_updates {
                stage_stmt
                    .execute(params![format!("__finnca_rename__{child_id}"), child_id])
                    .map_err(|err| {
                        map_sqlite_error("failed to stage descendant account rename", &err)
                    })?;
            }
        }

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
            let (range_lo, range_hi) = canonical_subtree_bounds(&existing.canonical_path);
            tx.execute(
                "UPDATE accounts
                 SET is_archived = ?1
                 WHERE canonical_path >= ?2 AND canonical_path < ?3 AND is_system = 0",
                params![i64::from(archived), range_lo, range_hi],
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
    let (range_lo, range_hi) = canonical_subtree_bounds(&existing.canonical_path);
    let subaccount_count = count_rows_with_param(
        &tx,
        "SELECT COUNT(*) FROM accounts WHERE canonical_path >= ?1 AND canonical_path < ?2 AND id != ?3",
        params![range_lo, range_hi, account_id],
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

fn cascade_budget_prefix_rename(
    tx: &Transaction<'_>,
    old_path: &str,
    new_path: &str,
    include_descendants: bool,
) -> Result<(), FinncaError> {
    let old_lower = old_path.to_lowercase();
    let old_segments: Vec<&str> = old_lower.split(':').collect();
    let affected_budgets = {
        let mut stmt = tx
            .prepare("SELECT id, account_path_prefix FROM budgets")
            .map_err(|err| map_sqlite_error("failed to query budgets for path rename", &err))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|err| map_sqlite_error("failed to map budget path rename rows", &err))?;
        let mut out = Vec::new();
        for item in rows {
            let (id, prefix) =
                item.map_err(|err| map_sqlite_error("failed to read budget rename row", &err))?;
            let prefix_lower = prefix.to_lowercase();
            let prefix_segments: Vec<&str> = prefix_lower.split(':').collect();
            let exact_match = prefix_segments == old_segments;
            let descendant_match = include_descendants
                && prefix_segments.len() > old_segments.len()
                && prefix_segments[..old_segments.len()] == old_segments[..];
            if exact_match || descendant_match {
                out.push((id, prefix, exact_match));
            }
        }
        out
    };

    for (budget_id, old_prefix, exact_match) in affected_budgets {
        let updated_prefix = if exact_match {
            new_path.to_string()
        } else {
            let suffix_segments: Vec<&str> =
                old_prefix.split(':').skip(old_segments.len()).collect();
            format!("{new_path}:{}", suffix_segments.join(":"))
        };
        tx.execute(
            "UPDATE budgets SET account_path_prefix = ?1 WHERE id = ?2",
            params![updated_prefix, budget_id],
        )
        .map_err(|err| map_sqlite_error("failed to cascade account rename to budget", &err))?;
    }
    Ok(())
}

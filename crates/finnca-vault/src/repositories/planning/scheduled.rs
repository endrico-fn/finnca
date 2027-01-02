//! Recurring scheduled entry templates, anchored recurrence rules, and due posting.

use std::collections::HashMap;

use finnca_core::{
    AccountType, FinncaError, QuickEntryKind, evaluate_expression, parse_decimal_to_minor,
    validate_iso_date, validate_safe_js_minor,
};
use jiff::civil::Date;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::settings::load_settings;
use crate::time::{
    checked_add_days, checked_add_months, days_between, last_day_of_month, parse_date, utc_now_iso,
};

use super::super::audit::record_audit_event;
use super::super::ledger::{
    CreateQuickEntryInput, LedgerEntryDetail, create_quick_entry_in_tx, get_entry,
};
use super::super::{
    ensure_account_eligible, lookup_currency, map_sqlite_error, normalize_optional,
    parse_count_u32, resolve_as_of_date,
};

/// Recurrence cadence for scheduled journal entry templates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum RecurrenceFrequency {
    /// Advances by 1 calendar day.
    Daily,
    /// Advances by 7 calendar days.
    Weekly,
    /// Advances by 14 calendar days.
    BiWeekly,
    /// Advances by 1 calendar month with end-of-month clamping.
    Monthly,
    /// Advances by 3 calendar months with end-of-month clamping.
    Quarterly,
    /// Advances by 12 calendar months with leap-day clamping.
    Yearly,
}

finnca_core::db_string_enum!(RecurrenceFrequency, "scheduled recurrence_rule" {
    Daily => "Daily",
    Weekly => "Weekly",
    BiWeekly => "BiWeekly",
    Monthly => "Monthly",
    Quarterly => "Quarterly",
    Yearly => "Yearly",
});

/// Quick-entry template stored inside `scheduled_entries.template_json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledEntryTemplate {
    /// Quick entry semantic kind (`Expense`, `Income`, `Transfer`).
    pub kind: QuickEntryKind,
    /// Default journal entry description.
    pub description: String,
    /// Default counterparty or merchant name.
    pub payee: String,
    /// Source account identifier (credited `-amount`).
    pub from_account_id: String,
    /// Destination account identifier (debited `+amount`).
    pub to_account_id: String,
    /// Arithmetic or decimal expression for the transaction amount.
    pub amount_expression: String,
    /// Optional currency override for multi-currency accounts.
    pub currency_code: Option<String>,
    /// Tag names applied when posted.
    pub tags: Vec<String>,
}

/// Input payload for creating or updating a scheduled recurring entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertScheduledInput {
    /// Existing scheduled entry ID when updating, or `None` to create.
    pub id: Option<String>,
    /// Display title for the recurring schedule.
    pub title: String,
    /// Recurrence interval rule.
    pub frequency: RecurrenceFrequency,
    /// Next scheduled due date (`YYYY-MM-DD`).
    pub next_due_date: String,
    /// Quick-entry template posted when executed.
    pub template: ScheduledEntryTemplate,
    /// Whether the entry is flagged for automatic posting prompt.
    pub auto_post: bool,
    /// Whether this schedule is active.
    pub is_active: bool,
    /// Optional preserved day-of-month anchor (`1..=31`) for monthly/quarterly/yearly recovery.
    #[serde(default)]
    pub anchor_day: Option<u8>,
    /// Optional inclusive end date (`YYYY-MM-DD`) after which the schedule deactivates.
    #[serde(default)]
    pub end_date: Option<String>,
}

/// Scheduled recurring entry with live due-status telemetry relative to `as_of_date`.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledEntryItem {
    /// Unique scheduled entry identifier (`UUID v7`).
    pub id: String,
    /// Display title.
    pub title: String,
    /// Recurrence interval rule.
    pub frequency: RecurrenceFrequency,
    /// Next due date (`YYYY-MM-DD`).
    pub next_due_date: String,
    /// `true` when `is_active` and `next_due_date < as_of_date`.
    pub is_overdue: bool,
    /// `true` when `is_active` and `next_due_date == as_of_date`.
    pub is_due_today: bool,
    /// Signed calendar days until due (`next_due_date - as_of_date`).
    pub days_until_due: i64,
    /// Quick-entry template payload.
    pub template: ScheduledEntryTemplate,
    /// Resolved display path of `template.from_account_id`.
    pub from_account_path: String,
    /// Resolved display path of `template.to_account_id`.
    pub to_account_path: String,
    /// Auto-post preference flag.
    pub auto_post: bool,
    /// Whether this schedule is active.
    pub is_active: bool,
    /// Optional preserved day-of-month anchor (`1..=31`).
    pub anchor_day: Option<u8>,
    /// Optional inclusive schedule end date (`YYYY-MM-DD`).
    pub end_date: Option<String>,
}

struct StoredScheduledRow {
    id: String,
    title: String,
    frequency: RecurrenceFrequency,
    next_due_date: String,
    template: ScheduledEntryTemplate,
    from_account_path: String,
    to_account_path: String,
    auto_post: bool,
    is_active: bool,
    anchor_day: Option<u8>,
    end_date: Option<String>,
}

/// Lists all scheduled recurring entries with due-status computed relative to `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] on invalid dates, corrupted template JSON, or SQLite failures.
pub fn list_scheduled(
    conn: &Connection,
    as_of_date: Option<&str>,
) -> Result<Vec<ScheduledEntryItem>, FinncaError> {
    let as_of_str = resolve_as_of_date(as_of_date)?;
    let as_of_naive = parse_date(&as_of_str)?;
    let rows = load_stored_scheduled(conn, None)?;
    Ok(rows
        .into_iter()
        .map(|row| build_scheduled_item(row, as_of_naive))
        .collect())
}

/// Creates or updates a scheduled recurring entry template.
///
/// # Errors
///
/// Returns [`FinncaError::AccountNotFound`], [`FinncaError::AccountArchived`],
/// [`FinncaError::InvalidAccountPath`], [`FinncaError::CurrencyNotFound`],
/// [`FinncaError::CurrencyMismatch`], [`FinncaError::InvalidExpression`],
/// [`FinncaError::InvalidAmount`], or [`FinncaError::StorageError`].
pub fn upsert_scheduled(
    conn: &mut Connection,
    input: UpsertScheduledInput,
) -> Result<ScheduledEntryItem, FinncaError> {
    let title = input.title.trim();
    if title.is_empty() {
        return Err(FinncaError::StorageError {
            message: "Scheduled entry title cannot be empty".to_string(),
        });
    }

    let next_due_date = input.next_due_date.trim();
    validate_iso_date(next_due_date)?;
    if let Some(anchor) = input.anchor_day
        && !(1..=31).contains(&anchor)
    {
        return Err(FinncaError::StorageError {
            message: format!("scheduled anchor_day {anchor} must be between 1 and 31"),
        });
    }
    let end_date = match normalize_optional(input.end_date.as_deref()) {
        Some(raw) => {
            validate_iso_date(raw)?;
            Some(raw.to_string())
        }
        None => None,
    };
    let effective_active =
        input.is_active && end_date.as_deref().is_none_or(|end| next_due_date <= end);

    let normalized_template = validate_scheduled_template(conn, input.template)?;
    let template_json =
        serde_json::to_string(&normalized_template).map_err(|err| FinncaError::StorageError {
            message: format!("failed to serialize scheduled entry template: {err}"),
        })?;

    let scheduled_id = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                map_sqlite_error("failed to start upsert_scheduled transaction", &err)
            })?;

        let id = if let Some(existing_id) = normalize_optional(input.id.as_deref()) {
            let affected = tx
                .execute(
                    "UPDATE scheduled_entries
                     SET title = ?1,
                         recurrence_rule = ?2,
                         next_due_date = ?3,
                         template_json = ?4,
                         auto_post = ?5,
                         is_active = ?6,
                         anchor_day = ?7,
                         end_date = ?8
                     WHERE id = ?9",
                    params![
                        title,
                        input.frequency.as_str(),
                        next_due_date,
                        template_json,
                        i64::from(input.auto_post),
                        i64::from(effective_active),
                        input.anchor_day.map(i64::from),
                        end_date,
                        existing_id,
                    ],
                )
                .map_err(|err| map_sqlite_error("failed to update scheduled entry", &err))?;
            if affected == 0 {
                return Err(FinncaError::StorageError {
                    message: format!("Scheduled entry not found: {existing_id}"),
                });
            }
            existing_id.to_string()
        } else {
            let new_id = Uuid::now_v7().to_string();
            tx.execute(
                "INSERT INTO scheduled_entries
                    (id, title, recurrence_rule, next_due_date, template_json, auto_post, is_active, anchor_day, end_date)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    new_id,
                    title,
                    input.frequency.as_str(),
                    next_due_date,
                    template_json,
                    i64::from(input.auto_post),
                    i64::from(effective_active),
                    input.anchor_day.map(i64::from),
                    end_date,
                ],
            )
            .map_err(|err| map_sqlite_error("failed to insert scheduled entry", &err))?;
            new_id
        };

        tx.commit().map_err(|err| {
            map_sqlite_error("failed to commit upsert_scheduled transaction", &err)
        })?;
        id
    };

    load_single_scheduled_item(conn, &scheduled_id, None)
}

/// Deletes a scheduled entry by `scheduled_id`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `scheduled_id` does not exist or deletion fails.
pub fn delete_scheduled(conn: &mut Connection, scheduled_id: &str) -> Result<(), FinncaError> {
    let affected = conn
        .execute(
            "DELETE FROM scheduled_entries WHERE id = ?1",
            params![scheduled_id],
        )
        .map_err(|err| map_sqlite_error("failed to delete scheduled entry", &err))?;
    if affected == 0 {
        return Err(FinncaError::StorageError {
            message: format!("Scheduled entry not found: {scheduled_id}"),
        });
    }
    Ok(())
}

/// Atomically posts a scheduled template as a `Posted` quick entry and advances `next_due_date`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `scheduled_id` is missing or template JSON is invalid,
/// or propagates quick-entry validation, period-lock, or balance errors.
pub fn post_scheduled_now(
    conn: &mut Connection,
    scheduled_id: &str,
    post_date: Option<&str>,
) -> Result<LedgerEntryDetail, FinncaError> {
    let entry_id = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                map_sqlite_error("failed to start post_scheduled_now transaction", &err)
            })?;

        let stored = load_stored_scheduled(&tx, Some(scheduled_id))?
            .into_iter()
            .next()
            .ok_or_else(|| FinncaError::StorageError {
                message: format!("Scheduled entry not found: {scheduled_id}"),
            })?;

        let entry_date = match normalize_optional(post_date) {
            Some(date) => {
                validate_iso_date(date)?;
                date.to_string()
            }
            None => stored.next_due_date.clone(),
        };

        let already_posted_entry: Option<Option<String>> = tx
            .query_row(
                "SELECT entry_id FROM scheduled_occurrences
                 WHERE scheduled_entry_id = ?1 AND due_date = ?2 AND status = 'Posted'",
                params![scheduled_id, stored.next_due_date],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| map_sqlite_error("failed to check scheduled occurrence", &err))?;

        let tpl = stored.template;
        let created_entry_id = if let Some(Some(existing_entry_id)) = already_posted_entry {
            existing_entry_id
        } else {
            let created = create_quick_entry_in_tx(
                &tx,
                CreateQuickEntryInput {
                    kind: tpl.kind,
                    entry_date,
                    description: tpl.description,
                    payee: tpl.payee,
                    from_account_id: tpl.from_account_id,
                    to_account_id: tpl.to_account_id,
                    amount_expression: tpl.amount_expression,
                    currency_code: tpl.currency_code,
                    target_amount_expression: None,
                    fx_rate_decimal: None,
                    tags: tpl.tags,
                    save_as_draft: false,
                    reference_no: None,
                    idempotency_key: None,
                },
            )?;
            record_scheduled_occurrence(
                &tx,
                scheduled_id,
                &stored.next_due_date,
                Some(&created),
                "Posted",
                None,
            )?;
            created
        };

        let current_due = parse_date(&stored.next_due_date)?;
        let next_due =
            advance_due_date(current_due, stored.frequency, stored.anchor_day)?.to_string();
        let next_active = stored.is_active
            && stored
                .end_date
                .as_deref()
                .is_none_or(|end| next_due.as_str() <= end);

        tx.execute(
            "UPDATE scheduled_entries SET next_due_date = ?1, is_active = ?2 WHERE id = ?3",
            params![next_due, i64::from(next_active), scheduled_id],
        )
        .map_err(|err| map_sqlite_error("failed to advance scheduled next_due_date", &err))?;

        tx.commit().map_err(|err| {
            map_sqlite_error("failed to commit post_scheduled_now transaction", &err)
        })?;
        created_entry_id
    };

    get_entry(conn, &entry_id)
}

/// Executes all active due `auto_post` scheduled entries up to `as_of_date` (bounded safely per schedule).
///
/// # Errors
///
/// Propagates quick-entry, date, or SQLite failures from individual due postings.
pub fn run_auto_post_due_scheduled(
    conn: &mut Connection,
    as_of_date: Option<&str>,
) -> Result<Vec<LedgerEntryDetail>, FinncaError> {
    const MAX_CATCHUP_OCCURRENCES: usize = 24;
    let as_of = resolve_as_of_date(as_of_date)?;
    let due_ids: Vec<String> = load_stored_scheduled(conn, None)?
        .into_iter()
        .filter(|row| row.is_active && row.auto_post && row.next_due_date <= as_of)
        .map(|row| row.id)
        .collect();

    let mut posted = Vec::new();
    for id in due_ids {
        for _ in 0..MAX_CATCHUP_OCCURRENCES {
            let Some(current) = load_stored_scheduled(conn, Some(&id))?.into_iter().next() else {
                break;
            };
            if !current.is_active || !current.auto_post || current.next_due_date > as_of {
                break;
            }
            match post_scheduled_now(conn, &id, None) {
                Ok(entry) => posted.push(entry),
                Err(err) => {
                    let err_text = err.to_string();
                    let already_logged_same_failure: bool = conn
                        .query_row(
                            "SELECT EXISTS(
                                 SELECT 1 FROM scheduled_occurrences
                                 WHERE scheduled_entry_id = ?1
                                   AND due_date = ?2
                                   AND status = 'Failed'
                                   AND error_message = ?3
                             )",
                            params![id, current.next_due_date, err_text],
                            |row| row.get(0),
                        )
                        .unwrap_or(false);
                    record_scheduled_occurrence(
                        conn,
                        &id,
                        &current.next_due_date,
                        None,
                        "Failed",
                        Some(&err_text),
                    )?;
                    if !already_logged_same_failure {
                        record_audit_event(
                            conn,
                            "scheduled.post_failed",
                            "scheduled_entry",
                            &id,
                            &format!(
                                "Failed to post scheduled entry '{id}' for {}: {err_text}",
                                current.next_due_date
                            ),
                            None,
                            None,
                            Some(&err_text),
                        )?;
                    }
                    break;
                }
            }
        }
    }
    Ok(posted)
}

/// Skips the current occurrence by advancing `next_due_date` by one recurrence interval.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `scheduled_id` does not exist or date arithmetic fails.
pub fn skip_scheduled(
    conn: &mut Connection,
    scheduled_id: &str,
) -> Result<ScheduledEntryItem, FinncaError> {
    {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start skip_scheduled transaction", &err))?;

        let stored = load_stored_scheduled(&tx, Some(scheduled_id))?
            .into_iter()
            .next()
            .ok_or_else(|| FinncaError::StorageError {
                message: format!("Scheduled entry not found: {scheduled_id}"),
            })?;

        let current_due = parse_date(&stored.next_due_date)?;
        let next_due =
            advance_due_date(current_due, stored.frequency, stored.anchor_day)?.to_string();
        let next_active = stored.is_active
            && stored
                .end_date
                .as_deref()
                .is_none_or(|end| next_due.as_str() <= end);

        tx.execute(
            "UPDATE scheduled_entries SET next_due_date = ?1, is_active = ?2 WHERE id = ?3",
            params![next_due, i64::from(next_active), scheduled_id],
        )
        .map_err(|err| map_sqlite_error("failed to update scheduled next_due_date", &err))?;

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit skip_scheduled transaction", &err))?;
    }

    load_single_scheduled_item(conn, scheduled_id, None)
}

/// Counts active scheduled entries due on or before `as_of_date`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `as_of_date` is invalid or querying fails.
pub fn count_due_scheduled(conn: &Connection, as_of_date: &str) -> Result<u32, FinncaError> {
    let trimmed = as_of_date.trim();
    validate_iso_date(trimmed)?;
    let count_i64: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM scheduled_entries WHERE is_active = 1 AND next_due_date <= ?1",
            params![trimmed],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error("failed to count due scheduled entries", &err))?;
    parse_count_u32("due scheduled entries", count_i64)
}

struct ScheduledAccountInfo {
    path: String,
    account_type: AccountType,
    currency_code: Option<String>,
}

fn validate_scheduled_template(
    conn: &Connection,
    mut template: ScheduledEntryTemplate,
) -> Result<ScheduledEntryTemplate, FinncaError> {
    if template.from_account_id == template.to_account_id {
        return Err(FinncaError::InvalidAccountPath {
            path: template.to_account_id,
            reason: "source and destination accounts cannot be the same".to_string(),
        });
    }

    let from_acct = ensure_user_account_active(conn, &template.from_account_id)?;
    let to_acct = ensure_user_account_active(conn, &template.to_account_id)?;
    if !template
        .kind
        .allows(from_acct.account_type, to_acct.account_type)
    {
        return Err(FinncaError::QuickEntryKindMismatch {
            kind: template.kind,
            from_account_type: from_acct.account_type,
            to_account_type: to_acct.account_type,
        });
    }

    let evaluated = evaluate_expression(&template.amount_expression)?;
    if evaluated <= Decimal::ZERO {
        return Err(FinncaError::InvalidAmount {
            input: template.amount_expression,
            reason: "scheduled amount must be greater than zero".to_string(),
        });
    }

    template.currency_code = match normalize_optional(template.currency_code.as_deref()) {
        Some(code) => Some(lookup_currency(conn, code)?.code),
        None => None,
    };

    validate_scheduled_currency_alignment(&from_acct, &to_acct, template.currency_code.as_deref())?;

    let resolved_ccy_code = template
        .currency_code
        .as_deref()
        .or(from_acct.currency_code.as_deref())
        .or(to_acct.currency_code.as_deref())
        .map(str::to_string);
    let check_meta = if let Some(code) = resolved_ccy_code {
        lookup_currency(conn, &code)?
    } else {
        let settings = load_settings(conn)?;
        lookup_currency(conn, &settings.base_currency)?
    };
    let minor = parse_decimal_to_minor(&evaluated.to_string(), check_meta.exponent)?;
    let _ = validate_safe_js_minor(minor, &template.amount_expression)?;

    template.description = template.description.trim().to_string();
    template.payee = template.payee.trim().to_string();
    template.amount_expression = template.amount_expression.trim().to_string();
    Ok(template)
}

fn validate_scheduled_currency_alignment(
    from_acct: &ScheduledAccountInfo,
    to_acct: &ScheduledAccountInfo,
    explicit_ccy: Option<&str>,
) -> Result<(), FinncaError> {
    if let (Some(from_ccy), Some(to_ccy)) = (
        from_acct.currency_code.as_deref(),
        to_acct.currency_code.as_deref(),
    ) && from_ccy != to_ccy
    {
        return Err(FinncaError::CurrencyMismatch {
            account_path: to_acct.path.clone(),
            expected: from_ccy.to_string(),
            actual: to_ccy.to_string(),
        });
    }

    if let (Some(from_ccy), Some(explicit)) = (from_acct.currency_code.as_deref(), explicit_ccy)
        && from_ccy != explicit
    {
        return Err(FinncaError::CurrencyMismatch {
            account_path: from_acct.path.clone(),
            expected: from_ccy.to_string(),
            actual: explicit.to_string(),
        });
    }

    if let (Some(to_ccy), Some(explicit)) = (to_acct.currency_code.as_deref(), explicit_ccy)
        && to_ccy != explicit
    {
        return Err(FinncaError::CurrencyMismatch {
            account_path: to_acct.path.clone(),
            expected: to_ccy.to_string(),
            actual: explicit.to_string(),
        });
    }

    Ok(())
}

fn ensure_user_account_active(
    conn: &Connection,
    account_id: &str,
) -> Result<ScheduledAccountInfo, FinncaError> {
    let row_opt: Option<(String, String, Option<String>, i64, i64, i64)> = conn
        .query_row(
            "SELECT path, account_type, currency_code, is_system, is_archived, is_placeholder FROM accounts WHERE id = ?1",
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
        .map_err(|err| map_sqlite_error("failed to validate scheduled account", &err))?;

    let Some((path, type_raw, currency_code, is_system, is_archived, is_placeholder)) = row_opt
    else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };
    ensure_account_eligible(
        &path,
        is_system != 0,
        is_placeholder != 0,
        is_archived != 0,
        "used in scheduled templates",
    )?;
    Ok(ScheduledAccountInfo {
        path,
        account_type: AccountType::from_str_db(&type_raw)?,
        currency_code,
    })
}

fn load_stored_scheduled(
    conn: &Connection,
    filter_id: Option<&str>,
) -> Result<Vec<StoredScheduledRow>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, recurrence_rule, next_due_date, template_json, auto_post, is_active, anchor_day, end_date
             FROM scheduled_entries
             WHERE (?1 IS NULL OR id = ?1)
             ORDER BY is_active DESC, next_due_date ASC, title ASC, id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare scheduled_entries query", &err))?;

    let rows = stmt
        .query_map(params![filter_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, Option<String>>(8)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute scheduled_entries query", &err))?;

    let account_paths = load_account_paths_map(conn)?;
    let mut out = Vec::new();
    for row_res in rows {
        let (
            id,
            title,
            rule_raw,
            next_due_date,
            template_json,
            auto_post_i64,
            is_active_i64,
            anchor_day_i64,
            end_date,
        ) = row_res
            .map_err(|err| map_sqlite_error("failed to read scheduled_entries row", &err))?;
        let frequency = RecurrenceFrequency::from_str_db(&rule_raw)?;
        let anchor_day = anchor_day_i64.and_then(|v| u8::try_from(v).ok());
        let template: ScheduledEntryTemplate =
            serde_json::from_str(&template_json).map_err(|err| FinncaError::StorageError {
                message: format!("corrupted scheduled template JSON for '{id}': {err}"),
            })?;
        let from_account_path = account_paths
            .get(&template.from_account_id)
            .cloned()
            .unwrap_or_else(|| template.from_account_id.clone());
        let to_account_path = account_paths
            .get(&template.to_account_id)
            .cloned()
            .unwrap_or_else(|| template.to_account_id.clone());

        out.push(StoredScheduledRow {
            id,
            title,
            frequency,
            next_due_date,
            template,
            from_account_path,
            to_account_path,
            auto_post: auto_post_i64 != 0,
            is_active: is_active_i64 != 0,
            anchor_day,
            end_date,
        });
    }
    Ok(out)
}

fn load_account_paths_map(conn: &Connection) -> Result<HashMap<String, String>, FinncaError> {
    let mut stmt = conn
        .prepare("SELECT id, path FROM accounts")
        .map_err(|err| map_sqlite_error("failed to prepare account paths query", &err))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| map_sqlite_error("failed to execute account paths query", &err))?;
    let mut map = HashMap::new();
    for row_res in rows {
        let (id, path) =
            row_res.map_err(|err| map_sqlite_error("failed to read account path row", &err))?;
        map.insert(id, path);
    }
    Ok(map)
}

fn load_single_scheduled_item(
    conn: &Connection,
    scheduled_id: &str,
    as_of_date: Option<&str>,
) -> Result<ScheduledEntryItem, FinncaError> {
    let as_of_str = resolve_as_of_date(as_of_date)?;
    let as_of_naive = parse_date(&as_of_str)?;
    let row = load_stored_scheduled(conn, Some(scheduled_id))?
        .into_iter()
        .next()
        .ok_or_else(|| FinncaError::StorageError {
            message: format!("Scheduled entry not found: {scheduled_id}"),
        })?;
    Ok(build_scheduled_item(row, as_of_naive))
}

fn build_scheduled_item(row: StoredScheduledRow, as_of_naive: Date) -> ScheduledEntryItem {
    let days_until_due =
        parse_date(&row.next_due_date).map_or(0, |due| days_between(as_of_naive, due));
    let is_overdue = row.is_active && days_until_due < 0;
    let is_due_today = row.is_active && days_until_due == 0;

    ScheduledEntryItem {
        id: row.id,
        title: row.title,
        frequency: row.frequency,
        next_due_date: row.next_due_date,
        is_overdue,
        is_due_today,
        days_until_due,
        template: row.template,
        from_account_path: row.from_account_path,
        to_account_path: row.to_account_path,
        auto_post: row.auto_post,
        is_active: row.is_active,
        anchor_day: row.anchor_day,
        end_date: row.end_date,
    }
}

fn record_scheduled_occurrence(
    conn: &Connection,
    scheduled_id: &str,
    due_date: &str,
    entry_id: Option<&str>,
    status: &str,
    error_message: Option<&str>,
) -> Result<(), FinncaError> {
    conn.execute(
        "INSERT INTO scheduled_occurrences
            (id, scheduled_entry_id, due_date, entry_id, status, error_message, posted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(scheduled_entry_id, due_date) DO UPDATE SET
             entry_id = excluded.entry_id,
             status = excluded.status,
             error_message = excluded.error_message,
             posted_at = excluded.posted_at",
        params![
            Uuid::now_v7().to_string(),
            scheduled_id,
            due_date,
            entry_id,
            status,
            error_message,
            utc_now_iso(),
        ],
    )
    .map_err(|err| map_sqlite_error("failed to record scheduled occurrence", &err))?;
    Ok(())
}

fn advance_due_date(
    date: Date,
    frequency: RecurrenceFrequency,
    anchor_day: Option<u8>,
) -> Result<Date, FinncaError> {
    let next = match frequency {
        RecurrenceFrequency::Daily => checked_add_days(date, 1),
        RecurrenceFrequency::Weekly => checked_add_days(date, 7),
        RecurrenceFrequency::BiWeekly => checked_add_days(date, 14),
        RecurrenceFrequency::Monthly => advance_months_anchored(date, 1, anchor_day),
        RecurrenceFrequency::Quarterly => advance_months_anchored(date, 3, anchor_day),
        RecurrenceFrequency::Yearly => advance_months_anchored(date, 12, anchor_day),
    };
    next.ok_or_else(|| FinncaError::StorageError {
        message: format!("date overflow advancing scheduled date from {date}"),
    })
}

fn advance_months_anchored(date: Date, months: u32, anchor_day: Option<u8>) -> Option<Date> {
    let advanced = checked_add_months(date, i64::from(months))?;
    let Some(anchor) = anchor_day.filter(|d| (1..=31).contains(d)) else {
        return Some(advanced);
    };
    let month_end = last_day_of_month(advanced.year(), advanced.month()).ok()?;
    let target_day = i8::try_from(anchor).ok()?.min(month_end.day());
    Date::new(advanced.year(), advanced.month(), target_day).ok()
}

//! Prefix-based path budgets with rollover carry and recurring scheduled journal entries.

use chrono::{Datelike, Months, NaiveDate, TimeDelta};
use finnca_core::{
    AccountPath, AccountType, FinncaError, FxRatePoint, QuickEntryKind, evaluate_expression,
    fiscal_year_start_date, parse_decimal_to_minor, resolve_fx_conversion, validate_iso_date,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::settings::{VaultSettings, load_settings};

use super::ledger::{
    CreateQuickEntryInput, LedgerEntryDetail, create_quick_entry_in_tx, get_entry,
};
use super::{
    CurrencyMeta, checked_add_i64, checked_sub_i64, escape_like_pattern, last_day_of_month,
    load_active_fx_rate_points, lookup_currency, map_sqlite_error, normalize_optional,
    parse_count_u32, parse_exponent_i64, parse_naive_date, resolve_as_of_date,
};

/// Budget evaluation window cadence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum BudgetPeriod {
    /// Calendar month (`YYYY-MM-01` .. month end).
    Monthly,
    /// Calendar quarter (`Q1..Q4`).
    Quarterly,
    /// Fiscal year (`fiscal_year_start` .. +12 months - 1 day).
    Yearly,
}

impl BudgetPeriod {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Monthly => "Monthly",
            Self::Quarterly => "Quarterly",
            Self::Yearly => "Yearly",
        }
    }

    fn from_str_db(raw: &str) -> Result<Self, FinncaError> {
        match raw {
            "Monthly" => Ok(Self::Monthly),
            "Quarterly" => Ok(Self::Quarterly),
            "Yearly" => Ok(Self::Yearly),
            _ => Err(FinncaError::StorageError {
                message: format!("invalid budget period_type '{raw}'"),
            }),
        }
    }
}

/// Threshold status derived from budget utilization percentage (`NearLimit >= 80%`, `Exceeded > 100%`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum BudgetStatus {
    /// Utilization is strictly below 80% of the effective limit.
    OnTrack,
    /// Utilization is at least 80% and does not exceed 100% of the effective limit.
    NearLimit,
    /// Spending strictly exceeds the effective limit (`> 100%`).
    Exceeded,
}

/// Input payload for creating or updating a prefix-based budget.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertBudgetInput {
    /// Existing budget ID when updating, or `None` to create a new budget.
    pub id: Option<String>,
    /// Account path prefix (e.g. `Expenses:Food` or root `Expenses`) matching exact and child paths.
    pub account_path_prefix: String,
    /// Budget currency code.
    pub currency_code: String,
    /// Positive arithmetic/decimal expression for the period spending limit.
    pub limit_expression: String,
    /// Evaluation period cadence (`Monthly`, `Quarterly`, `Yearly`).
    pub period_type: BudgetPeriod,
    /// When `true`, unspent prior-period surplus (`max(0, limit - prior_spent)`) rolls over.
    pub rollover: bool,
    /// Whether this budget is active.
    pub is_active: bool,
}

/// Computed budget progress, rollover carry, and threshold telemetry for one budget rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BudgetProgressItem {
    /// Unique budget identifier (`UUID v7`).
    pub id: String,
    /// Normalized colon-delimited account path prefix.
    pub account_path_prefix: String,
    /// Budget currency code.
    pub currency_code: String,
    /// Display symbol of `currency_code`.
    pub symbol: String,
    /// Minor-unit decimal exponent (`0..=8`).
    pub exponent: u8,
    /// Budget evaluation cadence.
    pub period_type: BudgetPeriod,
    /// Inclusive period start (`YYYY-MM-DD`).
    pub period_start: String,
    /// Inclusive period end (`YYYY-MM-DD`).
    pub period_end: String,
    /// Configured base period limit in minor units.
    pub limit_minor: i64,
    /// Whether prior-period surplus rollover is enabled.
    pub rollover: bool,
    /// Positive surplus carried forward from the immediately preceding period (`0` if disabled or overspent).
    pub rollover_carry_minor: i64,
    /// Effective budget limit (`limit_minor + rollover_carry_minor`).
    pub effective_limit_minor: i64,
    /// Net non-`Draft` spending under `account_path_prefix` during `[period_start, period_end]`.
    pub spent_minor: i64,
    /// Remaining budget headroom (`effective_limit_minor - spent_minor`; negative when exceeded).
    pub remaining_minor: i64,
    /// Safe daily allowance (`remaining_minor / days_remaining`, or `0` when exhausted/past).
    pub daily_safe_spend_minor: i64,
    /// Utilization percentage formatted to 1 decimal place (e.g. `"82.5"`).
    pub used_pct: String,
    /// Threshold status (`OnTrack`, `NearLimit`, `Exceeded`).
    pub status: BudgetStatus,
    /// Whether this budget is active.
    pub is_active: bool,
}

/// Recurrence cadence for scheduled journal entry templates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum RecurrenceFrequency {
    /// Advances by 1 calendar day.
    Daily,
    /// Advances by 7 calendar days.
    Weekly,
    /// Advances by 1 calendar month with end-of-month clamping.
    Monthly,
    /// Advances by 3 calendar months with end-of-month clamping.
    Quarterly,
    /// Advances by 12 calendar months with leap-day clamping.
    Yearly,
}

impl RecurrenceFrequency {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "Daily",
            Self::Weekly => "Weekly",
            Self::Monthly => "Monthly",
            Self::Quarterly => "Quarterly",
            Self::Yearly => "Yearly",
        }
    }

    fn from_str_db(raw: &str) -> Result<Self, FinncaError> {
        match raw {
            "Daily" => Ok(Self::Daily),
            "Weekly" => Ok(Self::Weekly),
            "Monthly" => Ok(Self::Monthly),
            "Quarterly" => Ok(Self::Quarterly),
            "Yearly" => Ok(Self::Yearly),
            _ => Err(FinncaError::StorageError {
                message: format!("invalid scheduled recurrence_rule '{raw}'"),
            }),
        }
    }
}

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
}

struct StoredBudgetRow {
    id: String,
    account_path_prefix: String,
    currency_code: String,
    symbol: String,
    exponent: u8,
    limit_minor: i64,
    period_type: BudgetPeriod,
    rollover: bool,
    is_active: bool,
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
}

/// Lists all budgets with utilization, rollover carry, and threshold status computed as of `as_of_date`.
///
/// Rollover semantics: when `rollover` is enabled and ledger history exists on or before the
/// preceding period's end date, `rollover_carry_minor = max(0, limit_minor - prior_spent_minor)`
/// is added to `effective_limit_minor`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] on invalid dates or SQLite failures, or
/// [`FinncaError::InvalidAmount`] / [`FinncaError::InvalidFxRate`] on arithmetic/FX failures.
pub fn list_budgets(
    conn: &Connection,
    as_of_date: Option<&str>,
) -> Result<Vec<BudgetProgressItem>, FinncaError> {
    let as_of_str = resolve_as_of_date(as_of_date)?;
    let as_of_naive = parse_naive_date(&as_of_str)?;
    let settings = load_settings(conn)?;
    let rates = load_active_fx_rate_points(conn)?;
    let earliest_ledger_date = query_earliest_non_draft_date(conn)?;
    let rows = load_stored_budgets(conn)?;

    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        items.push(evaluate_budget_row(
            conn,
            &row,
            as_of_naive,
            &settings,
            &rates,
            earliest_ledger_date.as_deref(),
        )?);
    }

    Ok(items)
}

/// Creates or updates a prefix-based budget and returns its evaluated progress as of today UTC.
///
/// # Errors
///
/// Returns [`FinncaError::InvalidAccountPath`] if `account_path_prefix` is invalid or `Trading`,
/// [`FinncaError::CurrencyNotFound`] if `currency_code` does not exist,
/// [`FinncaError::InvalidExpression`] / [`FinncaError::InvalidAmount`] if `limit_expression <= 0`,
/// or [`FinncaError::StorageError`] if updating a non-existent ID or SQLite fails.
pub fn upsert_budget(
    conn: &mut Connection,
    input: UpsertBudgetInput,
) -> Result<BudgetProgressItem, FinncaError> {
    let prefix = validate_budget_prefix(&input.account_path_prefix)?;
    let currency = lookup_currency(conn, &input.currency_code)?;

    let evaluated = evaluate_expression(&input.limit_expression)?;
    let limit_minor = parse_decimal_to_minor(&evaluated.to_string(), currency.exponent)?;
    if limit_minor <= 0 {
        return Err(FinncaError::InvalidAmount {
            input: input.limit_expression,
            reason: "budget limit must be greater than zero".to_string(),
        });
    }

    let budget_id = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start upsert_budget transaction", &err))?;

        let id = if let Some(existing_id) = normalize_optional(input.id.as_deref()) {
            let affected = tx
                .execute(
                    "UPDATE budgets
                     SET account_path_prefix = ?1,
                         currency_code = ?2,
                         limit_minor = ?3,
                         period_type = ?4,
                         rollover = ?5,
                         is_active = ?6
                     WHERE id = ?7",
                    params![
                        prefix,
                        currency.code,
                        limit_minor,
                        input.period_type.as_str(),
                        i64::from(input.rollover),
                        i64::from(input.is_active),
                        existing_id,
                    ],
                )
                .map_err(|err| map_sqlite_error("failed to update budget", &err))?;
            if affected == 0 {
                return Err(FinncaError::StorageError {
                    message: format!("Budget not found: {existing_id}"),
                });
            }
            existing_id.to_string()
        } else {
            let new_id = Uuid::now_v7().to_string();
            tx.execute(
                "INSERT INTO budgets
                    (id, account_path_prefix, currency_code, limit_minor, period_type, rollover, is_active)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    new_id,
                    prefix,
                    currency.code,
                    limit_minor,
                    input.period_type.as_str(),
                    i64::from(input.rollover),
                    i64::from(input.is_active),
                ],
            )
            .map_err(|err| map_sqlite_error("failed to insert budget", &err))?;
            new_id
        };

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit upsert_budget transaction", &err))?;
        id
    };

    let all = list_budgets(conn, None)?;
    all.into_iter()
        .find(|item| item.id == budget_id)
        .ok_or_else(|| FinncaError::StorageError {
            message: format!("Saved budget '{budget_id}' missing after commit"),
        })
}

/// Deletes a budget by `budget_id`.
///
/// # Errors
///
/// Returns [`FinncaError::StorageError`] if `budget_id` does not exist or deletion fails.
pub fn delete_budget(conn: &mut Connection, budget_id: &str) -> Result<(), FinncaError> {
    let affected = conn
        .execute("DELETE FROM budgets WHERE id = ?1", params![budget_id])
        .map_err(|err| map_sqlite_error("failed to delete budget", &err))?;
    if affected == 0 {
        return Err(FinncaError::StorageError {
            message: format!("Budget not found: {budget_id}"),
        });
    }
    Ok(())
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
    let as_of_naive = parse_naive_date(&as_of_str)?;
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
                         is_active = ?6
                     WHERE id = ?7",
                    params![
                        title,
                        input.frequency.as_str(),
                        next_due_date,
                        template_json,
                        i64::from(input.auto_post),
                        i64::from(input.is_active),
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
                    (id, title, recurrence_rule, next_due_date, template_json, auto_post, is_active)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    new_id,
                    title,
                    input.frequency.as_str(),
                    next_due_date,
                    template_json,
                    i64::from(input.auto_post),
                    i64::from(input.is_active),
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

        let tpl = stored.template;
        let created_entry_id = create_quick_entry_in_tx(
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

        let current_due = parse_naive_date(&stored.next_due_date)?;
        let next_due = advance_due_date(current_due, stored.frequency)?
            .format("%Y-%m-%d")
            .to_string();

        tx.execute(
            "UPDATE scheduled_entries SET next_due_date = ?1 WHERE id = ?2",
            params![next_due, scheduled_id],
        )
        .map_err(|err| map_sqlite_error("failed to advance scheduled next_due_date", &err))?;

        tx.commit().map_err(|err| {
            map_sqlite_error("failed to commit post_scheduled_now transaction", &err)
        })?;
        created_entry_id
    };

    get_entry(conn, &entry_id)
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

        let current_due = parse_naive_date(&stored.next_due_date)?;
        let next_due = advance_due_date(current_due, stored.frequency)?
            .format("%Y-%m-%d")
            .to_string();

        tx.execute(
            "UPDATE scheduled_entries SET next_due_date = ?1 WHERE id = ?2",
            params![next_due, scheduled_id],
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

fn validate_budget_prefix(raw: &str) -> Result<String, FinncaError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(FinncaError::InvalidAccountPath {
            path: raw.to_string(),
            reason: "budget account_path_prefix cannot be empty".to_string(),
        });
    }

    if let Some(root_type) = AccountType::from_root_segment(trimmed) {
        if root_type == AccountType::Trading {
            return Err(FinncaError::InvalidAccountPath {
                path: trimmed.to_string(),
                reason: "Trading accounts cannot be assigned budgets".to_string(),
            });
        }
        return Ok(trimmed.to_string());
    }

    let parsed = AccountPath::parse(trimmed)?;
    if parsed.account_type() == AccountType::Trading {
        return Err(FinncaError::InvalidAccountPath {
            path: parsed.as_str().to_string(),
            reason: "Trading accounts cannot be assigned budgets".to_string(),
        });
    }
    Ok(parsed.as_str().to_string())
}

fn load_stored_budgets(conn: &Connection) -> Result<Vec<StoredBudgetRow>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT b.id, b.account_path_prefix, b.currency_code, c.symbol, c.exponent,
                    b.limit_minor, b.period_type, b.rollover, b.is_active
             FROM budgets b
             JOIN currencies c ON c.code = b.currency_code
             ORDER BY b.is_active DESC, b.account_path_prefix ASC, b.currency_code ASC, b.id ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare budgets query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute budgets query", &err))?;

    let mut out = Vec::new();
    for row_res in rows {
        let (
            id,
            account_path_prefix,
            currency_code,
            symbol,
            exp_i64,
            limit_minor,
            period_raw,
            rollover_i64,
            is_active_i64,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read budget row", &err))?;
        let exponent = parse_exponent_i64(&currency_code, exp_i64)?;
        let period_type = BudgetPeriod::from_str_db(&period_raw)?;
        out.push(StoredBudgetRow {
            id,
            account_path_prefix,
            currency_code,
            symbol,
            exponent,
            limit_minor,
            period_type,
            rollover: rollover_i64 != 0,
            is_active: is_active_i64 != 0,
        });
    }
    Ok(out)
}

struct BudgetWindow {
    current: (NaiveDate, NaiveDate),
    prior: (NaiveDate, NaiveDate),
}

fn evaluate_budget_row(
    conn: &Connection,
    row: &StoredBudgetRow,
    as_of: NaiveDate,
    settings: &VaultSettings,
    rates: &[FxRatePoint],
    earliest_ledger_date: Option<&str>,
) -> Result<BudgetProgressItem, FinncaError> {
    let BudgetWindow {
        current: (curr_start, curr_end),
        prior: (prior_start, prior_end),
    } = resolve_budget_window(as_of, row.period_type, settings.fiscal_year_start_month)?;
    let curr_start_str = curr_start.format("%Y-%m-%d").to_string();
    let curr_end_str = curr_end.format("%Y-%m-%d").to_string();
    let prior_start_str = prior_start.format("%Y-%m-%d").to_string();
    let prior_end_str = prior_end.format("%Y-%m-%d").to_string();

    let budget_meta = CurrencyMeta {
        code: row.currency_code.clone(),
        symbol: row.symbol.clone(),
        exponent: row.exponent,
    };

    let spent_minor = sum_prefix_spend_in_window(
        conn,
        &row.account_path_prefix,
        &curr_start_str,
        &curr_end_str,
        &budget_meta,
        &settings.base_currency,
        rates,
    )?;

    let has_prior_ledger_history =
        earliest_ledger_date.is_some_and(|d| d <= prior_end_str.as_str());
    let rollover_carry_minor = if row.rollover && has_prior_ledger_history {
        let prior_spent = sum_prefix_spend_in_window(
            conn,
            &row.account_path_prefix,
            &prior_start_str,
            &prior_end_str,
            &budget_meta,
            &settings.base_currency,
            rates,
        )?;
        checked_sub_i64(row.limit_minor, prior_spent, "budget rollover carry")?.max(0)
    } else {
        0
    };

    let effective_limit_minor = checked_add_i64(
        row.limit_minor,
        rollover_carry_minor,
        "budget effective limit",
    )?;
    let remaining_minor = checked_sub_i64(effective_limit_minor, spent_minor, "budget remaining")?;

    let daily_safe_spend_minor =
        compute_daily_safe_spend(remaining_minor, as_of, curr_start, curr_end);
    let used_pct = compute_budget_used_pct(spent_minor, effective_limit_minor);
    let status = classify_budget_status(spent_minor, effective_limit_minor);

    Ok(BudgetProgressItem {
        id: row.id.clone(),
        account_path_prefix: row.account_path_prefix.clone(),
        currency_code: row.currency_code.clone(),
        symbol: row.symbol.clone(),
        exponent: row.exponent,
        period_type: row.period_type,
        period_start: curr_start_str,
        period_end: curr_end_str,
        limit_minor: row.limit_minor,
        rollover: row.rollover,
        rollover_carry_minor,
        effective_limit_minor,
        spent_minor,
        remaining_minor,
        daily_safe_spend_minor,
        used_pct,
        status,
        is_active: row.is_active,
    })
}

fn resolve_budget_window(
    as_of: NaiveDate,
    period: BudgetPeriod,
    fiscal_year_start_month: u8,
) -> Result<BudgetWindow, FinncaError> {
    let (curr_start, curr_end, months_back) = match period {
        BudgetPeriod::Monthly => {
            let start =
                NaiveDate::from_ymd_opt(as_of.year(), as_of.month(), 1).ok_or_else(|| {
                    FinncaError::StorageError {
                        message: "failed to resolve monthly budget start".to_string(),
                    }
                })?;
            let end = last_day_of_month(as_of.year(), as_of.month())?;
            (start, end, 1_u32)
        }
        BudgetPeriod::Quarterly => {
            let q_start_month = ((as_of.month() - 1) / 3) * 3 + 1;
            let start =
                NaiveDate::from_ymd_opt(as_of.year(), q_start_month, 1).ok_or_else(|| {
                    FinncaError::StorageError {
                        message: "failed to resolve quarterly budget start".to_string(),
                    }
                })?;
            let end = last_day_of_month(as_of.year(), q_start_month + 2)?;
            (start, end, 3_u32)
        }
        BudgetPeriod::Yearly => {
            let as_of_str = as_of.format("%Y-%m-%d").to_string();
            let fy_start_str = fiscal_year_start_date(&as_of_str, fiscal_year_start_month)?;
            let start = parse_naive_date(&fy_start_str)?;
            let next_start = start.checked_add_months(Months::new(12)).ok_or_else(|| {
                FinncaError::StorageError {
                    message: "fiscal year end overflow".to_string(),
                }
            })?;
            let end = next_start
                .pred_opt()
                .ok_or_else(|| FinncaError::StorageError {
                    message: "fiscal year end underflow".to_string(),
                })?;
            (start, end, 12_u32)
        }
    };

    let prior_start = curr_start
        .checked_sub_months(Months::new(months_back))
        .ok_or_else(|| FinncaError::StorageError {
            message: "budget prior period underflow".to_string(),
        })?;
    let prior_end = curr_start
        .pred_opt()
        .ok_or_else(|| FinncaError::StorageError {
            message: "budget prior period end underflow".to_string(),
        })?;

    Ok(BudgetWindow {
        current: (curr_start, curr_end),
        prior: (prior_start, prior_end),
    })
}

fn sum_prefix_spend_in_window(
    conn: &Connection,
    prefix: &str,
    date_from: &str,
    date_to: &str,
    budget_meta: &CurrencyMeta,
    pivot_ccy: &str,
    rates: &[FxRatePoint],
) -> Result<i64, FinncaError> {
    let lower_prefix = prefix.to_lowercase();
    let like_prefix = format!("{}:%", escape_like_pattern(&lower_prefix));

    let mut stmt = conn
        .prepare(
            "SELECT je.entry_date, p.currency_code, c.exponent, p.amount_minor
             FROM postings p
             JOIN journal_entries je ON je.id = p.entry_id
             JOIN accounts a ON a.id = p.account_id
             JOIN currencies c ON c.code = p.currency_code
             WHERE je.status != 'Draft'
               AND je.entry_date >= ?1
               AND je.entry_date <= ?2
               AND (a.canonical_path = ?3 OR a.canonical_path LIKE ?4 ESCAPE '\\')",
        )
        .map_err(|err| map_sqlite_error("failed to prepare budget spend query", &err))?;

    let rows = stmt
        .query_map(
            params![date_from, date_to, lower_prefix, like_prefix],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )
        .map_err(|err| map_sqlite_error("failed to execute budget spend query", &err))?;

    let mut total = 0_i64;
    for row_res in rows {
        let (entry_date, ccy, exp_i64, amount_minor) =
            row_res.map_err(|err| map_sqlite_error("failed to read budget spend row", &err))?;
        let exp = parse_exponent_i64(&ccy, exp_i64)?;
        let contribution = if ccy == budget_meta.code {
            Some(amount_minor)
        } else {
            resolve_fx_conversion(
                amount_minor,
                &ccy,
                exp,
                &budget_meta.code,
                budget_meta.exponent,
                &entry_date,
                rates,
                pivot_ccy,
            )
        };
        if let Some(delta) = contribution {
            total = checked_add_i64(total, delta, "budget spent sum")?;
        }
    }
    Ok(total)
}

fn query_earliest_non_draft_date(conn: &Connection) -> Result<Option<String>, FinncaError> {
    conn.query_row(
        "SELECT MIN(entry_date) FROM journal_entries WHERE status != 'Draft'",
        [],
        |row| row.get(0),
    )
    .optional()
    .map_err(|err| map_sqlite_error("failed to query earliest ledger entry date", &err))
    .map(Option::flatten)
}

fn compute_daily_safe_spend(
    remaining_minor: i64,
    as_of: NaiveDate,
    period_start: NaiveDate,
    period_end: NaiveDate,
) -> i64 {
    if remaining_minor <= 0 || as_of > period_end {
        return 0;
    }
    let anchor = if as_of < period_start {
        period_start
    } else {
        as_of
    };
    let days_remaining = (period_end - anchor).num_days() + 1;
    if days_remaining <= 0 {
        return 0;
    }
    remaining_minor / days_remaining
}

fn compute_budget_used_pct(spent_minor: i64, effective_limit_minor: i64) -> String {
    if effective_limit_minor <= 0 || spent_minor <= 0 {
        return "0.0".to_string();
    }
    let Some(num) = Decimal::from(spent_minor).checked_mul(Decimal::from(100)) else {
        return "0.0".to_string();
    };
    let Some(pct) = num.checked_div(Decimal::from(effective_limit_minor)) else {
        return "0.0".to_string();
    };
    let mut rounded = pct.round_dp_with_strategy(1, RoundingStrategy::MidpointAwayFromZero);
    rounded.rescale(1);
    rounded.to_string()
}

fn classify_budget_status(spent_minor: i64, effective_limit_minor: i64) -> BudgetStatus {
    if spent_minor > effective_limit_minor {
        return BudgetStatus::Exceeded;
    }
    if i128::from(spent_minor) * 100 >= i128::from(effective_limit_minor) * 80 {
        return BudgetStatus::NearLimit;
    }
    BudgetStatus::OnTrack
}

struct ScheduledAccountInfo {
    path: String,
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
    let row_opt: Option<(String, Option<String>, i64, i64)> = conn
        .query_row(
            "SELECT path, currency_code, is_system, is_archived FROM accounts WHERE id = ?1",
            params![account_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to validate scheduled account", &err))?;

    let Some((path, currency_code, is_system, is_archived)) = row_opt else {
        return Err(FinncaError::AccountNotFound {
            id: account_id.to_string(),
        });
    };
    if is_system != 0 {
        return Err(FinncaError::InvalidAccountPath {
            path,
            reason: "system accounts cannot be used in scheduled templates".to_string(),
        });
    }
    if is_archived != 0 {
        return Err(FinncaError::AccountArchived { path });
    }
    Ok(ScheduledAccountInfo {
        path,
        currency_code,
    })
}

fn load_stored_scheduled(
    conn: &Connection,
    filter_id: Option<&str>,
) -> Result<Vec<StoredScheduledRow>, FinncaError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, recurrence_rule, next_due_date, template_json, auto_post, is_active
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
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute scheduled_entries query", &err))?;

    let mut out = Vec::new();
    for row_res in rows {
        let (id, title, rule_raw, next_due_date, template_json, auto_post_i64, is_active_i64) =
            row_res
                .map_err(|err| map_sqlite_error("failed to read scheduled_entries row", &err))?;
        let frequency = RecurrenceFrequency::from_str_db(&rule_raw)?;
        let template: ScheduledEntryTemplate =
            serde_json::from_str(&template_json).map_err(|err| FinncaError::StorageError {
                message: format!("corrupted scheduled template JSON for '{id}': {err}"),
            })?;
        let from_account_path = lookup_account_path_or_id(conn, &template.from_account_id)?;
        let to_account_path = lookup_account_path_or_id(conn, &template.to_account_id)?;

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
        });
    }
    Ok(out)
}

fn lookup_account_path_or_id(conn: &Connection, account_id: &str) -> Result<String, FinncaError> {
    let path_opt: Option<String> = conn
        .query_row(
            "SELECT path FROM accounts WHERE id = ?1",
            params![account_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to look up account path", &err))?;
    Ok(path_opt.unwrap_or_else(|| account_id.to_string()))
}

fn load_single_scheduled_item(
    conn: &Connection,
    scheduled_id: &str,
    as_of_date: Option<&str>,
) -> Result<ScheduledEntryItem, FinncaError> {
    let as_of_str = resolve_as_of_date(as_of_date)?;
    let as_of_naive = parse_naive_date(&as_of_str)?;
    let row = load_stored_scheduled(conn, Some(scheduled_id))?
        .into_iter()
        .next()
        .ok_or_else(|| FinncaError::StorageError {
            message: format!("Scheduled entry not found: {scheduled_id}"),
        })?;
    Ok(build_scheduled_item(row, as_of_naive))
}

fn build_scheduled_item(row: StoredScheduledRow, as_of_naive: NaiveDate) -> ScheduledEntryItem {
    let days_until_due =
        parse_naive_date(&row.next_due_date).map_or(0, |due| (due - as_of_naive).num_days());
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
    }
}

fn advance_due_date(
    date: NaiveDate,
    frequency: RecurrenceFrequency,
) -> Result<NaiveDate, FinncaError> {
    let next = match frequency {
        RecurrenceFrequency::Daily => date.checked_add_signed(TimeDelta::days(1)),
        RecurrenceFrequency::Weekly => date.checked_add_signed(TimeDelta::days(7)),
        RecurrenceFrequency::Monthly => date.checked_add_months(Months::new(1)),
        RecurrenceFrequency::Quarterly => date.checked_add_months(Months::new(3)),
        RecurrenceFrequency::Yearly => date.checked_add_months(Months::new(12)),
    };
    next.ok_or_else(|| FinncaError::StorageError {
        message: format!("date overflow advancing scheduled date from {date}"),
    })
}

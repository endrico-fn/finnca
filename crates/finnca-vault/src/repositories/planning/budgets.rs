//! Prefix-based budget definitions, cumulative rollover tracking, and evaluation.

use std::collections::BTreeSet;

use chrono::{Datelike, Months, NaiveDate};
use finnca_core::{
    AccountPath, AccountType, FinncaError, FxGraph, FxRatePreference, evaluate_expression,
    fiscal_year_start_date, parse_decimal_to_minor, validate_iso_date, validate_safe_js_minor,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::settings::{VaultSettings, load_settings};

use super::super::audit::record_audit_event;

use super::super::{
    CurrencyMeta, account_type_from_str, checked_add_i64, checked_sub_i64, escape_like_pattern,
    last_day_of_month, load_active_fx_graph, lookup_currency, map_sqlite_error, normalize_optional,
    parse_exponent_i64, parse_naive_date, resolve_as_of_date,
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
    /// Optional inclusive budget tracking start date (`YYYY-MM-DD`) limiting historical rollover.
    #[serde(default)]
    pub start_date: Option<String>,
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
    /// Cumulative positive surplus carried forward from prior periods (`0` if disabled or overspent).
    pub rollover_carry_minor: i64,
    /// Effective budget limit (`limit_minor + rollover_carry_minor`).
    pub effective_limit_minor: i64,
    /// Net non-`Draft` activity under `account_path_prefix` during `[period_start, period_end]`.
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
    /// Optional configured tracking start date (`YYYY-MM-DD`).
    pub start_date: Option<String>,
    /// Foreign currencies missing reachable FX rates when converting activity to `currency_code`.
    pub missing_fx_currencies: Vec<String>,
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
    start_date: Option<String>,
    created_at: String,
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
    let graph = load_active_fx_graph(conn)?;
    let earliest_ledger_date = query_earliest_non_draft_date(conn)?;
    let rows = load_stored_budgets(conn)?;

    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        items.push(evaluate_budget_row(
            conn,
            &row,
            as_of_naive,
            &settings,
            &graph,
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
    let _ = validate_safe_js_minor(limit_minor, &input.limit_expression)?;
    if limit_minor <= 0 {
        return Err(FinncaError::InvalidAmount {
            input: input.limit_expression,
            reason: "budget limit must be greater than zero".to_string(),
        });
    }
    let start_date = match normalize_optional(input.start_date.as_deref()) {
        Some(raw) => {
            validate_iso_date(raw)?;
            Some(raw.to_string())
        }
        None => None,
    };

    let budget_id = persist_budget(
        conn,
        &input,
        &prefix,
        &currency.code,
        limit_minor,
        start_date.as_deref(),
    )?;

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
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|err| map_sqlite_error("failed to start delete_budget transaction", &err))?;
    let before = load_budget_audit_snapshot(&tx, budget_id)?;
    let affected = tx
        .execute("DELETE FROM budgets WHERE id = ?1", params![budget_id])
        .map_err(|err| map_sqlite_error("failed to delete budget", &err))?;
    if affected == 0 {
        return Err(FinncaError::StorageError {
            message: format!("Budget not found: {budget_id}"),
        });
    }
    record_audit_event(
        &tx,
        "budget.delete",
        "budget",
        budget_id,
        &format!("Deleted budget '{budget_id}'"),
        Some(&before),
        None,
        None,
    )?;
    tx.commit()
        .map_err(|err| map_sqlite_error("failed to commit delete_budget transaction", &err))?;
    Ok(())
}

fn persist_budget(
    conn: &mut Connection,
    input: &UpsertBudgetInput,
    prefix: &str,
    currency_code: &str,
    limit_minor: i64,
    start_date: Option<&str>,
) -> Result<String, FinncaError> {
    let budget_id = {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error("failed to start upsert_budget transaction", &err))?;

        let id = if let Some(existing_id) = normalize_optional(input.id.as_deref()) {
            let before = load_budget_audit_snapshot(&tx, existing_id)?;
            let affected = tx
                .execute(
                    "UPDATE budgets
                     SET account_path_prefix = ?1,
                         currency_code = ?2,
                         limit_minor = ?3,
                         period_type = ?4,
                         rollover = ?5,
                         is_active = ?6,
                         start_date = ?7
                     WHERE id = ?8",
                    params![
                        prefix,
                        currency_code,
                        limit_minor,
                        input.period_type.as_str(),
                        i64::from(input.rollover),
                        i64::from(input.is_active),
                        start_date,
                        existing_id,
                    ],
                )
                .map_err(|err| map_sqlite_error("failed to update budget", &err))?;
            if affected == 0 {
                return Err(FinncaError::StorageError {
                    message: format!("Budget not found: {existing_id}"),
                });
            }
            record_audit_event(
                &tx,
                "budget.update",
                "budget",
                existing_id,
                &format!("Updated budget '{existing_id}' for '{prefix}'"),
                Some(&before),
                Some(&budget_audit_snapshot(&BudgetAuditFields {
                    id: existing_id,
                    prefix,
                    currency_code,
                    limit_minor,
                    period_type: input.period_type,
                    rollover: input.rollover,
                    is_active: input.is_active,
                    start_date,
                })),
                None,
            )?;
            existing_id.to_string()
        } else {
            let new_id = Uuid::now_v7().to_string();
            tx.execute(
                "INSERT INTO budgets
                    (id, account_path_prefix, currency_code, limit_minor, period_type, rollover, is_active, start_date)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    new_id,
                    prefix,
                    currency_code,
                    limit_minor,
                    input.period_type.as_str(),
                    i64::from(input.rollover),
                    i64::from(input.is_active),
                    start_date,
                ],
            )
            .map_err(|err| map_sqlite_error("failed to insert budget", &err))?;
            record_audit_event(
                &tx,
                "budget.create",
                "budget",
                &new_id,
                &format!("Created budget '{new_id}' for '{prefix}'"),
                None,
                Some(&budget_audit_snapshot(&BudgetAuditFields {
                    id: &new_id,
                    prefix,
                    currency_code,
                    limit_minor,
                    period_type: input.period_type,
                    rollover: input.rollover,
                    is_active: input.is_active,
                    start_date,
                })),
                None,
            )?;
            new_id
        };

        tx.commit()
            .map_err(|err| map_sqlite_error("failed to commit upsert_budget transaction", &err))?;
        id
    };
    Ok(budget_id)
}

struct BudgetAuditFields<'a> {
    id: &'a str,
    prefix: &'a str,
    currency_code: &'a str,
    limit_minor: i64,
    period_type: BudgetPeriod,
    rollover: bool,
    is_active: bool,
    start_date: Option<&'a str>,
}

fn budget_audit_snapshot(fields: &BudgetAuditFields<'_>) -> serde_json::Value {
    serde_json::json!({
        "id": fields.id,
        "accountPathPrefix": fields.prefix,
        "currencyCode": fields.currency_code,
        "limitMinor": fields.limit_minor,
        "periodType": fields.period_type.as_str(),
        "rollover": fields.rollover,
        "isActive": fields.is_active,
        "startDate": fields.start_date,
    })
}

type BudgetAuditRow = (String, String, i64, String, i64, i64, Option<String>);

fn load_budget_audit_snapshot(
    conn: &Connection,
    budget_id: &str,
) -> Result<serde_json::Value, FinncaError> {
    let row: Option<BudgetAuditRow> = conn
        .query_row(
            "SELECT account_path_prefix, currency_code, limit_minor, period_type,
                    rollover, is_active, start_date
             FROM budgets WHERE id = ?1",
            params![budget_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error("failed to load budget audit snapshot", &err))?;
    let Some((prefix, ccy, limit, period_raw, rollover, active, start_date)) = row else {
        return Ok(serde_json::json!({ "id": budget_id, "missing": true }));
    };
    Ok(serde_json::json!({
        "id": budget_id,
        "accountPathPrefix": prefix,
        "currencyCode": ccy,
        "limitMinor": limit,
        "periodType": period_raw,
        "rollover": rollover != 0,
        "isActive": active != 0,
        "startDate": start_date,
    }))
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
                    b.limit_minor, b.period_type, b.rollover, b.is_active, b.start_date,
                    COALESCE(b.created_at, '')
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
                row.get::<_, Option<String>>(9)?,
                row.get::<_, String>(10)?,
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
            start_date,
            created_at,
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
            start_date,
            created_at,
        });
    }
    Ok(out)
}

struct BudgetWindow {
    current: (NaiveDate, NaiveDate),
    prior: (NaiveDate, NaiveDate),
    months_step: u32,
}

fn evaluate_budget_row(
    conn: &Connection,
    row: &StoredBudgetRow,
    as_of: NaiveDate,
    settings: &VaultSettings,
    graph: &FxGraph,
    earliest_ledger_date: Option<&str>,
) -> Result<BudgetProgressItem, FinncaError> {
    let BudgetWindow {
        current: (curr_start, curr_end),
        prior: (win_start, win_end),
        months_step,
    } = resolve_budget_window(as_of, row.period_type, settings.fiscal_year_start_month)?;
    let curr_start_str = curr_start.format("%Y-%m-%d").to_string();
    let curr_end_str = curr_end.format("%Y-%m-%d").to_string();

    let effective_start_str = match (&row.start_date, earliest_ledger_date) {
        (Some(s), Some(e)) => Some(if s.as_str() >= e { s.as_str() } else { e }),
        (Some(s), None) => Some(s.as_str()),
        (None, Some(e)) => Some(e),
        (None, None) => None,
    };

    let budget_meta = CurrencyMeta {
        code: row.currency_code.clone(),
        symbol: row.symbol.clone(),
        exponent: row.exponent,
    };

    let mut missing_fx = BTreeSet::new();
    let active_curr_start = match effective_start_str {
        Some(eff) if eff > curr_start_str.as_str() => eff,
        _ => curr_start_str.as_str(),
    };
    let spent_minor = if active_curr_start > curr_end_str.as_str() {
        0
    } else {
        sum_prefix_spend_in_window(
            conn,
            &row.account_path_prefix,
            active_curr_start,
            &curr_end_str,
            &budget_meta,
            &settings.base_currency,
            graph,
            &mut missing_fx,
        )?
    };

    // Rollover never reaches back before the budget existed when evaluating a
    // period at or after its creation; retrospective evaluation keeps history.
    let as_of_str = as_of.format("%Y-%m-%d").to_string();
    let created_floor = row
        .created_at
        .get(0..10)
        .filter(|created| *created <= as_of_str.as_str());
    let rollover_start = match (row.start_date.as_deref(), created_floor) {
        (Some(start), Some(created)) => Some(if start >= created { start } else { created }),
        (Some(start), None) => Some(start),
        (None, Some(created)) => Some(created),
        (None, None) => None,
    };
    let rollover_carry_minor = compute_cumulative_rollover_carry(
        conn,
        row,
        &budget_meta,
        &settings.base_currency,
        graph,
        rollover_start.or(effective_start_str),
        win_start,
        win_end,
        months_step,
        &mut missing_fx,
    )?;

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
        start_date: row.start_date.clone(),
        missing_fx_currencies: missing_fx.into_iter().collect(),
    })
}

#[allow(clippy::too_many_arguments)]
fn compute_cumulative_rollover_carry(
    conn: &Connection,
    row: &StoredBudgetRow,
    budget_meta: &CurrencyMeta,
    base_currency: &str,
    graph: &FxGraph,
    effective_start_str: Option<&str>,
    mut win_start: NaiveDate,
    mut win_end: NaiveDate,
    months_step: u32,
    missing_fx: &mut BTreeSet<String>,
) -> Result<i64, FinncaError> {
    const MAX_ROLLOVER_PERIODS: usize = 240;

    if !row.rollover {
        return Ok(0);
    }
    let Some(eff_start) = effective_start_str else {
        return Ok(0);
    };
    if eff_start > win_end.format("%Y-%m-%d").to_string().as_str() {
        return Ok(0);
    }

    let mut prior_windows = Vec::new();
    for _ in 0..MAX_ROLLOVER_PERIODS {
        let win_start_str = win_start.format("%Y-%m-%d").to_string();
        let win_end_str = win_end.format("%Y-%m-%d").to_string();
        if win_end_str.as_str() < eff_start {
            break;
        }
        let clamped_start = if eff_start > win_start_str.as_str() {
            eff_start.to_string()
        } else {
            win_start_str
        };
        prior_windows.push((clamped_start, win_end_str));
        let Some(prev_start) = win_start.checked_sub_months(Months::new(months_step)) else {
            break;
        };
        let Some(prev_end) = win_start.pred_opt() else {
            break;
        };
        win_start = prev_start;
        win_end = prev_end;
    }

    let mut carry = 0_i64;
    for (p_start, p_end) in prior_windows.into_iter().rev() {
        let prior_spent = sum_prefix_spend_in_window(
            conn,
            &row.account_path_prefix,
            &p_start,
            &p_end,
            budget_meta,
            base_currency,
            graph,
            missing_fx,
        )?;
        let period_eff = checked_add_i64(row.limit_minor, carry, "budget cumulative rollover")?;
        carry = checked_sub_i64(period_eff, prior_spent, "budget rollover carry")?.max(0);
    }
    Ok(carry)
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
        months_step: months_back,
    })
}

#[allow(clippy::too_many_arguments)]
fn sum_prefix_spend_in_window(
    conn: &Connection,
    prefix: &str,
    date_from: &str,
    date_to: &str,
    budget_meta: &CurrencyMeta,
    pivot_ccy: &str,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<i64, FinncaError> {
    let lower_prefix = prefix.to_lowercase();
    let like_prefix = format!("{}:%", escape_like_pattern(&lower_prefix));

    let mut stmt = conn
        .prepare(
            "SELECT je.entry_date, a.account_type, p.currency_code, c.exponent, p.amount_minor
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
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .map_err(|err| map_sqlite_error("failed to execute budget spend query", &err))?;

    let mut total = 0_i64;
    for row_res in rows {
        let (entry_date, type_raw, ccy, exp_i64, amount_minor) =
            row_res.map_err(|err| map_sqlite_error("failed to read budget spend row", &err))?;
        let acct_type = account_type_from_str(&type_raw)?;
        let exp = parse_exponent_i64(&ccy, exp_i64)?;
        let normalized_minor =
            match acct_type {
                AccountType::Income | AccountType::Equity => amount_minor
                    .checked_neg()
                    .ok_or_else(|| FinncaError::InvalidAmount {
                        input: amount_minor.to_string(),
                        reason: "budget activity negation overflowed i64".to_string(),
                    })?,
                _ => amount_minor,
            };
        let contribution = if ccy == budget_meta.code {
            Some(normalized_minor)
        } else {
            let fx_amt = graph.resolve_conversion(
                normalized_minor,
                &ccy,
                exp,
                &budget_meta.code,
                budget_meta.exponent,
                &entry_date,
                pivot_ccy,
                FxRatePreference::Average,
            );
            if fx_amt.is_none() {
                missing_fx.insert(ccy);
            }
            fx_amt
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

//! Shared SQL posting loader, FX conversion helpers, and aggregation primitives for financial reports.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use finnca_core::{
    AccountType, CashFlowActivity, FinncaError, FxGraph, FxRatePreference, compute_delta_pct,
    path_group_prefix, validate_iso_date,
};
use jiff::civil::Date;
use rusqlite::{Connection, params};
use rust_decimal::{Decimal, RoundingStrategy};

use crate::repositories::{
    CurrencyMeta, account_type_from_str, checked_add_i64, checked_neg_i64, map_sqlite_error,
    parse_exponent_i64,
};
use crate::time::{
    checked_sub_days, checked_sub_months, days_between, last_day_of_month, parse_date,
};

use super::statements::is_cash_asset_row;
use super::{AccountLiquidityItem, PathBreakdownItem, StatementLine};

pub(super) const MAX_DAILY_GAPFILL_DAYS: i64 = 366;
pub(super) const TOP_EXPENSE_PATHS_LIMIT: usize = 5;

pub(super) struct ReportPostingRow {
    pub(super) entry_id: String,
    pub(super) entry_date: String,
    pub(super) account_id: String,
    pub(super) path: String,
    pub(super) account_type: AccountType,
    pub(super) cash_flow_activity: CashFlowActivity,
    pub(super) is_cash_equivalent: bool,
    pub(super) currency_code: String,
    pub(super) symbol: String,
    pub(super) exponent: u8,
    pub(super) amount_minor: i64,
    pub(super) base_amount_minor: Option<i64>,
    pub(super) base_currency_code: Option<String>,
}

#[derive(Default)]
pub(super) struct AssetLiabilitySnapshot {
    pub(super) asset_lines: Vec<StatementLine>,
    pub(super) liability_lines: Vec<StatementLine>,
    pub(super) total_assets_minor: i64,
    pub(super) total_liabilities_minor: i64,
}

pub(super) struct AccountAggregation {
    pub(super) path: String,
    pub(super) account_type: AccountType,
    pub(super) native_by_ccy: BTreeMap<String, (String, u8, i64)>,
    pub(super) base_minor: i64,
}

impl AccountAggregation {
    pub(super) fn new(row: &ReportPostingRow) -> Self {
        Self {
            path: row.path.clone(),
            account_type: row.account_type,
            native_by_ccy: BTreeMap::new(),
            base_minor: 0,
        }
    }

    pub(super) fn record(
        &mut self,
        row: &ReportPostingRow,
        normalized_native: i64,
        normalized_base: i64,
    ) -> Result<(), FinncaError> {
        self.base_minor = checked_add_i64(
            self.base_minor,
            normalized_base,
            "statement account base sum",
        )?;
        let entry = self
            .native_by_ccy
            .entry(row.currency_code.clone())
            .or_insert_with(|| (row.symbol.clone(), row.exponent, 0));
        entry.2 = checked_add_i64(entry.2, normalized_native, "statement account native sum")?;
        Ok(())
    }

    pub(super) fn single_native_meta(&self) -> Option<(String, String, u8, i64)> {
        if self.native_by_ccy.len() != 1 {
            return None;
        }
        self.native_by_ccy
            .iter()
            .next()
            .map(|(ccy, (sym, exp, amt))| (ccy.clone(), sym.clone(), *exp, *amt))
    }

    pub(super) fn single_native_minor(&self) -> Option<i64> {
        self.single_native_meta().map(|(_, _, _, amt)| amt)
    }

    pub(super) fn into_statement_line(
        self,
        account_id: Option<String>,
        prior_base_minor: Option<i64>,
        delta_pct: Option<String>,
    ) -> StatementLine {
        let single = self.single_native_meta();
        let (native_currency, native_symbol, native_exponent, native_minor) = match single {
            Some((ccy, sym, exp, amt)) => (Some(ccy), Some(sym), Some(exp), Some(amt)),
            None => (None, None, None, None),
        };
        let group_prefix = path_group_prefix(&self.path, 2);
        StatementLine {
            account_id,
            path: self.path,
            group_prefix,
            native_currency,
            native_symbol,
            native_exponent,
            native_minor,
            base_minor: self.base_minor,
            prior_base_minor,
            delta_pct,
        }
    }
}

pub(super) fn validate_date_range(
    date_from: &str,
    date_to: &str,
) -> Result<(String, String), FinncaError> {
    let from = date_from.trim();
    let to = date_to.trim();
    validate_iso_date(from)?;
    validate_iso_date(to)?;
    if from > to {
        return Err(FinncaError::StorageError {
            message: format!("date_from ({from}) must not be after date_to ({to})"),
        });
    }
    Ok((from.to_string(), to.to_string()))
}

pub(super) fn compute_prior_period(
    from_str: &str,
    to_str: &str,
) -> Result<(String, String), FinncaError> {
    let d_from = parse_date(from_str)?;
    let d_to = parse_date(to_str)?;
    let month_end = last_day_of_month(d_to.year(), d_to.month())?;

    if d_from.day() == 1 && d_to == month_end {
        let months_span = (i32::from(d_to.year()) - i32::from(d_from.year())) * 12
            + i32::from(d_to.month())
            - i32::from(d_from.month())
            + 1;
        let span_u32 = u32::try_from(months_span).map_err(|err| FinncaError::StorageError {
            message: format!("prior period month span invalid: {err}"),
        })?;
        let prior_from = checked_sub_months(d_from, i64::from(span_u32)).ok_or_else(|| {
            FinncaError::StorageError {
                message: format!("prior period underflow before '{from_str}'"),
            }
        })?;
        let prior_to = d_from.yesterday().map_err(|_| FinncaError::StorageError {
            message: format!("prior period underflow before '{from_str}'"),
        })?;
        return Ok((prior_from.to_string(), prior_to.to_string()));
    }

    let span_days = days_between(d_from, d_to);
    let prior_to = d_from.yesterday().map_err(|_| FinncaError::StorageError {
        message: format!("prior period underflow before '{from_str}'"),
    })?;
    let prior_from =
        checked_sub_days(prior_to, span_days).ok_or_else(|| FinncaError::StorageError {
            message: format!("prior period underflow before '{from_str}'"),
        })?;
    Ok((prior_from.to_string(), prior_to.to_string()))
}

pub(super) fn compute_period_months_decimal(
    d_from: Date,
    d_to: Date,
) -> Result<Decimal, FinncaError> {
    let month_end = last_day_of_month(d_to.year(), d_to.month())?;
    if d_from.day() == 1 && d_to == month_end {
        let months = (i32::from(d_to.year()) - i32::from(d_from.year())) * 12
            + i32::from(d_to.month())
            - i32::from(d_from.month())
            + 1;
        return Ok(Decimal::from(months.max(1)));
    }
    let days = days_between(d_from, d_to) + 1;
    Ok(Decimal::from(days.max(1)) / Decimal::new(304_375, 4))
}

pub(super) fn load_postings_in_range(
    conn: &Connection,
    date_from: Option<&str>,
    date_to: &str,
) -> Result<Vec<ReportPostingRow>, FinncaError> {
    load_postings_filtered(conn, date_from, date_to, None, None, false)
}

fn report_postings_sql(filter_currency_by_entry: bool) -> String {
    let ccy_clause = if filter_currency_by_entry {
        "AND (?4 IS NULL OR EXISTS (SELECT 1 FROM postings fp WHERE fp.entry_id = je.id AND fp.currency_code = ?4))"
    } else {
        "AND (?4 IS NULL OR p.currency_code = ?4)"
    };
    let sql = format!(
        "SELECT
             p.entry_id,
             je.entry_date,
             p.account_id,
             a.path,
             a.account_type,
             p.currency_code,
             c.symbol,
             c.exponent,
             p.amount_minor,
             p.base_amount_minor,
             p.base_currency_code,
             a.cash_flow_activity,
             a.is_cash_equivalent
         FROM postings p
         JOIN journal_entries je ON je.id = p.entry_id
         JOIN accounts a ON a.id = p.account_id
         JOIN currencies c ON c.code = p.currency_code
         WHERE je.status != 'Draft'
           AND (?1 IS NULL OR je.entry_date >= ?1)
           AND je.entry_date <= ?2
           AND (?3 IS NULL OR EXISTS (
               SELECT 1 FROM entry_tags et
               JOIN tags tg ON tg.id = et.tag_id
               WHERE et.entry_id = je.id
                 AND LOWER(TRIM(tg.name)) = ?3
           ))
           {ccy_clause}
         ORDER BY je.entry_date ASC, p.entry_id ASC, p.sort_order ASC"
    );
    sql
}

pub(super) fn load_postings_filtered(
    conn: &Connection,
    date_from: Option<&str>,
    date_to: &str,
    tag_name: Option<&str>,
    currency_code: Option<&str>,
    filter_currency_by_entry: bool,
) -> Result<Vec<ReportPostingRow>, FinncaError> {
    let norm_tag = tag_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let norm_ccy = currency_code
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);
    let sql = report_postings_sql(filter_currency_by_entry);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| map_sqlite_error("failed to prepare report postings query", &err))?;

    let rows = stmt
        .query_map(params![date_from, date_to, norm_tag, norm_ccy], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, Option<i64>>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get::<_, String>(11)?,
                row.get::<_, i64>(12)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute report postings query", &err))?;

    let mut out = Vec::new();
    for row_res in rows {
        let (
            entry_id,
            entry_date,
            account_id,
            path,
            type_raw,
            currency_code,
            symbol,
            exponent_i64,
            amount_minor,
            base_amount_minor,
            base_currency_code,
            activity_raw,
            is_cash_equivalent_i64,
        ) = row_res.map_err(|err| map_sqlite_error("failed to read report posting row", &err))?;
        let exponent = parse_exponent_i64(&currency_code, exponent_i64)?;
        let account_type = account_type_from_str(&type_raw)?;
        let cash_flow_activity = CashFlowActivity::from_str_db(&activity_raw)?;
        out.push(ReportPostingRow {
            entry_id,
            entry_date,
            account_id,
            path,
            account_type,
            cash_flow_activity,
            is_cash_equivalent: is_cash_equivalent_i64 != 0,
            currency_code,
            symbol,
            exponent,
            amount_minor,
            base_amount_minor,
            base_currency_code,
        });
    }
    Ok(out)
}

pub(super) fn convert_posting_to_base(
    row: &ReportPostingRow,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    pref: FxRatePreference,
    missing_fx: &mut BTreeSet<String>,
) -> Result<Option<i64>, FinncaError> {
    convert_amount_or_track(
        row.amount_minor,
        &row.currency_code,
        row.exponent,
        base_meta,
        &row.entry_date,
        graph,
        pref,
        missing_fx,
    )
}

/// Converts using the immutable posting-time snapshot, falling back to live
/// historical resolution for legacy postings that predate valuation snapshots.
pub(super) fn convert_posting_historical(
    row: &ReportPostingRow,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<Option<i64>, FinncaError> {
    // Base-currency postings convert by identity; a stale snapshot must never
    // mask a corrupted native amount from the balance-sheet equation check.
    if row.currency_code == base_meta.code {
        return Ok(Some(row.amount_minor));
    }
    if row.base_currency_code.as_deref() == Some(base_meta.code.as_str())
        && let Some(base_amount) = row.base_amount_minor
    {
        return Ok(Some(base_amount));
    }
    convert_posting_to_base(row, base_meta, graph, FxRatePreference::Spot, missing_fx)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn convert_amount_or_track(
    amount_minor: i64,
    from_ccy: &str,
    from_exp: u8,
    base_meta: &CurrencyMeta,
    valuation_date: &str,
    graph: &FxGraph,
    pref: FxRatePreference,
    missing_fx: &mut BTreeSet<String>,
) -> Result<Option<i64>, FinncaError> {
    if let Some(converted) = graph.resolve_conversion(
        amount_minor,
        from_ccy,
        from_exp,
        &base_meta.code,
        base_meta.exponent,
        valuation_date,
        &base_meta.code,
        pref,
    ) {
        return Ok(Some(converted));
    }

    if graph
        .resolve_rate_decimal(
            from_ccy,
            &base_meta.code,
            valuation_date,
            &base_meta.code,
            pref,
        )
        .is_some()
    {
        return Err(FinncaError::InvalidAmount {
            input: amount_minor.to_string(),
            reason: format!(
                "FX conversion overflowed 64-bit minor units for {from_ccy}/{}",
                base_meta.code
            ),
        });
    }

    if from_ccy != base_meta.code {
        missing_fx.insert(from_ccy.to_string());
    }
    Ok(None)
}

pub(super) fn compute_liquid_cash_as_of<'a, I>(
    postings: I,
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<i64, FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    let mut by_account: BTreeMap<(String, String), (u8, i64)> = BTreeMap::new();
    for row in postings {
        if !is_cash_asset_row(row) {
            continue;
        }
        let entry = by_account
            .entry((row.account_id.clone(), row.currency_code.clone()))
            .or_insert((row.exponent, 0));
        entry.1 = checked_add_i64(entry.1, row.amount_minor, "liquid cash native balance")?;
    }

    let mut total_minor = 0i64;
    for ((_, ccy), (exp, raw_minor)) in by_account {
        if raw_minor == 0 {
            continue;
        }
        let Some(base_minor) = convert_amount_or_track(
            raw_minor,
            &ccy,
            exp,
            base_meta,
            as_of_date,
            graph,
            FxRatePreference::Closing,
            missing_fx,
        )?
        else {
            continue;
        };
        total_minor = checked_add_i64(total_minor, base_minor, "total liquid cash")?;
    }
    Ok(total_minor)
}

pub(super) fn compute_asset_liability_snapshot<'a, I>(
    postings: I,
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<AssetLiabilitySnapshot, FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    struct RawAccountBalance {
        path: String,
        account_type: AccountType,
        currency_code: String,
        symbol: String,
        exponent: u8,
        raw_minor: i64,
    }

    let mut by_account: BTreeMap<(String, String), RawAccountBalance> = BTreeMap::new();
    for row in postings {
        if !matches!(
            row.account_type,
            AccountType::Asset | AccountType::Liability
        ) {
            continue;
        }
        let entry = by_account
            .entry((row.account_id.clone(), row.currency_code.clone()))
            .or_insert_with(|| RawAccountBalance {
                path: row.path.clone(),
                account_type: row.account_type,
                currency_code: row.currency_code.clone(),
                symbol: row.symbol.clone(),
                exponent: row.exponent,
                raw_minor: 0,
            });
        entry.raw_minor = checked_add_i64(
            entry.raw_minor,
            row.amount_minor,
            "asset/liability native sum",
        )?;
    }

    let mut snapshot = AssetLiabilitySnapshot::default();
    for ((account_id, _), acc) in by_account {
        if acc.raw_minor == 0 {
            continue;
        }
        let native_normalized = match acc.account_type {
            AccountType::Asset => acc.raw_minor,
            AccountType::Liability => checked_neg_i64(acc.raw_minor, "liability native balance")?,
            _ => continue,
        };
        let Some(base_minor) = convert_amount_or_track(
            native_normalized,
            &acc.currency_code,
            acc.exponent,
            base_meta,
            as_of_date,
            graph,
            FxRatePreference::Closing,
            missing_fx,
        )?
        else {
            continue;
        };

        let line = StatementLine {
            account_id: Some(account_id),
            group_prefix: path_group_prefix(&acc.path, 2),
            path: acc.path,
            native_currency: Some(acc.currency_code),
            native_symbol: Some(acc.symbol),
            native_exponent: Some(acc.exponent),
            native_minor: Some(native_normalized),
            base_minor,
            prior_base_minor: None,
            delta_pct: None,
        };

        match acc.account_type {
            AccountType::Asset => {
                snapshot.total_assets_minor =
                    checked_add_i64(snapshot.total_assets_minor, base_minor, "total assets")?;
                snapshot.asset_lines.push(line);
            }
            AccountType::Liability => {
                snapshot.total_liabilities_minor = checked_add_i64(
                    snapshot.total_liabilities_minor,
                    base_minor,
                    "total liabilities",
                )?;
                snapshot.liability_lines.push(line);
            }
            _ => {}
        }
    }

    snapshot.asset_lines.sort_by(|a, b| a.path.cmp(&b.path));
    snapshot.liability_lines.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(snapshot)
}

pub(super) fn sum_income_expense_range<'a, I>(
    postings: I,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<(i64, i64, BTreeMap<String, i64>), FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    let mut total_inflow = 0i64;
    let mut total_outflow = 0i64;
    let mut expense_by_prefix: BTreeMap<String, i64> = BTreeMap::new();

    for row in postings {
        match row.account_type {
            AccountType::Income => {
                let Some(converted) =
                    convert_posting_historical(row, base_meta, graph, missing_fx)?
                else {
                    continue;
                };
                let rev = checked_neg_i64(converted, "period income")?;
                total_inflow = checked_add_i64(total_inflow, rev, "period total inflow")?;
            }
            AccountType::Expense => {
                let Some(converted) =
                    convert_posting_historical(row, base_meta, graph, missing_fx)?
                else {
                    continue;
                };
                total_outflow = checked_add_i64(total_outflow, converted, "period total outflow")?;
                let prefix = path_group_prefix(&row.path, 2);
                let acc = expense_by_prefix.entry(prefix).or_insert(0);
                *acc = checked_add_i64(*acc, converted, "expense prefix total")?;
            }
            _ => {}
        }
    }

    Ok((total_inflow, total_outflow, expense_by_prefix))
}

pub(super) fn aggregate_pnl_accounts<'a, I>(
    postings: I,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<BTreeMap<String, AccountAggregation>, FinncaError>
where
    I: IntoIterator<Item = &'a ReportPostingRow>,
{
    let mut by_account: BTreeMap<String, AccountAggregation> = BTreeMap::new();
    for row in postings {
        let is_credit_normal = match row.account_type {
            AccountType::Income => true,
            AccountType::Expense => false,
            _ => continue,
        };
        let Some(converted) = convert_posting_historical(row, base_meta, graph, missing_fx)? else {
            continue;
        };
        let (norm_native, norm_base) = if is_credit_normal {
            (
                checked_neg_i64(row.amount_minor, "credit-normal native amount")?,
                checked_neg_i64(converted, "credit-normal base amount")?,
            )
        } else {
            (row.amount_minor, converted)
        };
        let entry = by_account
            .entry(row.account_id.clone())
            .or_insert_with(|| AccountAggregation::new(row));
        entry.record(row, norm_native, norm_base)?;
    }
    Ok(by_account)
}

pub(super) fn build_pnl_statement_lines(
    kind: AccountType,
    current_map: &BTreeMap<String, AccountAggregation>,
    prior_map: Option<&BTreeMap<String, AccountAggregation>>,
) -> Result<(Vec<StatementLine>, i64, i64), FinncaError> {
    let mut all_ids = BTreeSet::new();
    for (id, agg) in current_map {
        if agg.account_type == kind {
            all_ids.insert(id.clone());
        }
    }
    if let Some(pmap) = prior_map {
        for (id, agg) in pmap {
            if agg.account_type == kind {
                all_ids.insert(id.clone());
            }
        }
    }

    let mut lines = Vec::new();
    let mut current_total = 0i64;
    let mut prior_total = 0i64;

    for id in all_ids {
        let curr_opt = current_map.get(&id);
        let prior_opt = prior_map.and_then(|pmap| pmap.get(&id));
        let curr_base = curr_opt.map_or(0, |a| a.base_minor);
        let prior_base_opt = prior_map.map(|_| prior_opt.map_or(0, |a| a.base_minor));
        let prior_base = prior_base_opt.unwrap_or(0);

        if curr_base == 0 && prior_base == 0 {
            continue;
        }

        current_total = checked_add_i64(current_total, curr_base, "P&L current section total")?;
        prior_total = checked_add_i64(prior_total, prior_base, "P&L prior section total")?;
        let delta_pct = prior_base_opt.and_then(|prev| compute_delta_pct(curr_base, prev));

        if let Some(curr) = curr_opt {
            let single = curr.single_native_meta();
            let (native_currency, native_symbol, native_exponent, native_minor) = match single {
                Some((ccy, sym, exp, amt)) => (Some(ccy), Some(sym), Some(exp), Some(amt)),
                None => (None, None, None, None),
            };
            lines.push(StatementLine {
                account_id: Some(id),
                group_prefix: path_group_prefix(&curr.path, 2),
                path: curr.path.clone(),
                native_currency,
                native_symbol,
                native_exponent,
                native_minor,
                base_minor: curr_base,
                prior_base_minor: prior_base_opt,
                delta_pct,
            });
        } else if let Some(prior_agg) = prior_opt {
            let single = prior_agg.single_native_meta();
            let (native_currency, native_symbol, native_exponent) = match single {
                Some((ccy, sym, exp, _)) => (Some(ccy), Some(sym), Some(exp)),
                None => (None, None, None),
            };
            let native_minor = native_currency.as_ref().map(|_| 0);
            lines.push(StatementLine {
                account_id: Some(id),
                group_prefix: path_group_prefix(&prior_agg.path, 2),
                path: prior_agg.path.clone(),
                native_currency,
                native_symbol,
                native_exponent,
                native_minor,
                base_minor: 0,
                prior_base_minor: prior_base_opt,
                delta_pct,
            });
        }
    }

    lines.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((lines, current_total, prior_total))
}

pub(super) fn load_liquidity_accounts(
    conn: &Connection,
    postings: &[ReportPostingRow],
    as_of_date: &str,
    base_meta: &CurrencyMeta,
    graph: &FxGraph,
    missing_fx: &mut BTreeSet<String>,
) -> Result<Vec<AccountLiquidityItem>, FinncaError> {
    let mut native_balances: HashMap<(&str, &str), i64> = HashMap::new();
    for row in postings {
        if matches!(
            row.account_type,
            AccountType::Asset | AccountType::Liability
        ) {
            let bal = native_balances
                .entry((row.account_id.as_str(), row.currency_code.as_str()))
                .or_insert(0);
            *bal = checked_add_i64(*bal, row.amount_minor, "liquidity account native balance")?;
        }
    }

    let mut stmt = conn
        .prepare(
            "SELECT
                 a.id,
                 a.path,
                 a.account_type,
                 c.code,
                 c.symbol,
                 c.exponent
             FROM accounts a
             JOIN currencies c ON c.code = a.currency_code
             WHERE a.is_archived = 0
               AND a.account_type IN ('Asset', 'Liability')
             ORDER BY a.path ASC",
        )
        .map_err(|err| map_sqlite_error("failed to prepare liquidity accounts query", &err))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })
        .map_err(|err| map_sqlite_error("failed to execute liquidity accounts query", &err))?;

    let mut items = Vec::new();
    for row_res in rows {
        let (account_id, path, type_raw, native_currency, native_symbol, exp_i64) = row_res
            .map_err(|err| map_sqlite_error("failed to read liquidity account row", &err))?;
        let native_exponent = parse_exponent_i64(&native_currency, exp_i64)?;
        let account_type = account_type_from_str(&type_raw)?;
        let native_minor = native_balances
            .get(&(account_id.as_str(), native_currency.as_str()))
            .copied()
            .unwrap_or(0);

        let base_equivalent_minor = graph.resolve_conversion(
            native_minor,
            &native_currency,
            native_exponent,
            &base_meta.code,
            base_meta.exponent,
            as_of_date,
            &base_meta.code,
            FxRatePreference::Closing,
        );
        if native_minor != 0 && base_equivalent_minor.is_none() && native_currency != base_meta.code
        {
            missing_fx.insert(native_currency.clone());
        }

        items.push(AccountLiquidityItem {
            account_id,
            path,
            account_type,
            native_currency,
            native_symbol,
            native_exponent,
            native_minor,
            base_equivalent_minor,
        });
    }

    items.sort_by(|a, b| {
        let type_rank = |t: AccountType| match t {
            AccountType::Asset => 0u8,
            AccountType::Liability => 1u8,
            _ => 2u8,
        };
        let a_mag = a
            .base_equivalent_minor
            .unwrap_or(a.native_minor)
            .unsigned_abs();
        let b_mag = b
            .base_equivalent_minor
            .unwrap_or(b.native_minor)
            .unsigned_abs();
        type_rank(a.account_type)
            .cmp(&type_rank(b.account_type))
            .then_with(|| b_mag.cmp(&a_mag))
            .then_with(|| a.path.cmp(&b.path))
    });

    Ok(items)
}

pub(super) fn build_breakdown_items(
    totals: BTreeMap<String, i64>,
    denominator: i64,
) -> Vec<PathBreakdownItem> {
    let mut items: Vec<PathBreakdownItem> = totals
        .into_iter()
        .filter(|(_, amount)| *amount > 0)
        .map(|(path_prefix, amount_minor)| PathBreakdownItem {
            path_prefix,
            amount_minor,
            share_pct: compute_share_pct(amount_minor, denominator),
        })
        .collect();
    items.sort_by(|a, b| {
        b.amount_minor
            .cmp(&a.amount_minor)
            .then_with(|| a.path_prefix.cmp(&b.path_prefix))
    });
    items
}

pub(super) fn compute_share_pct(part_minor: i64, total_minor: i64) -> String {
    if total_minor <= 0 || part_minor <= 0 {
        return "0.0".to_string();
    }
    let Some(num) = Decimal::from(part_minor).checked_mul(Decimal::from(100)) else {
        return "0.0".to_string();
    };
    let Some(pct) = num.checked_div(Decimal::from(total_minor)) else {
        return "0.0".to_string();
    };
    let mut rounded = pct.round_dp_with_strategy(1, RoundingStrategy::MidpointAwayFromZero);
    rounded.rescale(1);
    rounded.to_string()
}
